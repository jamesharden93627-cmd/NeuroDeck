"""跨平台主机与 GPU 指标采集（优先原生 NVML / AMD ADL2，并支持空闲低功耗退避）。"""

from __future__ import annotations

import asyncio
import csv
import io
import json
import os
import platform
import sys
import time
from collections.abc import Callable
from typing import Any

import psutil

from app.collectors.amd_adl import AmdAdlReader
from app.collectors.base import BaseCollector
from app.collectors.nvml import NvmlReader, ThrottleAccumulator, decode_throttle_reasons
from app.schemas.dashboard import HardwareSnapshot

_NVIDIA_SMI_MISSING_BACKOFF_SECONDS = 60.0
_IDLE_ENTER_SECONDS = 20.0
_GENERIC_GPU_NAMES = frozenset({"Windows GPU", "AMD Radeon(TM) Graphics", "AMD Radeon Graphics"})


def _safe_float(value: str) -> float | None:
    """将 nvidia-smi 的 N/A 安全转换为空值。"""

    cleaned = value.strip()
    if not cleaned or cleaned.upper() in {"N/A", "[N/A]"}:
        return None
    try:
        return float(cleaned)
    except ValueError:
        return None


def _detect_cpu_name() -> str:
    """一次性读取可读 CPU 型号，避免每次轮询重复访问系统接口。"""

    if sys.platform == "win32":
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
            ) as key:
                value, _ = winreg.QueryValueEx(key, "ProcessorNameString")
                cleaned = " ".join(str(value).split())
                if cleaned:
                    return cleaned
        except OSError:
            pass
    return " ".join(platform.processor().split())


