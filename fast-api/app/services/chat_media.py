import asyncio
from pathlib import PurePosixPath
import subprocess

from starlette.datastructures import UploadFile

from .meta import MetaError, graph


MB = 1024 * 1024
MAX_ATTACHMENT_BYTES = 16 * MB
VOICE_SECONDS = 180
VOICE_MIME = "audio/ogg; codecs=opus"
MEDIA_TYPES = {
    ".jpg": ("image", "image/jpeg"),
    ".jpeg": ("image", "image/jpeg"),
    ".png": ("image", "image/png"),
    ".webp": ("image", "image/webp"),
    ".mp4": ("video", "video/mp4"),
    ".3gp": ("video", "video/3gpp"),
    ".aac": ("audio", "audio/aac"),
    ".amr": ("audio", "audio/amr"),
    ".mp3": ("audio", "audio/mpeg"),
    ".m4a": ("audio", "audio/mp4"),
    ".ogg": ("audio", VOICE_MIME),
    ".txt": ("document", "text/plain"),
    ".pdf": ("document", "application/pdf"),
    ".doc": ("document", "application/msword"),
    ".docx": ("document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ".xls": ("document", "application/vnd.ms-excel"),
    ".xlsx": ("document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ".ppt": ("document", "application/vnd.ms-powerpoint"),
    ".pptx": ("document", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
}
_encoder_slots = asyncio.Semaphore(2)


class VoiceEncoderUnavailable(RuntimeError):
    pass


async def send_chat_media(connection: dict, recipient: str, file: UploadFile, voice: bool) -> tuple[str, str, dict]:
    original = PurePosixPath((file.filename or "").replace("\\", "/"))
    extension = original.suffix.lower()
    filename = "".join(char for char in original.stem if char.isprintable())[:160] + extension
    if voice:
        kind, mime_type, filename = "audio", VOICE_MIME, "voice-message.ogg"
    elif extension in MEDIA_TYPES:
        kind, mime_type = MEDIA_TYPES[extension]
    else:
        raise ValueError("Choose a supported image, video, audio file or document.")

    limit = 5 * MB if kind == "image" else MAX_ATTACHMENT_BYTES
    data = await file.read(limit + 1)
    if not data or len(data) > limit:
        raise ValueError(f"Choose a non-empty file up to {limit // MB} MB.")
    if voice:
        async with _encoder_slots:
            data = await asyncio.to_thread(_encode_voice, data, file.content_type or "")

    phone_id, token = connection["phoneNumberId"], connection["accessToken"]
    upload = await graph(f"{phone_id}/media", token, "POST", {
        "messaging_product": "whatsapp", "type": mime_type,
    }, form=True, files={"file": (filename, data, mime_type)})
    media_id = str(upload.get("id") or "")
    if not media_id.isdigit():
        raise MetaError("Meta did not return a media ID.")

    content = {"id": media_id}
    if voice:
        content["voice"] = True
    if kind == "document":
        content["filename"] = filename
    result = await graph(f"{phone_id}/messages", token, "POST", {
        "messaging_product": "whatsapp", "recipient_type": "individual", "to": recipient,
        "type": kind, kind: content,
    })
    message_id = (result.get("messages") or [{}])[0].get("id")
    if not message_id:
        raise MetaError("Meta did not return a message ID.")
    return message_id, kind, {"id": media_id, "mimeType": mime_type, "filename": filename, "caption": "", "sha256": ""}


def _encode_voice(data: bytes, content_type: str) -> bytes:
    # Limit ffmpeg to browser recording containers, stdin and a single audio stream.
    input_format = {"audio/webm": "matroska", "audio/mp4": "mov", "audio/ogg": "ogg"}.get(content_type.split(";", 1)[0])
    if not input_format:
        raise ValueError("This recording format is unsupported. Try Chrome, Firefox or Safari.")
    try:
        from imageio_ffmpeg import get_ffmpeg_exe

        encoder = get_ffmpeg_exe()
        result = subprocess.run([
            encoder, "-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "pipe",
            "-f", input_format, "-threads", "1", "-i", "pipe:0", "-map", "0:a:0", "-t", str(VOICE_SECONDS),
            # Rebuild browser timestamps from samples to avoid negative starts and gaps.
            "-af", "asetpts=N/SR/TB,aresample=first_pts=0", "-ac", "1", "-ar", "48000",
            "-c:a", "libopus", "-application", "voip", "-frame_duration", "20", "-b:a", "24k", "-f", "ogg", "pipe:1",
        ], input=data, capture_output=True, timeout=15, check=True)
    except (ImportError, OSError, RuntimeError) as error:
        raise VoiceEncoderUnavailable("Voice recording is unavailable on the server.") from error
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        raise ValueError("Could not process this voice recording. Try recording again.") from error
    if not result.stdout.startswith(b"OggS"):
        raise ValueError("Could not process this voice recording. Try recording again.")
    return result.stdout
