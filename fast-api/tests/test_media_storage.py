import os
import subprocess
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.testclient import TestClient
from imageio_ffmpeg import get_ffmpeg_exe

from app.core.security import require_user
from app.routers.messages import router as message_router
from app.services.chat_media import _encode_voice
from app.services.media import media_path, stream_media


class MediaPathTests(unittest.TestCase):
    def test_relative_media_root_is_resolved_from_backend(self):
        with patch.dict(os.environ, {"MEDIA_ROOT": "test-storage/media"}):
            path = media_path("12345", "67890")

        self.assertTrue(path.is_absolute())
        self.assertEqual(path.parts[-4:], ("test-storage", "media", "12345", "67890"))

    def test_invalid_identifier_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "Invalid media identifier"):
            media_path("../phone", "123")


class LocalMediaResponseTests(unittest.IsolatedAsyncioTestCase):
    async def test_existing_local_file_is_served_without_meta_request(self):
        store = AsyncMock()
        store.rows.return_value = [{
            "media_id": "67890",
            "media_mime_type": "image/jpeg",
            "media_filename": "photo.jpg",
        }]

        directory = Path(__file__).parent / "fixtures" / "media"
        with patch.dict(
            os.environ, {"MEDIA_ROOT": str(directory)}
        ), patch("app.services.media.get_store", return_value=store), patch(
            "app.services.media.cache_media", new_callable=AsyncMock
        ) as cache_media:
            target = Path(directory) / "12345" / "67890"
            response = await stream_media("12345", "67890", None)

        self.assertIsInstance(response, FileResponse)
        self.assertEqual(Path(response.path), target)
        self.assertEqual(response.media_type, "image/jpeg")
        cache_media.assert_not_awaited()


class OutgoingMediaTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(message_router)
        self.user = {"id": "test-user"}
        app.dependency_overrides[require_user] = lambda: self.user
        self.client = TestClient(app)
        self.sender = {"phoneNumberId": "12345", "accessToken": "test-token"}
        self.fields = {"phoneNumberId": "12345", "to": "923001234567"}

    def test_uploaded_document_is_sent_and_saved_in_conversation(self):
        with (
            patch("app.routers.messages.accessible_connection", return_value=self.sender) as access,
            patch("app.services.chat_media.graph", side_effect=[{"id": "67890"}, {"messages": [{"id": "wamid.test"}]}]) as graph,
            patch("app.routers.messages.save_message") as save,
        ):
            response = self.client.post("/api/whatsapp/send-media", data=self.fields, files={"file": ("report.pdf", b"%PDF-sample", "application/pdf")})

        self.assertEqual(response.status_code, 200)
        access.assert_awaited_once_with(self.user, "12345", include_token=True)
        self.assertEqual(graph.await_args_list[0].args[:3], ("12345/media", "test-token", "POST"))
        self.assertEqual(graph.await_args_list[1].args[3]["document"], {"id": "67890", "filename": "report.pdf"})
        message = response.json()["message"]
        self.assertEqual((message["type"], message["media"]["id"], message["direction"]), ("document", "67890", "out"))
        save.assert_awaited_once_with(message, notify=True, source="outgoing")

    def test_recorded_audio_is_uploaded_as_a_voice_note(self):
        with (
            patch("app.routers.messages.accessible_connection", return_value=self.sender),
            patch("app.services.chat_media._encode_voice", return_value=b"OggS-encoded") as encode,
            patch("app.services.chat_media.graph", side_effect=[{"id": "67890"}, {"messages": [{"id": "wamid.voice"}]}]) as graph,
            patch("app.routers.messages.save_message"),
        ):
            response = self.client.post("/api/whatsapp/send-media", data={**self.fields, "voice": "true"},
                                        files={"file": ("voice.webm", b"webm-data", "audio/webm;codecs=opus")})

        self.assertEqual(response.status_code, 200)
        encode.assert_called_once_with(b"webm-data", "audio/webm;codecs=opus")
        upload = graph.await_args_list[0].kwargs["files"]["file"]
        self.assertEqual(upload, ("voice-message.ogg", b"OggS-encoded", "audio/ogg; codecs=opus"))
        self.assertEqual(graph.await_args_list[1].args[3]["audio"], {"id": "67890", "voice": True})

    def test_inaccessible_sender_cannot_upload_media(self):
        with (
            patch("app.routers.messages.accessible_connection", side_effect=HTTPException(403)),
            patch("app.services.chat_media.graph") as graph,
        ):
            response = self.client.post("/api/whatsapp/send-media", data=self.fields,
                                        files={"file": ("report.pdf", b"%PDF-sample", "application/pdf")})

        self.assertEqual(response.status_code, 403)
        graph.assert_not_awaited()


class VoiceEncodingTests(unittest.TestCase):
    def test_browser_timestamp_gap_does_not_extend_the_voice_note(self):
        source = subprocess.run([
            get_ffmpeg_exe(), "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.6",
            "-af", r"asetpts=PTS+if(gte(T\,0.2)\,0.5/TB\,0)", "-c:a", "libopus", "-f", "webm", "pipe:1",
        ], capture_output=True, check=True, timeout=10).stdout

        voice = _encode_voice(source, "audio/webm;codecs=opus")
        self.assertTrue(voice.startswith(b"OggS"))
        header = voice.index(b"OpusHead")
        self.assertEqual(voice[header + 9], 1)
        preskip = int.from_bytes(voice[header + 10:header + 12], "little")
        last_page = voice.rindex(b"OggS")
        end_sample = int.from_bytes(voice[last_page + 6:last_page + 14], "little")
        self.assertAlmostEqual((end_sample - preskip) / 48_000, 0.6, delta=0.02)


if __name__ == "__main__":
    unittest.main()
