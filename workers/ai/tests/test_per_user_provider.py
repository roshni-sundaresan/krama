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
        json.dumps(
            {"provider": "anthropic", "protocol": "anthropic", "apiKey": "sk-ant-x", "model": "claude-sonnet-5-5"}
        ).encode()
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
    assert out.provider == "anthropic" and out.model_id == "claude-sonnet-5-5"
    assert out.data == {"fsd": {"title": "T"}}
    assert out.input_tokens == 120 and out.output_tokens == 9
    assert "/api/internal/ai-credentials/u1?capability=fsd" in calls[0] and calls[1] == anth.API_URL


def test_deepseek_route_uses_openai_style_stream():
    p = PerUserProvider(StubProvider(), "http://api", "t" * 20)
    creds = {
        "provider": "deepseek",
        "protocol": "openai",
        "baseUrl": "https://api.deepseek.com",
        "apiKey": "sk-deep",
        "model": "deepseek-v4-pro",
    }
    stream = [
        b'data: {"choices":[{"delta":{"content":"{\\"cases\\": []}"}}]}\n',
        b'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":7}}\n',
        b"data: [DONE]\n",
    ]
    seen = {}

    class Resp(list):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def fake_urlopen(req, timeout=None):
        if "ai-credentials" in req.full_url:
            assert "capability=testcases" in req.full_url
            return mock.MagicMock(__enter__=lambda s: io.BytesIO(json.dumps(creds).encode()), __exit__=lambda *a: False)
        seen["url"] = req.full_url
        seen["auth"] = req.headers["Authorization"]
        seen["body"] = json.loads(req.data)
        return Resp(stream)

    req = ModelRequest(task="draft_test_cases", tier="sonnet", system="s", prompt="p", payload={"requestedBy": "u2"})
    with mock.patch("urllib.request.urlopen", fake_urlopen):
        out = p.generate(req)
    assert seen["url"] == "https://api.deepseek.com/chat/completions"
    assert seen["auth"] == "Bearer sk-deep"
    assert seen["body"]["model"] == "deepseek-v4-pro" and seen["body"]["response_format"] == {"type": "json_object"}
    assert out.provider == "DeepSeek" and out.data == {"cases": []}
    assert out.input_tokens == 50 and out.output_tokens == 7


def test_rules_choice_uses_fallback():
    p = PerUserProvider(StubProvider(), "http://api", "t" * 20)
    with mock.patch(
        "urllib.request.urlopen",
        lambda req, timeout=None: mock.MagicMock(
            __enter__=lambda s: io.BytesIO(b'{"provider":"rules"}'), __exit__=lambda *a: False
        ),
    ):
        out = p.generate(_req({"requestedBy": "u3"}))
    assert out.provider == "stub"


def test_deep_audit_is_normalised_not_failed():
    from krama_ai.activities import normalise_audit

    r = normalise_audit(
        {
            "readiness_assessment": {"status": "Needs clarification", "confidence_score": 0.7},
            "adversarial_gap_matrix": [{"brd_ref": "FR-001", "severity": "critical"}, {"severity": "HIGH"}],
            "sign_off_blocker_questions": [{"question": "Who approves?"}],
        }
    )
    assert r["readiness_assessment"]["status"] == "NEEDS_CLARIFICATION"
    assert r["readiness_assessment"]["confidence_score"] == 70
    assert [g["severity"] for g in r["adversarial_gap_matrix"]] == ["CRITICAL_BLOCKER"]
    assert r["sign_off_blocker_questions"][0]["priority_rank"] == 1
    assert normalise_audit({})["readiness_assessment"]["status"] == "NEEDS_CLARIFICATION"


def test_http_errors_say_what_happened_and_send_a_user_agent():
    import pytest

    from krama_ai.providers.http_errors import ProviderKeyError, raise_for_status
    from krama_ai.providers.openai_compat import OpenAICompatProvider

    with pytest.raises(ProviderKeyError, match="HTTP 403.*proxy or firewall"):
        raise_for_status("DeepSeek", "deepseek-v4-pro", 403, "HTML page (likely a proxy, firewall or gateway): <html>")
    with pytest.raises(ProviderKeyError, match="HTTP 401.*Authentication Fails"):
        raise_for_status("DeepSeek", "deepseek-v4-pro", 401, "Authentication Fails, Your api key is invalid")

    seen = {}

    def fake(req, timeout=None):
        seen["ua"] = req.headers.get("User-agent")
        raise RuntimeError("stop")

    with mock.patch("urllib.request.urlopen", fake), pytest.raises(RuntimeError):
        OpenAICompatProvider("DeepSeek", "https://api.deepseek.com", "sk-x", "deepseek-v4-pro").generate(_req({}))
    assert seen["ua"].startswith("Krama-AI-Worker")


