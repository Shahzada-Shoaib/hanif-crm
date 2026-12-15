import asyncio
from datetime import timedelta
from time import monotonic

from redis.asyncio import Redis

from ..core.config import setting


TOKEN_BUCKET = """
local key = KEYS[1]
local rate = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local requested = tonumber(ARGV[3])
local now = redis.call('TIME')
local now_ms = now[1] * 1000 + math.floor(now[2] / 1000)
local values = redis.call('HMGET', key, 'tokens', 'updated_ms')
local tokens = tonumber(values[1]) or capacity
local updated_ms = tonumber(values[2]) or now_ms
tokens = math.min(capacity, tokens + ((now_ms - updated_ms) / 1000) * rate)
if tokens >= requested then
  tokens = tokens - requested
  redis.call('HSET', key, 'tokens', tokens, 'updated_ms', now_ms)
  redis.call('PEXPIRE', key, math.ceil((capacity / rate) * 3000))
  return 0
end
local wait_ms = math.ceil(((requested - tokens) / rate) * 1000)
redis.call('HSET', key, 'tokens', tokens, 'updated_ms', now_ms)
redis.call('PEXPIRE', key, math.ceil((capacity / rate) * 3000))
return wait_ms
"""

PORTFOLIO_QUOTA = """
local key = KEYS[1]
local member = ARGV[1]
local limit = tonumber(ARGV[2])
local window_ms = tonumber(ARGV[3])
local now = redis.call('TIME')
local now_ms = now[1] * 1000 + math.floor(now[2] / 1000)
redis.call('ZREMRANGEBYSCORE', key, '-inf', now_ms - window_ms)
if redis.call('ZSCORE', key, member) then
  return 0
end
local count = redis.call('ZCARD', key)
if count < limit then
  redis.call('ZADD', key, now_ms, member)
  redis.call('PEXPIRE', key, window_ms + 60000)
  return 0
end
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
if oldest[2] then
  return math.max(1000, math.ceil(tonumber(oldest[2]) + window_ms - now_ms))
end
return 60000
"""


class DistributedRateLimiter:
    """Per-phone token bucket shared by every campaign worker replica."""

    def __init__(self, redis: Redis | None):
        self.redis = redis
        self._locks: dict[str, asyncio.Lock] = {}
        self._tokens: dict[str, tuple[float, float]] = {}

    @classmethod
    async def create(cls) -> "DistributedRateLimiter":
        url = setting("REDIS_URL")
        required = setting("BROADCAST_REQUIRE_REDIS", default="true").lower() not in ("0", "false", "no")
        if not url:
            if required:
                raise RuntimeError("Configure REDIS_URL for distributed broadcast rate limiting.")
            return cls(None)
        client = Redis.from_url(url, decode_responses=True, health_check_interval=30)
        await client.ping()
        return cls(client)

    async def close(self) -> None:
        if self.redis:
            await self.redis.aclose()

    async def acquire(self, phone_number_id: str, rate: int) -> None:
        rate = max(1, min(rate, 1000))
        capacity = max(1, min(max(1, rate // 10), 20))
        if self.redis:
            key = f"crm:broadcast:throughput:{phone_number_id}"
            while True:
                wait_ms = await self.redis.eval(TOKEN_BUCKET, 1, key, rate, capacity, 1)
                if int(wait_ms) <= 0:
                    return
                await asyncio.sleep(min(int(wait_ms) / 1000, 1))
        else:
            await self._acquire_local(phone_number_id, rate, capacity)

    async def reserve_pair(self, phone_number_id: str, recipient: str, interval_seconds: int) -> bool:
        """Return false when this sender recently messaged this same recipient."""
        if interval_seconds <= 0:
            return True
        key = f"crm:broadcast:pair:{phone_number_id}:{recipient}"
        if self.redis:
            return bool(await self.redis.set(key, "1", ex=interval_seconds, nx=True))
        lock = self._locks.setdefault(key, asyncio.Lock())
        async with lock:
            now = monotonic()
            _, expires = self._tokens.get(key, (0.0, 0.0))
            if expires > now:
                return False
            self._tokens[key] = (0.0, now + interval_seconds)
            return True

    async def reserve_portfolio(self, portfolio_id: str, recipient: str, limit: int) -> timedelta | None:
        """Reserve a unique-recipient slot; return how long to wait when full."""
        if limit <= 0:
            return None
        if not self.redis:
            # Local mode is for development only and cannot safely enforce a
            # portfolio shared by multiple processes.
            return None
        wait_ms = int(await self.redis.eval(
            PORTFOLIO_QUOTA, 1, f"crm:broadcast:portfolio:{portfolio_id}", recipient, limit, 86_400_000,
        ))
        return timedelta(milliseconds=wait_ms) if wait_ms > 0 else None

    async def warm_portfolio(self, portfolio_id: str, reservations: list[tuple[str, float]]) -> None:
        if not self.redis:
            return
        key = f"crm:broadcast:portfolio:{portfolio_id}"
        ready = f"{key}:ready"
        if await self.redis.exists(ready):
            return
        lock = f"{key}:warm-lock"
        if not await self.redis.set(lock, "1", ex=30, nx=True):
            for _ in range(300):
                if await self.redis.exists(ready):
                    return
                await asyncio.sleep(0.1)
            raise RuntimeError("Timed out warming the portfolio messaging-limit window.")
        try:
            if reservations:
                for offset in range(0, len(reservations), 5_000):
                    chunk = reservations[offset:offset + 5_000]
                    await self.redis.zadd(key, {phone: timestamp_ms for phone, timestamp_ms in chunk})
                await self.redis.expire(key, 86_460)
            await self.redis.set(ready, "1", ex=86_460)
        finally:
            await self.redis.delete(lock)

    async def portfolio_is_warm(self, portfolio_id: str) -> bool:
        if not self.redis:
            return True
        return bool(await self.redis.exists(f"crm:broadcast:portfolio:{portfolio_id}:ready"))

    async def _acquire_local(self, key: str, rate: int, capacity: int) -> None:
        lock = self._locks.setdefault(key, asyncio.Lock())
        while True:
            async with lock:
                now = monotonic()
                tokens, updated = self._tokens.get(key, (float(capacity), now))
                tokens = min(float(capacity), tokens + (now - updated) * rate)
                if tokens >= 1:
                    self._tokens[key] = (tokens - 1, now)
                    return
                self._tokens[key] = (tokens, now)
                delay = (1 - tokens) / rate
            await asyncio.sleep(delay)
