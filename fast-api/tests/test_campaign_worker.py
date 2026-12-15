import asyncio
import unittest

from app.services.campaign_limiter import DistributedRateLimiter
from app.services.campaign_worker import _throughput_mps, retry_delay
from app.services.meta import MetaError


class CampaignRetryPolicyTests(unittest.TestCase):
    def test_rate_limit_is_retryable(self):
        delay = retry_delay(MetaError("rate", code=130429, http_status=429), 1)
        self.assertIsNotNone(delay)
        self.assertGreaterEqual(delay.total_seconds(), 2)

    def test_pair_limit_is_retryable_without_blocking_other_recipients(self):
        delay = retry_delay(MetaError("pair", code=131056, http_status=400), 1)
        self.assertIsNotNone(delay)
        self.assertGreaterEqual(delay.total_seconds(), 30)

    def test_ambiguous_post_is_never_retried(self):
        self.assertIsNone(retry_delay(MetaError("timeout", ambiguous=True), 1))

    def test_permanent_error_is_not_retried(self):
        self.assertIsNone(retry_delay(MetaError("bad parameter", code=131009, http_status=400), 1))

    def test_meta_throughput_shapes_are_normalized(self):
        self.assertEqual(_throughput_mps(1000), 1000)
        self.assertEqual(_throughput_mps({"level": "HIGH"}), 1000)
        self.assertEqual(_throughput_mps("COEXISTENCE_20"), 20)
        self.assertEqual(_throughput_mps(None), 80)


class LocalLimiterTests(unittest.IsolatedAsyncioTestCase):
    async def test_pair_reservation_rejects_an_immediate_duplicate(self):
        limiter = DistributedRateLimiter(None)
        self.assertTrue(await limiter.reserve_pair("phone", "recipient", 1))
        self.assertFalse(await limiter.reserve_pair("phone", "recipient", 1))
        await asyncio.sleep(1.01)
        self.assertTrue(await limiter.reserve_pair("phone", "recipient", 1))


if __name__ == "__main__":
    unittest.main()
