from datetime import datetime, timedelta, timezone
from math import isfinite
from urllib.parse import urlencode

from .meta import graph


async def marketing_template_analytics(waba_id: str, template_id: str, token: str) -> dict:
    today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    end = today + timedelta(days=1)
    start = end - timedelta(days=7)
    query = {
        "start": int(start.timestamp()),
        "end": int(end.timestamp()),
        "granularity": "DAILY",
        "template_ids": f"[{template_id}]",
        "product_type": "MARKETING_MESSAGES_LITE_API",
        "limit": 30,
    }
    result = await graph(f"{waba_id}/template_analytics?{urlencode(query)}", token)
    days = []
    for group in result.get("data") or []:
        for point in group.get("data_points") or []:
            if str(point.get("template_id")) != template_id:
                continue
            days.append({
                "start": point["start"],
                "metrics": {
                    key: value for key, value in point.items()
                    if (key in ("sent", "delivered", "read") or key.startswith(("app_", "website_")))
                    and type(value) in (int, float) and isfinite(value)
                },
                "clicks": [
                    {"type": click["type"], "label": click.get("button_content") or "", "count": click["count"]}
                    for click in point.get("clicked") or []
                    if click.get("type") in ("url_button", "unique_url_button", "quick_reply_button")
                    and type(click.get("count")) is int
                ],
            })
    return {
        "start": start.date().isoformat(),
        "end": today.date().isoformat(),
        "days": sorted(days, key=lambda day: day["start"], reverse=True),
    }
