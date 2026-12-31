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
    pcie_calls: list[str | None] = []
    monkeypatch.setattr(
        "app.collectors.hardware._read_windows_gpu_pcie_link",
        lambda pnp=None: (pcie_calls.append(pnp) or (3, 16)),
    )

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
    assert second.gpu_telemetry_source == "adl"
    assert second.gpu_pcie_gen == 3
    assert second.gpu_pcie_width == 16
    assert len(pcie_calls) == 1


def test_amd_adl_adapter_selection_rdp_discrete_and_610m_suppression() -> None:
    from app.collectors.amd_adl import (
        ADL_ASIC_DISCRETE,
        ADL_ASIC_FUSION,
        ADL_ASIC_INTEGRATED,
        AmdAdapterCandidate,
        classify_amd_asic_family,
        extract_pci_device_id,
        select_best_amd_adapter,
        should_suppress_amd_power,
    )

    # 息屏或 RDP 时所有索引 iPresent=0 但 iExist=1，仍应选中支持 PMLog 的适配器。
    rdp_only = select_best_amd_adapter([
        AmdAdapterCandidate(0, 3, 0, 0, present=False, exist=True, name="RX 7800 XT", gpu_kind="discrete", has_pmlog=True),
        AmdAdapterCandidate(1, 3, 0, 0, present=False, exist=False, name="Ghost", gpu_kind="discrete", has_pmlog=True),
    ])
    assert rdp_only is not None
    assert rdp_only.adapter_index == 0

    # 同一张物理卡多索引去重优先 present=True；多物理卡共存时独显优先于核显。
    best = select_best_amd_adapter([
        AmdAdapterCandidate(0, 10, 0, 0, present=True, exist=True, name="Radeon 610M", pnp_string="PCI\\VEN_1002&DEV_164E", gpu_kind="integrated", has_pmlog=True),
        AmdAdapterCandidate(1, 3, 0, 0, present=False, exist=True, name="RX 7900 XTX", gpu_kind="discrete", has_pmlog=True),
        AmdAdapterCandidate(2, 3, 0, 0, present=True, exist=True, name="RX 7900 XTX", gpu_kind="discrete", has_pmlog=True),
    ])
    assert best is not None
    assert best.adapter_index == 2

    # 分类与 Radeon 610M (13C0 / 164E) 异常功耗屏蔽
    assert classify_amd_asic_family(ADL_ASIC_DISCRETE, 0xFF) == "discrete"
    assert classify_amd_asic_family(ADL_ASIC_INTEGRATED, 0xFF) == "integrated"
    assert classify_amd_asic_family(ADL_ASIC_FUSION, 0xFF) == "integrated"
    assert extract_pci_device_id("PCI\\VEN_1002&DEV_164E&SUBSYS_0000\x00&DEV_9999") == "164E"
    assert should_suppress_amd_power(None, "164E") is True
    assert should_suppress_amd_power(None, "13c0") is True
    assert should_suppress_amd_power("integrated", "744C") is True
    assert should_suppress_amd_power("discrete", "744C") is False


def test_nvml_decode_throttle_accumulation_and_fan_states() -> None:
    from app.collectors.nvml import (
        NvmlReading,
        ThrottleAccumulator,
        decode_throttle_reasons,
        resolve_fan_state,
    )

    # hw_thermal 已置位时省略泛化 hw_slowdown，避免重复噪音。
    assert decode_throttle_reasons(0x4 | 0x8 | 0x40) == ["power_cap", "hw_thermal"]
    assert decode_throttle_reasons(0x8) == ["hw_slowdown"]
    assert decode_throttle_reasons(0) == []

    acc = ThrottleAccumulator()
    assert acc.update(["power_cap"], now=100.0) == {}
    assert acc.update(["power_cap"], now=102.5) == {"power_cap": 2.5}
    # 超过 30 秒的休眠空档按上限 30 秒封顶，不虚增数小时降频时间。
    assert acc.update(["sw_thermal"], now=500.0) == {"power_cap": 2.5, "sw_thermal": 30.0}

    assert resolve_fan_state(35.0, 2) == "spinning"
    assert resolve_fan_state(0.0, 2) == "stopped"
    assert resolve_fan_state(0.0, 0) == "no_fan"
    assert resolve_fan_state(None, 0) == "no_fan"
    assert resolve_fan_state(0.0, None) is None

    class _StubNvml:
        def __init__(self) -> None:
            self.calls = 0
            self.closed = False

        def read(self) -> NvmlReading:
            self.calls += 1
            return NvmlReading(
                name="NVIDIA GeForce RTX 4090",
                gpu_usage=88.0,
                vram_used_gb=18.2,
                vram_total_gb=24.0,
                gpu_temperature_c=74.0,
                gpu_power_w=385.0,
                gpu_power_limit_w=450.0,
                gpu_fan_percent=0.0,
                gpu_fan_state="stopped",
                gpu_clock_mhz=2520.0,
                gpu_pstate="P0",
                gpu_pcie_gen=4,
                gpu_pcie_width=16,
                throttle_mask=0x4,
            )

        def close(self) -> None:
            self.closed = True

    stub_nvml = _StubNvml()
    collector = HardwareCollector(nvml_reader=stub_nvml, gpu_idle_backoff_mode="off")  # type: ignore[arg-type]
    snap = asyncio.run(collector.collect())
    collector.close()

    assert stub_nvml.closed is True
    assert snap.gpu_available is True
    assert snap.gpu_telemetry_source == "nvml"
    assert snap.gpu_power_limit_w == 450.0
    assert snap.gpu_pcie_gen == 4
    assert snap.gpu_pcie_width == 16
    assert snap.gpu_pstate == "P0"
    assert snap.gpu_fan_state == "stopped"
    assert snap.gpu_throttle_reasons == ["power_cap"]
    assert snap.gpu_low_power is False


