from typing import Any
import httpx
from ..core.config import setting


class MetaError(RuntimeError):
    def __init__(
        self,
        message: str,
        code: int | None = None,
        http_status: int | None = None,
        *,
        details: str | None = None,
        ambiguous: bool = False,
    ):
        super().__init__(message)
        self.code = code
        self.http_status = http_status
        self.details = details
        self.ambiguous = ambiguous


async def graph(
    path: str,
    token: str,
    method: str = "GET",
    body: Any = None,
    form: bool = False,
    *,
    content: bytes | None = None,
    files: dict | None = None,
    headers: dict | None = None,
    client: httpx.AsyncClient | None = None,
):
    version = setting("META_GRAPH_VERSION", default="v26.0")
    url = f"https://graph.facebook.com/{version}/{path}"
    request_headers = {"Authorization": f"Bearer {token}", **(headers or {})}
    owns_client = client is None
    request_client = client or httpx.AsyncClient(timeout=20)
    try:
        try:
            response = await request_client.request(
                method,
                url,
                headers=request_headers,
                data=body if form else None,
                json=None if form or content is not None else body,
                content=content,
                files=files,
            )
            result = response.json()
        finally:
            if owns_client:
                await request_client.aclose()
    except (httpx.HTTPError, ValueError) as error:
        # A transport failure after a POST starts is ambiguous: Meta may have
        # accepted it. Campaign workers must not blindly retry those sends.
        raise MetaError(
            "Could not reach Meta. Please try again.",
            ambiguous=method.upper() == "POST",
        ) from error

    if not response.is_success or result.get("error"):
        details = result.get("error") or {}
        code = details.get("code")
        subcode = details.get("error_subcode")
        reason = details.get("error_user_msg") or details.get("message")
        if code == 190:
            message = "Meta rejected this access token (190)."
        else:
            identifiers = []
            if code:
                identifiers.append(f"code {code}")
            if subcode:
                identifiers.append(f"subcode {subcode}")
            message = "Meta request failed"
            if identifiers:
                message += f" ({', '.join(identifiers)})"
            message += f": {reason}" if reason else "."
        raise MetaError(message, code, response.status_code, details=reason)
    return result
