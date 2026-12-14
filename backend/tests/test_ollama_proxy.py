"""Ollama 代理数值提取回归测试。"""

from app.services.ollama_proxy import OllamaProxy, _UsageCapture


def test_stream_capture_reads_only_final_usage_chunk() -> None:
    capture = _UsageCapture()
    first_delta = capture.feed(
        b'{"response":"hello","done":false}\n{"model":"qwen-test",'
    )
    final_delta = capture.feed(
        b'"done":true,"prompt_eval_count":12,"eval_count":8,'
        b'"eval_duration":400000000}\n'
    )
    capture.finish()

    event = OllamaProxy._build_event(
        capture.metrics,
        request_id="req-stream",
        endpoint="/api/generate",
        requested_model="fallback",
    )

    assert event is not None
    assert event.model == "qwen-test"
    assert event.prompt_tokens == 12
    assert event.completion_tokens == 8
    assert event.tokens_per_second == 20
    assert first_delta == 1
    assert final_delta == 0


def test_stream_capture_counts_chat_and_openai_compatible_fragments() -> None:
    """原生 chat 与 OpenAI 兼容流都应驱动实时估算。"""

    capture = _UsageCapture()
    delta = capture.feed(
        b'{"message":{"content":"A"},"done":false}\n'
        b'{"choices":[{"delta":{"content":"B"}}]}\n'
    )

    assert delta == 2


def test_stream_capture_counts_anthropic_fragments_and_usage() -> None:
    """Anthropic /v1/messages SSE 流应驱动实时估算并提取 usage。"""

    capture = _UsageCapture()
    d1 = capture.feed(
        b'event: message_start\n'
        b'data: {"type":"message_start","message":{"id":"msg_1","model":"gemma4:26b","usage":{"input_tokens":100,"output_tokens":1}}}\n\n'
    )
    d2 = capture.feed(
        b'event: content_block_delta\n'
        b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n'
    )
    d3 = capture.feed(
        b'event: content_block_delta\n'
        b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" world"}}\n\n'
    )
    d4 = capture.feed(
        b'event: message_delta\n'
        b'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":25}}\n\n'
        b'event: message_stop\n'
        b'data: {"type":"message_stop"}\n\n'
    )
    capture.finish()

    assert d1 == 0
    assert d2 == 1
    assert d3 == 1
    assert d4 == 0
    assert capture.done is True
    assert capture.metrics is not None
    assert capture.metrics["model"] == "gemma4:26b"
    assert capture.metrics["prompt_eval_count"] == 100
    assert capture.metrics["eval_count"] == 25

    event = OllamaProxy._build_event(
        capture.metrics,
        request_id="req-anthropic",
        endpoint="/v1/messages",
        requested_model="fallback",
    )
    assert event is not None
    assert event.model == "gemma4:26b"
    assert event.prompt_tokens == 100
    assert event.completion_tokens == 25


def test_stream_capture_reads_llamacpp_timings_and_reasoning_content() -> None:
    """llama-server OpenAI 流式响应应识别 reasoning_content 并通过 timings 精确计算 tok/s。"""

    capture = _UsageCapture()
    d1 = capture.feed(
        b'data: {"model":"Qwen4-35B-A3B-Uncensored","choices":[{"delta":{"reasoning_content":"Think"}}]}\n\n'
        b'data: {"model":"Qwen4-35B-A3B-Uncensored","choices":[{"delta":{"content":"Answer"}}]}\n\n'
    )
    d2 = capture.feed(
        b'data: {"model":"Qwen4-35B-A3B-Uncensored","choices":[{"delta":{},"finish_reason":"stop"}],'
        b'"usage":{"prompt_tokens":120,"completion_tokens":40},'
        b'"timings":{"prompt_n":120,"prompt_ms":250.0,"predicted_n":40,"predicted_ms":500.0,"predicted_per_second":80.0}}\n\n'
        b'data: [DONE]\n\n'
    )
    capture.finish()

    assert d1 == 2
    assert d2 == 0
    assert capture.done is True

    event = OllamaProxy._build_event(
        capture.metrics,
        request_id="req-llama",
        endpoint="/v1/chat/completions",
        requested_model="fallback",
    )
    assert event is not None
    assert event.model == "Qwen4-35B-A3B-Uncensored"
    assert event.prompt_tokens == 120
    assert event.completion_tokens == 40
    assert event.prompt_eval_duration_ns == 250_000_000
    assert event.eval_duration_ns == 500_000_000
    assert event.total_duration_ns == 750_000_000
    assert event.tokens_per_second == 80.0


