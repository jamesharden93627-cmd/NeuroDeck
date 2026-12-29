"""历史区间异常事件、合并规则、采样空档检测与 AI 负载归因测试。"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

from app.db.history import HistoryRepository
from app.db.history_events import (
    query_history_events,
    query_history_series_with_gaps,
    query_recorded_history_bounds,
)
from app.schemas.dashboard import OllamaUsageEvent, TrendPoint


def test_history_events_merge_gap_and_provider_attribution(tmp_path: Path) -> None:
    repo = HistoryRepository(tmp_path / "events.db", retention_days=30)
    repo.initialize()

    base = datetime.now(timezone.utc).replace(second=0, microsecond=0) - timedelta(hours=1)

    def add_point(offset_sec: int, *, cpu: float = 15.0, gpu: float = 10.0, temp: float | None = 45.0, vram: float = 30.0) -> None:
        repo.save_sample(
            TrendPoint(
                timestamp=base + timedelta(seconds=offset_sec),
                cpu_usage=cpu,
                gpu_usage=gpu,
                gpu_temperature_c=temp,
                ram_usage=40.0,
                vram_usage=vram,
            ),
            [],
        )

    # 1) 瞬时 10 秒 CPU 尖峰（应被过滤，不产生持续事件）
    add_point(0, cpu=20.0)
    add_point(10, cpu=96.0)
    add_point(20, cpu=20.0)

    # 2) 两段持续高 GPU（t=60..130 和 t=250..320，相隔 120s <= 180s），应合并为一段，峰值 97%
    for sec in (60, 90, 120, 130):
        add_point(sec, gpu=92.0, temp=72.0)
    add_point(190, gpu=20.0, temp=55.0)
    for sec in (250, 280, 310, 320):
        add_point(sec, gpu=97.0 if sec == 280 else 91.0, temp=76.0)

    # 在高 GPU 区间写入一条 Ollama 推理记录用于归因
    repo.save_ollama_usage(
        OllamaUsageEvent(
            timestamp=base + timedelta(seconds=260),
            request_id="req-gpu-burst",
            endpoint="/api/chat",
            model="qwen3:32b",
            prompt_tokens=8000,
            completion_tokens=4500,
            tokens_per_second=35.0,
        )
    )

    # 3) 20 分钟未采集空档（t=320 -> t=1520），应输出显式 gap 事件
    for sec in (1520, 1550, 1580, 1600):
        add_point(sec, gpu=90.0, temp=84.0)

    payload = query_history_events(
        repo,
        "24H",
        limit=50,
        from_dt=base - timedelta(minutes=1),
        to_dt=base + timedelta(minutes=35),
        gap_threshold_seconds=600,
    )

    events = payload["events"]
    assert isinstance(events, list)

    # CPU 瞬时尖峰不应上榜
    assert not any(ev["kind"] == "cpu" for ev in events)

    # 存在一条 1200 秒的采样空档
    gaps = [ev for ev in events if ev["kind"] == "gap"]
    assert len(gaps) == 1
    assert gaps[0]["duration_seconds"] == 1200

    # 空档前的两段 GPU 高负载应合并为 1 条，空档后另算 1 条（不被跨空档错误合并）
    gpu_events = [ev for ev in events if ev["kind"] == "gpu"]
    assert len(gpu_events) == 2
    # 最新在前：gpu_events[0] 是空档后的，gpu_events[1] 是合并后的第一段
    merged = gpu_events[1]
    assert merged["peak"] == 97.0
    assert merged["duration_seconds"] == 260
    assert merged["top"] == {"provider": "ollama", "label": "Ollama", "tokens": 12500}

    # 空档后 GPU 温度 84°C 持续 80 秒，应检出 gpu_temp 事件
    temp_events = [ev for ev in events if ev["kind"] == "gpu_temp"]
    assert len(temp_events) == 1
    assert temp_events[0]["peak"] == 84.0
    assert temp_events[0]["unit"] == "°C"

    # 自定义时间窗序列应携带显式空档与统计范围
    series = query_history_series_with_gaps(
        repo,
        from_dt=base - timedelta(minutes=1),
        to_dt=base + timedelta(minutes=35),
        max_points=60,
        gap_threshold_seconds=600,
    )
    assert len(series["points"]) > 0
    assert len(series["gaps"]) == 1

    bounds = query_recorded_history_bounds(repo)
    assert bounds["samples"] == 16
    assert bounds["earliest"] is not None
    assert bounds["latest"] is not None