def test_cut_off_answer_is_continued_from_where_it_stopped():
    from krama_ai.providers.continuation import CONTINUE, join_parts
    from krama_ai.providers.openai_compat import OpenAICompatProvider

    calls = []

    class Resp(list):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def fake(req, timeout=None):
        body = json.loads(req.data)
        calls.append(body)
        if len(calls) == 1:  # first part, cut off mid-JSON
            return Resp(
                [b'data: {"choices":[{"delta":{"content":"{\\"items\\": [1, 2,"},"finish_reason":"length"}]}\n']
            )
        return Resp([b'data: {"choices":[{"delta":{"content":" 3]}"},"finish_reason":"stop"}]}\n'])

    with mock.patch("urllib.request.urlopen", fake):
        out = OpenAICompatProvider(
            "DeepSeek", "https://api.deepseek.com", "sk-x", "deepseek-v4-pro", 64000, 128000
        ).generate(_req({}))
    assert out.data == {"items": [1, 2, 3]}
    assert len(calls) == 2
    assert calls[0]["response_format"] == {"type": "json_object"} and "response_format" not in calls[1]
    assert calls[1]["messages"][-2] == {"role": "assistant", "content": '{"items": [1, 2,'}
    assert calls[1]["messages"][-1]["content"] == CONTINUE
    assert (
        join_parts('{"a": "the quick brown fox jumps', 'the quick brown fox jumps over"}')
        == '{"a": "the quick brown fox jumps over"}'
    )
    assert join_parts('{"a": [1, 2,', "```json\n 3]}") == '{"a": [1, 2, 3]}'


def test_output_limits_per_model():
    from krama_ai.providers.router import output_limits

    assert output_limits("deepseek", "deepseek-v4-pro") == (64000, 128000)
    assert output_limits("zenmux", "anthropic/claude-sonnet-5.5") == (32000, 128000)
    assert output_limits("zenmux", "anthropic/claude-haiku-4.5") == (32000, 64000)
    assert output_limits("openai_compatible", "some-model") == (32000, 32000)


def test_pause_stops_a_streaming_call():
    import pytest

    from krama_ai.providers import progress
    from krama_ai.providers.openai_compat import OpenAICompatProvider

    class Resp(list):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    fake_activity = mock.MagicMock(in_activity=lambda: True, is_cancelled=lambda: True)
    with (
        mock.patch("urllib.request.urlopen", lambda req, timeout=None: Resp([b'data: {"choices":[]}\n'] * 3)),
        mock.patch.dict("sys.modules", {"temporalio.activity": fake_activity}),
        mock.patch("temporalio.activity", fake_activity, create=True),
    ):
        progress._state.at = 0.0
        with pytest.raises(progress.Paused):
            OpenAICompatProvider("DeepSeek", "https://api.deepseek.com", "sk-x", "deepseek-v4-pro").generate(_req({}))


def test_memory_instructions_are_added_to_the_prompt():
    from krama_ai.activities import AiActivities
    from krama_ai.config import DEFAULT_PRICING
    from krama_ai.gateway import ModelGateway

    seen = {}

    class Spy:
        name = "spy"

        def generate(self, request):
            seen["prompt"] = request.prompt
            from krama_ai.gateway import ModelResponse

            return ModelResponse(
                data={"reply": "ok", "actions": []}, provider="spy", model_id="m", input_tokens=1, output_tokens=1
            )

    class Mem:
        def get(self, project_id, capability):
            seen["args"] = (project_id, capability)
            return [{"scope": "ORG", "text": "Always follow the Idealake BRD template."}]

    acts = AiActivities(ModelGateway(Spy(), DEFAULT_PRICING, hooks=[]), Mem())
    out = acts.run_task({"task": "chat", "projectId": "p1", "message": "hi"})
    assert out["data"]["reply"] == "ok"
    assert seen["args"] == ("p1", "chat")
    assert "Always follow the Idealake BRD template." in seen["prompt"]
