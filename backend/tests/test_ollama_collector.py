"""Ollama 状态、上下文与吞吐口径回归测试。"""

import asyncio

import httpx

from app.collectors.ollama import OllamaCollector
from app.schemas.dashboard import OllamaUsageSummary
from app.services.ollama_live import OllamaLiveSnapshot


def test_idle_snapshot_resets_live_speed_but_keeps_last_exact_speed() -> None:
    """生成结束后当前速度必须归零，最近一次精确速度仍供完成事件使用。"""

    collector = OllamaCollector("http://unused")
    snapshot = collector._snapshot(
        OllamaUsageSummary(
            total_tokens=120,
            tokens_7d=450,
            tokens_30d=900,
            tokens_per_second=24.5,
            context_used=4_096,
        ),
        OllamaLiveSnapshot(),
        provider="ollama",
        online=True,
        status="idle",
    )
    asyncio.run(collector.close())

    assert snapshot.tokens_per_second == 0
    assert snapshot.last_tokens_per_second == 24.5
    assert snapshot.context_used == 4_096
    assert snapshot.total_tokens == 120
    assert snapshot.tokens_7d == 450
    assert snapshot.tokens_30d == 900


def test_loaded_runtime_context_takes_priority_over_model_capacity() -> None:
    """页面应显示 /api/ps 的 32K 运行时配置，而不是模型文件声明的 256K 上限。"""

    async def collect() -> tuple[int, str]:
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/api/ps":
                return httpx.Response(
                    200,
                    json={
                        "models": [
                            {
                                "name": "qwen-test",
                                "context_length": 32_768,
                                "size_vram": 1024,
                            }
                        ]
                    },
                )
            return httpx.Response(
                200,
                json={
                    "model_info": {"qwen.context_length": 262_144},
                    "details": {"quantization_level": "Q4"},
                },
            )

        collector = OllamaCollector("http://test")
        await collector._client.aclose()
        collector._client = httpx.AsyncClient(
            base_url="http://test",
            transport=httpx.MockTransport(handler),
        )
        try:
            snapshot = await collector.collect()
            return snapshot.context_size, snapshot.status
        finally:
            await collector.close()

    context_size, status = asyncio.run(collect())
    assert context_size == 32_768
    assert status == "idle"



def test_list_models_merges_tags_with_ps_and_unloads() -> None:
    """list_models 应把驻留模型排在前面并合并显存占用，unload_model 应发送 keep_alive=0。"""

    captured_unload: list[dict[str, object]] = []

    async def run() -> tuple[dict[str, object], dict[str, object]]:
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/api/tags":
                return httpx.Response(
                    200,
                    json={
                        "models": [
                            {
                                "name": "qwen3.5:9b",
                                "size": 6 * 1024**3,
                                "details": {
                                    "parameter_size": "9B",
                                    "quantization_level": "Q4_K_M",
                                    "family": "qwen3",
                                },
                            },
                            {
                                "name": "gemma4:26b",
                                "size": 16 * 1024**3,
                                "details": {
                                    "parameter_size": "26B",
                                    "quantization_level": "Q4_K_M",
                                    "family": "gemma",
                                },
                            },
                        ]
                    },
                )
            if request.url.path == "/api/ps":
                return httpx.Response(
                    200,
                    json={
                        "models": [
                            {
                                "name": "qwen3.5:9b",
                                "size_vram": 7 * 1024**3,
                                "context_length": 32_768,
                            }
                        ]
                    },
                )
            if request.url.path == "/api/generate":
                import json

                captured_unload.append(json.loads(request.content.decode()))
                return httpx.Response(200, json={"done": True})
            return httpx.Response(404)

        collector = OllamaCollector("http://test")
        await collector._client.aclose()
        collector._client = httpx.AsyncClient(
            base_url="http://test",
            transport=httpx.MockTransport(handler),
        )
        try:
            listed = await collector.list_models()
            unloaded = await collector.unload_model("qwen3.5:9b")
            return listed, unloaded
        finally:
            await collector.close()

    listed, unloaded = asyncio.run(run())
    assert listed["online"] is True
    assert listed["loaded_count"] == 1
    models = listed["models"]
    assert isinstance(models, list) and len(models) == 2
    assert models[0]["name"] == "qwen3.5:9b"
    assert models[0]["loaded"] is True
    assert models[0]["size_vram_gb"] == 7.0
    assert models[1]["name"] == "gemma4:26b"
    assert models[1]["loaded"] is False
    assert unloaded["ok"] is True
    assert captured_unload == [{"model": "qwen3.5:9b", "keep_alive": 0, "stream": False}]


