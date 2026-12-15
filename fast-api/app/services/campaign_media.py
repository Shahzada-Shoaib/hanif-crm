from dataclasses import dataclass
from urllib.parse import urlencode

import httpx
from starlette.datastructures import UploadFile

from ..core.config import setting
from .meta import MetaError, graph

MEDIA_LIMITS = {"IMAGE": 5 * 1024 * 1024, "VIDEO": 16 * 1024 * 1024}


@dataclass
class HeaderMedia:
    filename: str
    content_type: str
    data: bytes


async def read_header_media(file: UploadFile | None, kind: str, *, required: bool = True) -> HeaderMedia | None:
    if kind not in MEDIA_LIMITS:
        if file is not None:
            raise ValueError("The selected template does not use an image or video header.")
        return None
    if file is None and not required:
        return None
    if not isinstance(file, UploadFile):
        raise ValueError(f"Choose the {kind.lower()} file for the header.")
    return _parse_header_media(await file.read(MEDIA_LIMITS[kind] + 1), kind)


def _parse_header_media(data: bytes, kind: str) -> HeaderMedia:
    limit = MEDIA_LIMITS[kind]
    if len(data) > limit:
        raise ValueError(f"The {kind.lower()} must be at most {limit // (1024 * 1024)} MB.")
    if kind == "IMAGE" and data.startswith(b"\x89PNG\r\n\x1a\n"):
        return HeaderMedia("header.png", "image/png", data)
    if kind == "IMAGE" and data.startswith(b"\xff\xd8\xff"):
        return HeaderMedia("header.jpg", "image/jpeg", data)
    if kind == "VIDEO" and data[4:8] == b"ftyp":
        return HeaderMedia("header.mp4", "video/mp4", data)
    raise ValueError("Upload a JPEG or PNG image." if kind == "IMAGE" else "Upload an MP4 video.")


def template_image_url(header: dict) -> str | None:
    if (header.get("format") or "").upper() != "IMAGE":
        return None
    example = header.get("example")
    handles = example.get("header_handle") if isinstance(example, dict) else None
    if not isinstance(handles, list) or not handles or not isinstance(handles[0], str):
        return None
    try:
        url = httpx.URL(handles[0])
    except httpx.InvalidURL:
        return None
    if url.scheme == "https" and not url.userinfo and url.port in (None, 443):
        if url.host.endswith((".whatsapp.net", ".fbcdn.net")):
            return str(url)
    return None


async def download_template_image(url: str) -> HeaderMedia:
    # Read only the Meta CDN URL returned by template_image_url, with no token or redirects.
    limit = MEDIA_LIMITS["IMAGE"]
    try:
        async with httpx.AsyncClient(timeout=15, follow_redirects=False) as client:
            async with client.stream("GET", url, headers={"Accept-Encoding": "identity"}) as response:
                response.raise_for_status()
                data = bytearray()
                async for chunk in response.aiter_raw():
                    if len(data) + len(chunk) > limit:
                        raise ValueError("Template image exceeds the broadcast size limit.")
                    data.extend(chunk)
        return _parse_header_media(bytes(data), "IMAGE")
    except (httpx.HTTPError, ValueError) as error:
        raise MetaError("Could not load the template image from Meta. Try again or choose a different image.") from error


async def upload_template_sample(sender: dict, media: HeaderMedia) -> str:
    app_id = setting("META_APP_ID")
    if not app_id.isdigit():
        raise MetaError("Configure META_APP_ID before uploading a template header.")
    token = setting("META_TEMPLATE_UPLOAD_ACCESS_TOKEN", "META_SYSTEM_USER_ACCESS_TOKEN") or sender["accessToken"]
    params = urlencode({"file_name": media.filename, "file_length": len(media.data), "file_type": media.content_type})
    session = await graph(f"{app_id}/uploads?{params}", token, "POST")
    upload_id = session.get("id")
    if not isinstance(upload_id, str) or not upload_id.startswith("upload:"):
        raise MetaError("Meta did not return a template upload session.")
    result = await graph(upload_id, token, "POST", content=media.data, headers={
        "Authorization": f"OAuth {token}", "file_offset": "0", "Content-Type": media.content_type,
    })
    if not result.get("h"):
        raise MetaError("Meta did not return an uploaded sample handle.")
    return result["h"]


async def upload_broadcast_header(sender: dict, media: HeaderMedia, kind: str) -> dict:
    result = await graph(
        f"{sender['phoneNumberId']}/media", sender["accessToken"], "POST",
        {"messaging_product": "whatsapp", "type": media.content_type}, form=True,
        files={"file": (media.filename, media.data, media.content_type)},
    )
    if not result.get("id"):
        raise MetaError("Meta did not return a broadcast media ID.")
    kind = kind.lower()
    return {"type": "header", "parameters": [{"type": kind, kind: {"id": str(result["id"])}}]}