class HardwareCollector(BaseCollector[HardwareSnapshot]):
    """采集 CPU/RAM/磁盘吞吐，并优先使用原生 NVML / ADL2 读取 GPU 遥测。

    - NVIDIA 优先复用 System32 `nvml.dll`（<1ms、含功耗上限、PCIe、P-State、降频原因累计），
      不可用时回退 `nvidia-smi`（缺失时 60 秒退避避免每秒起失败子进程）。
    - AMD 融合 Windows 性能计数器显存读数与 ADL2 PMLog（独显优先、RDP/息屏兼容、610M 异常功耗屏蔽）。
    - 支持空闲/休眠 GPU 低功耗退避（参考 Argus `gpu/power.rs`）：检测到独显处于非 D0 状态时
      跳过驱动查询防止唤醒；空闲持续超过阈值时可自动退避至 20 秒一次，推理启动立即唤醒。
    """

    _GPU_QUERY = (
        "name,utilization.gpu,memory.used,memory.total,temperature.gpu,"
        "power.draw,fan.speed"
    )

    def __init__(
        self,
        amd_reader: AmdAdlReader | None = None,
        nvml_reader: NvmlReader | None = None,
        is_gpu_workload_active: Callable[[], bool] | None = None,
        is_gpu_powered_on: Callable[[], bool | None] | None = None,
        gpu_idle_backoff_mode: str | None = None,
        gpu_idle_backoff_seconds: float | None = None,
    ) -> None:
        self._cached_windows_gpu: dict[str, object] | None = None
        self._windows_gpu_cached_at = 0.0
        self._cpu_name = _detect_cpu_name()
        self._cpu_cores_physical = psutil.cpu_count(logical=False) or 0
        self._cpu_cores_logical = psutil.cpu_count(logical=True) or 0
        self._amd_reader = amd_reader if amd_reader is not None else AmdAdlReader()
        self._nvml_reader = nvml_reader if nvml_reader is not None else NvmlReader()
        self._throttle_accumulator = ThrottleAccumulator()
        self._nvidia_smi_missing_until = 0.0
        self._last_disk_io: tuple[float, int, int] | None = None

        self._is_gpu_workload_active = is_gpu_workload_active
        self._is_gpu_powered_on = is_gpu_powered_on
        mode = (
            gpu_idle_backoff_mode
            if gpu_idle_backoff_mode is not None
            else os.getenv("NEURODECK_GPU_IDLE_BACKOFF", "auto")
        ).strip().lower()
        self._idle_backoff_mode = mode if mode in {"auto", "always", "off"} else "auto"
        backoff_env = os.getenv("NEURODECK_GPU_IDLE_BACKOFF_SECONDS", "20")
        self._idle_backoff_seconds = max(
            1.0,
            gpu_idle_backoff_seconds if gpu_idle_backoff_seconds is not None else float(backoff_env),
        )
        self._last_gpu_dict: dict[str, object] | None = None
        self._last_gpu_queried_at = 0.0
        self._gpu_idle_since: float | None = None
        self._hybrid_gpu_detected = False

    def set_workload_active_probe(self, probe: Callable[[], bool] | None) -> None:
        """注册本地推理活跃度探针，有推理请求时立即跳过 GPU 空闲退避。"""

        self._is_gpu_workload_active = probe

    def close(self) -> None:
        """释放底层硬件驱动句柄。"""

        self._amd_reader.close()
        self._nvml_reader.close()

    def _sample_disk_io(self) -> tuple[float, float]:
        """按字节差值计算实时磁盘读/写吞吐（MB/s），首帧安全返回 0。"""

        try:
            counters = psutil.disk_io_counters()
        except OSError:
            return 0.0, 0.0
        if counters is None:
            return 0.0, 0.0
        now = time.monotonic()
        read_bytes = int(counters.read_bytes)
        write_bytes = int(counters.write_bytes)
        previous = self._last_disk_io
        self._last_disk_io = (now, read_bytes, write_bytes)
        if previous is None:
            return 0.0, 0.0
        elapsed = now - previous[0]
        if elapsed <= 0.05:
            return 0.0, 0.0
        read_mb_s = max(0.0, (read_bytes - previous[1]) / elapsed / (1024 * 1024))
        write_mb_s = max(0.0, (write_bytes - previous[2]) / elapsed / (1024 * 1024))
        return round(read_mb_s, 1), round(write_mb_s, 1)

    def _workload_active(self) -> bool:
        if self._is_gpu_workload_active is None:
            return False
        try:
            return bool(self._is_gpu_workload_active())
        except Exception:
            return False

    def _gpu_sleeping_snapshot(self) -> dict[str, object] | None:
        """当外部电源探针明确报告独显不在 D0 状态时，返回不唤醒驱动的低功耗快照。"""

        if self._is_gpu_powered_on is None:
            return None
        try:
            powered_on = self._is_gpu_powered_on()
        except Exception:
            return None
        if powered_on is not False:
            return None
        cached = self._last_gpu_dict or {}
        return {
            "gpu_available": bool(cached.get("gpu_available", True)),
            "gpu_name": cached.get("gpu_name", "GPU (Suspended)"),
            "gpu_usage": 0.0,
            "vram_used_gb": float(cached.get("vram_used_gb", 0.0) or 0.0),
            "vram_total_gb": float(cached.get("vram_total_gb", 0.0) or 0.0),
            "gpu_temperature_c": None,
            "gpu_hotspot_c": None,
            "gpu_power_w": None,
            "gpu_power_limit_w": cached.get("gpu_power_limit_w"),
            "gpu_fan_percent": None,
            "gpu_fan_state": None,
            "gpu_clock_mhz": None,
            "gpu_pstate": None,
            "gpu_pcie_gen": None,
            "gpu_pcie_width": None,
            "gpu_throttle_reasons": [],
            "gpu_throttle_seconds": dict(self._throttle_accumulator.totals),
            "gpu_telemetry_source": cached.get("gpu_telemetry_source"),
            "gpu_kind": cached.get("gpu_kind"),
            "gpu_low_power": True,
        }

    def _should_use_idle_backoff(self, now: float) -> bool:
        """判断本次是否复用最近 GPU 驱动读数，避免在混合/空闲状态下高频唤醒独显。"""

        if self._idle_backoff_mode == "off" or self._last_gpu_dict is None:
            return False
        if self._workload_active():
            self._gpu_idle_since = None
            return False
        if self._idle_backoff_mode == "auto" and not self._hybrid_gpu_detected:
            return False
        if self._gpu_idle_since is None or (now - self._gpu_idle_since) < _IDLE_ENTER_SECONDS:
            return False
        return (now - self._last_gpu_queried_at) < self._idle_backoff_seconds

    def _record_gpu_activity(self, gpu: dict[str, object] | None, now: float) -> None:
        self._last_gpu_queried_at = now
        self._last_gpu_dict = dict(gpu) if gpu is not None else None
        if gpu is None:
            self._gpu_idle_since = None
            return
        usage = float(gpu.get("gpu_usage") or 0.0)
        throttled = bool(gpu.get("gpu_throttle_reasons"))
        if usage <= 0.5 and not throttled and not self._workload_active():
            if self._gpu_idle_since is None:
                self._gpu_idle_since = now
        else:
            self._gpu_idle_since = None

    async def collect(self) -> HardwareSnapshot:
        """并行收集系统和 GPU 数据。"""

        memory = psutil.virtual_memory()
        frequency = psutil.cpu_freq()
        disk_read_mb_s, disk_write_mb_s = self._sample_disk_io()
        base = HardwareSnapshot(
            cpu_name=self._cpu_name,
            cpu_cores_physical=self._cpu_cores_physical,
            cpu_cores_logical=self._cpu_cores_logical,
            cpu_usage=round(psutil.cpu_percent(interval=None), 1),
            cpu_frequency_mhz=round(frequency.current, 0) if frequency else 0.0,
            ram_used_gb=round((memory.total - memory.available) / 1024**3, 1),
            ram_total_gb=round(memory.total / 1024**3, 1),
            disk_read_mb_s=disk_read_mb_s,
            disk_write_mb_s=disk_write_mb_s,
            uptime_seconds=max(0, int(time.time() - psutil.boot_time())),
        )

        now = time.monotonic()
        sleeping = self._gpu_sleeping_snapshot()
        if sleeping is not None:
            return base.model_copy(update=sleeping)

        if self._should_use_idle_backoff(now) and self._last_gpu_dict is not None:
            cached = dict(self._last_gpu_dict)
            cached["gpu_low_power"] = True
            return base.model_copy(update=cached)

        gpu = await self._collect_nvidia()
        if gpu is None and sys.platform == "win32":
            gpu = await self._collect_windows_gpu()
            adl = await asyncio.to_thread(self._amd_reader.read)
            if adl is not None:
                merged = dict(gpu) if gpu else {
                    "gpu_available": True,
                    "gpu_name": adl.adapter_name or "AMD Radeon GPU",
                }
                if adl.adapter_name and str(merged.get("gpu_name") or "") in _GENERIC_GPU_NAMES:
                    merged["gpu_name"] = adl.adapter_name
                if adl.gpu_usage is not None:
                    merged["gpu_usage"] = adl.gpu_usage
                if adl.gpu_temperature_c is not None:
                    merged["gpu_temperature_c"] = adl.gpu_temperature_c
                if adl.gpu_hotspot_c is not None:
                    merged["gpu_hotspot_c"] = adl.gpu_hotspot_c
                if adl.gpu_power_w is not None:
                    merged["gpu_power_w"] = adl.gpu_power_w
                if adl.gpu_fan_percent is not None:
                    merged["gpu_fan_percent"] = adl.gpu_fan_percent
                if adl.gpu_fan_state is not None:
                    merged["gpu_fan_state"] = adl.gpu_fan_state
                if adl.gpu_clock_mhz is not None:
                    merged["gpu_clock_mhz"] = adl.gpu_clock_mhz
                if adl.gpu_kind is not None:
                    merged["gpu_kind"] = adl.gpu_kind
                merged["gpu_telemetry_source"] = "adl"
                merged["gpu_low_power"] = False
                gpu = merged
        self._record_gpu_activity(gpu, now)
        return base.model_copy(update=gpu) if gpu else base

    async def _collect_nvidia(self) -> dict[str, object] | None:
        """优先原生 NVML，不可用或被黑名单跳过时回退到系统自带 nvidia-smi。"""

        reading = await asyncio.to_thread(self._nvml_reader.read)
        if reading is not None:
            throttle_reasons = decode_throttle_reasons(reading.throttle_mask)
            throttle_seconds = self._throttle_accumulator.update(throttle_reasons)
            return {
                "gpu_available": True,
                "gpu_name": reading.name,
                "gpu_usage": round(reading.gpu_usage or 0.0, 1),
                "vram_used_gb": reading.vram_used_gb if reading.vram_used_gb is not None else 0.0,
                "vram_total_gb": reading.vram_total_gb if reading.vram_total_gb is not None else 0.0,
                "gpu_temperature_c": reading.gpu_temperature_c,
                "gpu_power_w": reading.gpu_power_w,
                "gpu_power_limit_w": reading.gpu_power_limit_w,
                "gpu_fan_percent": reading.gpu_fan_percent,
                "gpu_fan_state": reading.gpu_fan_state,
                "gpu_clock_mhz": reading.gpu_clock_mhz,
                "gpu_pstate": reading.gpu_pstate,
                "gpu_pcie_gen": reading.gpu_pcie_gen,
                "gpu_pcie_width": reading.gpu_pcie_width,
                "gpu_throttle_reasons": throttle_reasons,
                "gpu_throttle_seconds": throttle_seconds,
                "gpu_telemetry_source": "nvml",
                "gpu_kind": "discrete",
                "gpu_low_power": False,
            }

        return await self._collect_nvidia_smi()

    async def _collect_nvidia_smi(self) -> dict[str, object] | None:
        """使用系统自带 nvidia-smi 读取首张 GPU；命令不存在时退避 60 秒。"""

        now = time.monotonic()
        if now < self._nvidia_smi_missing_until:
            return None

        try:
            process = await asyncio.create_subprocess_exec(
                "nvidia-smi",
                f"--query-gpu={self._GPU_QUERY}",
                "--format=csv,noheader,nounits",
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
            stdout, _ = await asyncio.wait_for(process.communicate(), timeout=1.5)
        except FileNotFoundError:
            self._nvidia_smi_missing_until = now + _NVIDIA_SMI_MISSING_BACKOFF_SECONDS
            return None
        except (TimeoutError, OSError):
            return None

        if process.returncode != 0 or not stdout:
            return None

        row = next(csv.reader(io.StringIO(stdout.decode(errors="replace"))), None)
        if not row or len(row) < 7:
            return None

        gpu_usage = _safe_float(row[1]) or 0.0
        vram_used = (_safe_float(row[2]) or 0.0) / 1024
        vram_total = (_safe_float(row[3]) or 0.0) / 1024
        fan = _safe_float(row[6])
        fan_state = "spinning" if fan is not None and fan > 0 else ("stopped" if fan == 0 else None)
        return {
            "gpu_available": True,
            "gpu_name": row[0].strip(),
            "gpu_usage": round(gpu_usage, 1),
            "vram_used_gb": round(vram_used, 1),
            "vram_total_gb": round(vram_total, 1),
            "gpu_temperature_c": _safe_float(row[4]),
            "gpu_power_w": _safe_float(row[5]),
            "gpu_fan_percent": fan,
            "gpu_fan_state": fan_state,
            "gpu_telemetry_source": "nvidia-smi",
            "gpu_kind": "discrete",
            "gpu_low_power": False,
        }

    async def _collect_windows_gpu(self) -> dict[str, object] | None:
        """通过 Windows 性能计数器读取 AMD/Intel 等非 NVIDIA GPU。

        PowerShell 冷启动相对昂贵，因此结果缓存 10 秒。温度、功耗等 Windows
        没有稳定公共计数器的字段保持为空，避免将估算值伪装成硬件读数。
        """

        now = time.monotonic()
        if self._cached_windows_gpu and now - self._windows_gpu_cached_at < 10:
            return self._cached_windows_gpu

        script = r"""
$ErrorActionPreference = 'Stop'
$memorySamples = (Get-Counter '\GPU Adapter Memory(*)\Dedicated Usage').CounterSamples
$best = $memorySamples | Sort-Object CookedValue -Descending | Select-Object -First 1
if (-not $best) { exit 1 }
$match = [regex]::Match($best.InstanceName, 'luid_0x[0-9a-f]+_0x[0-9a-f]+_phys_\d+')
$luid = $match.Value
$usage = 0
if ($luid) {
  $engineSamples = (Get-Counter '\GPU Engine(*)\Utilization Percentage').CounterSamples |
    Where-Object { $_.InstanceName -like "*$luid*" }
  $usage = [Math]::Min(100, (($engineSamples | Measure-Object CookedValue -Sum).Sum))
}
$total = Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Video' -ErrorAction SilentlyContinue |
  ForEach-Object { Get-ChildItem $_.PSPath -ErrorAction SilentlyContinue } |
  ForEach-Object { (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).'HardwareInformation.qwMemorySize' } |
  Measure-Object -Maximum | Select-Object -ExpandProperty Maximum
$adapters = @(Get-CimInstance Win32_VideoController |
  Where-Object Name -Match 'AMD|NVIDIA|Intel|Arc|Radeon|GeForce')
$adapter = $adapters | Sort-Object AdapterRAM -Descending | Select-Object -First 1
[pscustomobject]@{
  name = if ($adapter) { $adapter.Name } else { 'Windows GPU' }
  adapter_count = $adapters.Count
  usage = [Math]::Round($usage, 1)
  vram_used = [Math]::Round($best.CookedValue / 1GB, 1)
  vram_total = if ($total) { [Math]::Round($total / 1GB, 1) } else { 0 }
} | ConvertTo-Json -Compress
"""

        try:
            process = await asyncio.create_subprocess_exec(
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                script,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
            stdout, _ = await asyncio.wait_for(process.communicate(), timeout=5)
            payload: dict[str, Any] = json.loads(stdout.decode(errors="replace"))
        except (
            FileNotFoundError,
            TimeoutError,
            OSError,
            json.JSONDecodeError,
            UnicodeDecodeError,
        ):
            return self._cached_windows_gpu

        if process.returncode != 0:
            return self._cached_windows_gpu

        if int(payload.get("adapter_count") or 0) >= 2:
            self._hybrid_gpu_detected = True

        self._cached_windows_gpu = {
            "gpu_available": True,
            "gpu_name": str(payload.get("name") or "Windows GPU"),
            "gpu_usage": float(payload.get("usage") or 0),
            "vram_used_gb": float(payload.get("vram_used") or 0),
            "vram_total_gb": float(payload.get("vram_total") or 0),
            "gpu_telemetry_source": "windows",
            "gpu_low_power": False,
        }
        self._windows_gpu_cached_at = time.monotonic()
        return self._cached_windows_gpu