def test_llamacpp_router_collect_list_and_unload() -> None:
    """LlamaCollector 应识别 llama-server Router，读取预设上下文与状态，并通过 /models/unload 卸载。"""

    from app.collectors.llama import LlamaCollector

    captured_actions: list[tuple[str, dict[str, object]]] = []

    async def run() -> tuple[object, dict[str, object], dict[str, object], dict[str, object]]:
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/props":
                return httpx.Response(
                    200,
                    json={
                        "role": "router",
                        "max_instances": 1,
                        "models_autoload": True,
                        "build_info": "b13171-88405c1af",
                        "default_generation_settings": {"n_ctx": 0},
                    },
                )
            if request.url.path == "/models":
                return httpx.Response(
                    200,
                    json={
                        "data": [
                            {
                                "id": "MedGemma-2-26B",
                                "status": {
                                    "value": "unloaded",
                                    "args": [
                                        "llama-server.exe",
                                        "--ctx-size",
                                        "32768",
                                        "--model",
                                        "C:\\nonexistent\\medgemma-2-26B-A4B-it-UD-Q3_K_XL.gguf",
                                    ],
                                },
                                "architecture": {"input_modalities": ["text", "image"]},
                                "context_length": 262144,
                            },
                            {
                                "id": "Qwen4-35B-A3B-Uncensored",
                                "status": {
                                    "value": "loaded",
                                    "args": [
                                        "llama-server.exe",
                                        "--ctx-size",
                                        "65536",
                                        "--model",
                                        "C:\\nonexistent\\Qwen4-35B-A3B-abliterated-UD-Q3_K_XL-00001-of-00002.gguf",
                                    ],
                                },
                                "architecture": {"input_modalities": ["text", "image"]},
                                "context_length": 1048576,
                            },
                        ]
                    },
                )
            if request.url.path in {"/models/unload", "/models/load"}:
                import json

                captured_actions.append((request.url.path, json.loads(request.content.decode())))
                return httpx.Response(200, json={"success": True})
            return httpx.Response(404)

        collector = LlamaCollector("http://test")
        await collector._client.aclose()
        collector._client = httpx.AsyncClient(
            base_url="http://test",
            transport=httpx.MockTransport(handler),
        )
        try:
            snap = await collector.collect()
            listed = await collector.list_models()
            unloaded = await collector.unload_model("Qwen4-35B-A3B-Uncensored")
            loaded = await collector.load_model("MedGemma-2-26B")
            return snap, listed, unloaded, loaded
        finally:
            await collector.close()

    snap, listed, unloaded, loaded = asyncio.run(run())
    assert snap.provider == "llama"
    assert snap.online is True
    assert snap.model == "Qwen4-35B-A3B-Uncensored"
    assert snap.context_size == 65_536
    assert "llama.cpp" in (snap.detail or "")
    assert "Q3_K_XL" in (snap.detail or "")

    assert listed["online"] is True
    assert listed["backend"] == "llamacpp"
    assert listed["router_mode"] is True
    assert listed["can_unload"] is True
    assert listed["loaded_count"] == 1
    models = listed["models"]
    assert isinstance(models, list) and len(models) == 2
    assert models[0]["name"] == "Qwen4-35B-A3B-Uncensored"
    assert models[0]["loaded"] is True
    assert models[0]["context_length"] == 65_536
    assert models[0]["quantization_level"] == "Q3_K_XL"
    assert models[1]["name"] == "MedGemma-2-26B"
    assert models[1]["loaded"] is False
    assert models[1]["context_length"] == 32_768

    assert unloaded["ok"] is True
    assert loaded["ok"] is True
    assert captured_actions == [
        ("/models/unload", {"model": "Qwen4-35B-A3B-Uncensored"}),
        ("/models/load", {"model": "MedGemma-2-26B"}),
    ]