def test_hardware_collector_gpu_low_power_sleep_and_idle_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.collectors.nvml import NvmlReading

    class _CountingNvml:
        def __init__(self) -> None:
            self.calls = 0

        def read(self) -> NvmlReading:
            self.calls += 1
            return NvmlReading(
                name="RTX 4060 Laptop GPU",
                gpu_usage=0.0,
                vram_used_gb=0.2,
                vram_total_gb=8.0,
                gpu_temperature_c=38.0,
                gpu_power_w=5.0,
            )

        def close(self) -> None:
            pass

    nvml = _CountingNvml()
    powered_on = True
    workload_active = False

    collector = HardwareCollector(
        nvml_reader=nvml,  # type: ignore[arg-type]
        is_gpu_workload_active=lambda: workload_active,
        is_gpu_powered_on=lambda: powered_on,
        gpu_idle_backoff_mode="always",
        gpu_idle_backoff_seconds=20.0,
    )

    # 第一次正常采样建立基线
    first = asyncio.run(collector.collect())
    assert nvml.calls == 1
    assert first.gpu_low_power is False

    # 模拟已连续空闲超过 20 秒且距上次采样不到 20 秒：应复用缓存，不调用 NVML
    assert collector._gpu_idle_since is not None
    collector._gpu_idle_since -= 25.0
    second = asyncio.run(collector.collect())
    assert nvml.calls == 1
    assert second.gpu_low_power is True
    assert second.gpu_temperature_c == 38.0

    # 本地推理启动后立即跳过退避，实时采样
    workload_active = True
    third = asyncio.run(collector.collect())
    assert nvml.calls == 2
    assert third.gpu_low_power is False

    # 独显断电（非 D0）时跳过驱动查询，清零传感器读数并标记 gpu_low_power
    workload_active = False
    powered_on = False
    fourth = asyncio.run(collector.collect())
    assert nvml.calls == 2
    assert fourth.gpu_low_power is True
    assert fourth.gpu_temperature_c is None
    assert fourth.gpu_power_w is None
    assert fourth.gpu_name == "RTX 4060 Laptop GPU"


def test_hardware_collector_extended_host_metrics(monkeypatch: pytest.MonkeyPatch) -> None:
    collector = HardwareCollector(amd_reader=None, nvml_reader=None)  # type: ignore[arg-type]

    async def no_nvidia() -> None:
        return None

    monkeypatch.setattr(collector, "_collect_nvidia", no_nvidia)
    monkeypatch.setattr(
        "app.collectors.hardware.psutil.cpu_percent",
        lambda interval=None, percpu=False: [12.0, 28.0, 40.0, 20.0] if percpu else 25.0,
    )
    monkeypatch.setattr(
        "app.collectors.hardware.psutil.cpu_times_percent",
        lambda interval=None: SimpleNamespace(system=9.5, user=15.5, idle=75.0),
    )

    net_samples = iter([
        SimpleNamespace(bytes_recv=1_000_000, bytes_sent=500_000),
        SimpleNamespace(
            bytes_recv=1_000_000 + 25 * 1024 * 1024,
            bytes_sent=500_000 + 10 * 1024 * 1024,
        ),
    ])
    monkeypatch.setattr(
        "app.collectors.hardware.psutil.net_if_stats",
        lambda: {"eth0": SimpleNamespace(isup=True)},
    )
    monkeypatch.setattr(
        "app.collectors.hardware.psutil.net_io_counters",
        lambda pernic=False: {"eth0": SimpleNamespace(bytes_recv=2000, bytes_sent=1000)} if pernic else next(net_samples),
    )

    first = asyncio.run(collector.collect())
    assert collector._last_net_io is not None
    t0, r0, s0 = collector._last_net_io
    collector._last_net_io = (t0 - 1.0, r0, s0)
    second = asyncio.run(collector.collect())
    collector.close()

    assert first.cpu_per_core_usage == [12.0, 28.0, 40.0, 20.0]
    assert first.cpu_usage == 25.0
    assert first.cpu_kernel_usage == 9.5
    assert first.ram_available_gb >= 0.0
    assert first.process_count >= 1
    assert first.thread_count >= 1
    assert first.net_interface_name == "eth0"
    assert 22.0 <= second.net_recv_mb_s <= 28.0
    assert 8.0 <= second.net_send_mb_s <= 12.0


