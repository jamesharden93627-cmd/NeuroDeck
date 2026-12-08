"""硬件采集器 AMD ADL2 传感器融合与磁盘 IO 速率测试。"""

from __future__ import annotations

import asyncio
import sys
from types import SimpleNamespace

import pytest

from app.collectors.amd_adl import AmdSensorReading
from app.collectors.hardware import HardwareCollector


class _StubAmdReader:
    def __init__(self, reading: AmdSensorReading | None) -> None:
        self._reading = reading
        self.closed = False

    def read(self) -> AmdSensorReading | None:
        return self._reading

    def close(self) -> None:
        self.closed = True


def test_hardware_collector_merges_amd_adl_and_computes_disk_io(monkeypatch: pytest.MonkeyPatch) -> None:
    stub_amd = _StubAmdReader(
        AmdSensorReading(
            gpu_usage=14.5,
            gpu_temperature_c=42.0,
            gpu_hotspot_c=49.0,
            gpu_power_w=38.0,
            gpu_fan_percent=25.0,
            gpu_clock_mhz=1280.0,
        )
    )
    collector = HardwareCollector(amd_reader=stub_amd)  # type: ignore[arg-type]

    async def no_nvidia() -> None:
        return None

    async def fake_win_gpu() -> dict[str, object]:
        return {
            "gpu_available": True,
            "gpu_name": "AMD Radeon RX 7800 XT",
            "gpu_usage": 1.0,
            "vram_used_gb": 6.4,
            "vram_total_gb": 16.0,
            "gpu_temperature_c": None,
            "gpu_power_w": None,
            "gpu_fan_percent": None,
        }

    monkeypatch.setattr(collector, "_collect_nvidia", no_nvidia)
    monkeypatch.setattr(collector, "_collect_windows_gpu", fake_win_gpu)
    monkeypatch.setattr(sys, "platform", "win32")

    # 模拟磁盘读写 1 秒内分别增长 200 MB / 50 MB（不替换全局 time.monotonic 以免影响 asyncio 事件循环）
    ios = iter([
        SimpleNamespace(read_bytes=1000, write_bytes=2000),
        SimpleNamespace(read_bytes=1000 + 200 * 1024 * 1024, write_bytes=2000 + 50 * 1024 * 1024),
    ])
    monkeypatch.setattr("app.collectors.hardware.psutil.disk_io_counters", lambda: next(ios))

    first = asyncio.run(collector.collect())
    assert collector._last_disk_io is not None
    # 把上一帧时间回拨 1.0 秒以稳定测试吞吐换算
    t0, r0, w0 = collector._last_disk_io
    collector._last_disk_io = (t0 - 1.0, r0, w0)
    second = asyncio.run(collector.collect())
    collector.close()

    assert stub_amd.closed is True
    assert first.disk_read_mb_s == 0.0
    assert first.disk_write_mb_s == 0.0
    assert 180.0 <= second.disk_read_mb_s <= 210.0
    assert 45.0 <= second.disk_write_mb_s <= 55.0
    assert second.gpu_name == "AMD Radeon RX 7800 XT"
    assert second.gpu_usage == 14.5
    assert second.gpu_temperature_c == 42.0
    assert second.gpu_hotspot_c == 49.0
    assert second.gpu_power_w == 38.0
    assert second.gpu_fan_percent == 25.0
    assert second.gpu_clock_mhz == 1280.0
    assert second.vram_used_gb == 6.4
