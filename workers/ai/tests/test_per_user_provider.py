import io
import json
from unittest import mock

from krama_ai.gateway import ModelRequest
from krama_ai.providers import anthropic as anth
from krama_ai.providers.router import PerUserProvider
from krama_ai.providers.stub import StubProvider


def _req(payload):
    return ModelRequest(task="draft_fsd", tier="sonnet", system="s", prompt="p", payload=payload)


def test_no_requester_uses_fallback():
    p = PerUserProvider(StubProvider(), None, None)
    out = p.generate(_req({}))
    assert out.provider == "stub" and out.data == {"fsd": None}


def test_requester_with_key_uses_anthropic_stream():
    p = PerUserProvider(StubProvider(), "http://api", "t" * 20)
    creds = io.BytesIO(
        json.dumps({"provider": "anthropic", "apiKey": "sk-ant-x", "model": "claude-sonnet-4-5"}).encode()
    )
    stream = [
        b'data: {"type":"message_start","message":{"usage":{"input_tokens":120}}}\n',
        b'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{\\"fsd\\": "}}\n',
        b'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{\\"title\\":\\"T\\"}}"}}\n',
        b'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":9}}\n',
    ]

    class Resp(list):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    calls = []

    def fake_urlopen(req, timeout=None):
        calls.append(req.full_url)
        if "ai-credentials" in req.full_url:
            assert req.headers["X-krama-internal-token"] == "t" * 20
            return mock.MagicMock(__enter__=lambda s: creds, __exit__=lambda *a: False)
        assert req.headers["X-api-key"] == "sk-ant-x"
        return Resp(stream)

    with mock.patch("urllib.request.urlopen", fake_urlopen):
        out = p.generate(_req({"requestedBy": "u1"}))
    assert out.provider == "anthropic" and out.model_id == "claude-sonnet-4-5"
    assert out.data == {"fsd": {"title": "T"}}
    assert out.input_tokens == 120 and out.output_tokens == 9
    assert calls[0].endswith("/api/internal/ai-credentials/u1") and calls[1] == anth.API_URL
