"""跨平台主机与 GPU 指标采集（优先原生 NVML / AMD ADL2，并支持空闲低功耗退避）。"""

from __future__ import annotations

import asyncio
import csv
import ctypes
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
from app.schemas.dashboard import DiskVolumeInfo, HardwareSnapshot

_NVIDIA_SMI_MISSING_BACKOFF_SECONDS = 60.0
_IDLE_ENTER_SECONDS = 20.0
_VOLUMES_CACHE_SECONDS = 30.0
_NET_IFACE_CACHE_SECONDS = 30.0
_PROC_SUMMARY_CACHE_SECONDS = 3.0
_GENERIC_GPU_NAMES = frozenset({"Windows GPU", "AMD Radeon(TM) Graphics", "AMD Radeon Graphics"})
_VIRTUAL_NET_KEYWORDS = ("loopback", "vethernet", "wsl", "docker", "clash", "mihomo", "tun", "tap", "tailscale", "zerotier")
_SKIP_FSTYPES = frozenset({"squashfs", "tmpfs", "devtmpfs", "overlay", "proc", "sysfs", "cgroup", "cgroup2", "autofs"})


class _WindowsPerformanceInfo(ctypes.Structure):
    _fields_ = [
        ("cb", ctypes.c_uint32),
        ("CommitTotal", ctypes.c_size_t),
        ("CommitLimit", ctypes.c_size_t),
        ("CommitPeak", ctypes.c_size_t),
        ("PhysicalTotal", ctypes.c_size_t),
        ("PhysicalAvailable", ctypes.c_size_t),
        ("SystemCache", ctypes.c_size_t),
        ("KernelTotal", ctypes.c_size_t),
        ("KernelPaged", ctypes.c_size_t),
        ("KernelNonpaged", ctypes.c_size_t),
        ("PageSize", ctypes.c_size_t),
        ("HandleCount", ctypes.c_uint32),
        ("ProcessCount", ctypes.c_uint32),
        ("ThreadCount", ctypes.c_uint32),
    ]


def _read_windows_performance_info() -> dict[str, float | int] | None:
    """调用标准无特权 Win32 GetPerformanceInfo 一次性读取提交内存、系统缓存、进程/线程/句柄总数。"""

    if sys.platform != "win32":
        return None
    try:
        psapi = ctypes.WinDLL("psapi.dll")
        psapi.GetPerformanceInfo.argtypes = [ctypes.POINTER(_WindowsPerformanceInfo), ctypes.c_uint32]
        psapi.GetPerformanceInfo.restype = ctypes.c_int
        info = _WindowsPerformanceInfo()
        info.cb = ctypes.sizeof(info)
        if not psapi.GetPerformanceInfo(ctypes.byref(info), info.cb):
            return None
        page = float(info.PageSize or 4096)
        gb = 1024.0**3
        return {
            "committed_gb": round(info.CommitTotal * page / gb, 1),
            "commit_limit_gb": round(info.CommitLimit * page / gb, 1),
            "cached_gb": round(info.SystemCache * page / gb, 1),
            "process_count": int(info.ProcessCount),
            "thread_count": int(info.ThreadCount),
            "handle_count": int(info.HandleCount),
        }
    except (OSError, AttributeError, ValueError):
        return None


_PCIE_CACHE_SECONDS = 15.0
_CM_GETIDLIST_FILTER_CLASS = 0x00000200
_CM_GETIDLIST_FILTER_PRESENT = 0x00000100
_DEVPROP_TYPE_UINT32 = 7
_DISPLAY_CLASS_GUID = "{4d36e968-e325-11ce-bfc1-08002be10318}"


class _WinGuid(ctypes.Structure):
    _fields_ = [
        ("Data1", ctypes.c_uint32),
        ("Data2", ctypes.c_uint16),
        ("Data3", ctypes.c_uint16),
        ("Data4", ctypes.c_ubyte * 8),
    ]


class _DevPropKey(ctypes.Structure):
    _fields_ = [
        ("fmtid", _WinGuid),
        ("pid", ctypes.c_uint32),
    ]


def _make_pci_devpropkey(pid: int) -> _DevPropKey:
    """构造 Windows pciprop.h DEVPKEY_PciDevice_* 键（GUID {3AB22E31-8264-4B4E-9AF5-A8D2D8E33E62}）。"""

    guid = _WinGuid(
        0x3AB22E31,
        0x8264,
        0x4B4E,
        (ctypes.c_ubyte * 8)(0x9A, 0xF5, 0xA8, 0xD2, 0xD8, 0xE3, 0x3E, 0x62),
    )
    return _DevPropKey(guid, pid)


def _read_windows_gpu_pcie_link(preferred_pnp: str | None = None) -> tuple[int | None, int | None]:
    """通过标准无特权 cfgmgr32.dll 读取显卡当前协商 PCIe 代数与通道宽度（支持 AMD/NVIDIA/Intel）。"""

    if sys.platform != "win32":
        return None, None
    try:
        cfgmgr = ctypes.WinDLL("cfgmgr32.dll")
        cfgmgr.CM_Locate_DevNodeW.argtypes = [ctypes.POINTER(ctypes.c_uint32), ctypes.c_wchar_p, ctypes.c_uint32]
        cfgmgr.CM_Locate_DevNodeW.restype = ctypes.c_uint32
        cfgmgr.CM_Get_DevNode_PropertyW.argtypes = [
            ctypes.c_uint32,
            ctypes.POINTER(_DevPropKey),
            ctypes.POINTER(ctypes.c_uint32),
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_uint32),
            ctypes.c_uint32,
        ]
        cfgmgr.CM_Get_DevNode_PropertyW.restype = ctypes.c_uint32

        key_curr_speed = _make_pci_devpropkey(9)   # DEVPKEY_PciDevice_CurrentLinkSpeed
        key_curr_width = _make_pci_devpropkey(10)  # DEVPKEY_PciDevice_CurrentLinkWidth
        key_max_speed = _make_pci_devpropkey(11)   # DEVPKEY_PciDevice_MaxLinkSpeed
        key_max_width = _make_pci_devpropkey(12)   # DEVPKEY_PciDevice_MaxLinkWidth

        def read_u32(devinst: int, key: _DevPropKey) -> int | None:
            prop_type = ctypes.c_uint32(0)
            val = ctypes.c_uint32(0)
            buf_len = ctypes.c_uint32(ctypes.sizeof(val))
            rc = cfgmgr.CM_Get_DevNode_PropertyW(
                devinst,
                ctypes.byref(key),
                ctypes.byref(prop_type),
                ctypes.byref(val),
                ctypes.byref(buf_len),
                0,
            )
            if rc == 0 and prop_type.value == _DEVPROP_TYPE_UINT32 and val.value > 0:
                return int(val.value)
            return None

        def query_instance(pnp_id: str) -> tuple[int | None, int | None]:
            cleaned = pnp_id.split("\x00", 1)[0].strip()
            if not cleaned:
                return None, None
            devinst = ctypes.c_uint32(0)
            if cfgmgr.CM_Locate_DevNodeW(ctypes.byref(devinst), cleaned, 0) != 0:
                return None, None
            gen = read_u32(devinst.value, key_curr_speed) or read_u32(devinst.value, key_max_speed)
            width = read_u32(devinst.value, key_curr_width) or read_u32(devinst.value, key_max_width)
            if gen is not None and not (1 <= gen <= 7):
                gen = None
            if width is not None and not (1 <= width <= 32):
                width = None
            return gen, width

        if preferred_pnp:
            gen, width = query_instance(preferred_pnp)
            if gen is not None and width is not None:
                return gen, width

        # 回退枚举所有已挂载 Display 类设备，优先通道更宽的 PCI 独显
        cfgmgr.CM_Get_Device_ID_List_SizeW.argtypes = [ctypes.POINTER(ctypes.c_uint32), ctypes.c_wchar_p, ctypes.c_uint32]
        cfgmgr.CM_Get_Device_ID_List_SizeW.restype = ctypes.c_uint32
        cfgmgr.CM_Get_Device_ID_ListW.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32]
        cfgmgr.CM_Get_Device_ID_ListW.restype = ctypes.c_uint32

        flags = _CM_GETIDLIST_FILTER_CLASS | _CM_GETIDLIST_FILTER_PRESENT
        list_len = ctypes.c_uint32(0)
        if cfgmgr.CM_Get_Device_ID_List_SizeW(ctypes.byref(list_len), _DISPLAY_CLASS_GUID, flags) != 0 or list_len.value <= 1:
            return None, None
        buf = ctypes.create_unicode_buffer(list_len.value)
        if cfgmgr.CM_Get_Device_ID_ListW(_DISPLAY_CLASS_GUID, buf, list_len.value, flags) != 0:
            return None, None

        raw_ids = [item for item in buf[: list_len.value].split("\x00") if item.upper().startswith("PCI\\")]
        best: tuple[int, int] | None = None
        for dev_id in raw_ids:
            gen, width = query_instance(dev_id)
            if gen is not None and width is not None:
                if best is None or (width, gen) > (best[1], best[0]):
                    best = (gen, width)
        return best if best is not None else (None, None)
    except (OSError, AttributeError, ValueError):
        return None, None


def _safe_float(value: str) -> float | None:
    """将 nvidia-smi 的 N/A 安全转换为空值。"""

    cleaned = value.strip()
    if not cleaned or cleaned.upper() in {"N/A", "[N/A]"}:
        return None
    try:
        return float(cleaned)
    except ValueError:
        return None


def _detect_cpu_identity() -> tuple[str, float]:
    """一次性读取可读 CPU 型号与基准主频（MHz），避免每次轮询重复访问系统接口。"""

    base_mhz = 0.0
    if sys.platform == "win32":
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
            ) as key:
                try:
                    mhz_val, _ = winreg.QueryValueEx(key, "~MHz")
                    base_mhz = float(mhz_val)
                except OSError:
                    pass
                value, _ = winreg.QueryValueEx(key, "ProcessorNameString")
                cleaned = " ".join(str(value).split())
                if cleaned:
                    return cleaned, round(base_mhz, 0)
        except OSError:
            pass
    try:
        freq = psutil.cpu_freq()
        if freq and freq.max:
            base_mhz = float(freq.max)
    except OSError:
        pass
    return " ".join(platform.processor().split()), round(base_mhz, 0)


class HardwareCollector(BaseCollector[HardwareSnapshot]):
    """采集 CPU/RAM/磁盘/网络吞吐，并优先使用原生 NVML / ADL2 读取 GPU 遥测。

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
        self._cpu_name, self._cpu_base_frequency_mhz = _detect_cpu_identity()
        self._cpu_cores_physical = psutil.cpu_count(logical=False) or 0
        self._cpu_cores_logical = psutil.cpu_count(logical=True) or 0
        self._amd_reader = amd_reader if amd_reader is not None else AmdAdlReader()
        self._nvml_reader = nvml_reader if nvml_reader is not None else NvmlReader()
        self._throttle_accumulator = ThrottleAccumulator()
        self._nvidia_smi_missing_until = 0.0
        self._last_disk_io: tuple[float, int, int] | None = None
        self._last_net_io: tuple[float, int, int] | None = None
        self._cached_volumes: list[DiskVolumeInfo] = []
        self._volumes_cached_at = 0.0
        self._cached_net_iface = ""
        self._net_iface_cached_at = 0.0
        self._cached_proc_counts: tuple[int, int, int | None] = (0, 0, None)
        self._proc_counts_cached_at = 0.0
        self._cached_pcie_link: tuple[int | None, int | None] = (None, None)
        self._pcie_link_cached_at = 0.0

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

    def _sample_net_io(self) -> tuple[float, float]:
        """按字节差值计算实时整机网络收/发吞吐（MB/s），首帧安全返回 0。"""

        try:
            counters = psutil.net_io_counters()
        except OSError:
            return 0.0, 0.0
        if counters is None:
            return 0.0, 0.0
        now = time.monotonic()
        recv_bytes = int(counters.bytes_recv)
        sent_bytes = int(counters.bytes_sent)
        previous = self._last_net_io
        self._last_net_io = (now, recv_bytes, sent_bytes)
        if previous is None:
            return 0.0, 0.0
        elapsed = now - previous[0]
        if elapsed <= 0.05:
            return 0.0, 0.0
        recv_mb_s = max(0.0, (recv_bytes - previous[1]) / elapsed / (1024 * 1024))
        sent_mb_s = max(0.0, (sent_bytes - previous[2]) / elapsed / (1024 * 1024))
        return round(recv_mb_s, 2), round(sent_mb_s, 2)

    def _sample_net_interface(self, now: float) -> str:
        """缓存检测当前主要活跃物理网卡名称（避开虚拟/回环接口）。"""

        if self._cached_net_iface and (now - self._net_iface_cached_at) < _NET_IFACE_CACHE_SECONDS:
            return self._cached_net_iface
        try:
            stats = psutil.net_if_stats()
            per_nic = psutil.net_io_counters(pernic=True)
        except OSError:
            return self._cached_net_iface
        candidates: list[tuple[int, int, str]] = []
        for name, st in stats.items():
            if not st.isup:
                continue
            low = name.lower()
            is_virtual = any(k in low for k in _VIRTUAL_NET_KEYWORDS)
            io_nic = per_nic.get(name)
            traffic = int(io_nic.bytes_recv + io_nic.bytes_sent) if io_nic else 0
            candidates.append((1 if is_virtual else 0, -traffic, name))
        if candidates:
            candidates.sort()
            self._cached_net_iface = candidates[0][2]
            self._net_iface_cached_at = now
        return self._cached_net_iface

    def _sample_disk_volumes(self, now: float) -> list[DiskVolumeInfo]:
        """每 30 秒刷新本地已挂载磁盘卷容量信息，用于磁盘详情页展示。"""

        if self._cached_volumes and (now - self._volumes_cached_at) < _VOLUMES_CACHE_SECONDS:
            return self._cached_volumes
        volumes: list[DiskVolumeInfo] = []
        seen: set[str] = set()
        try:
            partitions = psutil.disk_partitions(all=False)
        except OSError:
            return self._cached_volumes
        for part in partitions:
            if not part.mountpoint or part.mountpoint in seen:
                continue
            if part.fstype.lower() in _SKIP_FSTYPES or "cdrom" in part.opts.lower():
                continue
            try:
                usage = psutil.disk_usage(part.mountpoint)
            except OSError:
                continue
            if usage.total <= 0:
                continue
            seen.add(part.mountpoint)
            volumes.append(
                DiskVolumeInfo(
                    mount=part.mountpoint,
                    device=part.device,
                    fstype=part.fstype,
                    used_gb=round(usage.used / 1024**3, 1),
                    total_gb=round(usage.total / 1024**3, 1),
                    percent=round(usage.percent, 1),
                )
            )
            if len(volumes) >= 8:
                break
        self._cached_volumes = volumes
        self._volumes_cached_at = now
        return self._cached_volumes

    def _sample_process_counts(self, now: float, win_perf: dict[str, float | int] | None) -> tuple[int, int, int | None]:
        """读取整机进程、线程与句柄数；Windows 走 GetPerformanceInfo，其他平台每 3 秒轻量汇总。"""

        if win_perf is not None:
            return (
                int(win_perf["process_count"]),
                int(win_perf["thread_count"]),
                int(win_perf["handle_count"]),
            )
        if self._proc_counts_cached_at > 0 and (now - self._proc_counts_cached_at) < _PROC_SUMMARY_CACHE_SECONDS:
            return self._cached_proc_counts
        proc_count = 0
        thread_count = 0
        try:
            for proc in psutil.process_iter(attrs=["num_threads"]):
                proc_count += 1
                nt = proc.info.get("num_threads")
                if isinstance(nt, int):
                    thread_count += nt
        except OSError:
            pass
        self._cached_proc_counts = (proc_count, thread_count, None)
        self._proc_counts_cached_at = now
        return self._cached_proc_counts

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

        now = time.monotonic()
        memory = psutil.virtual_memory()
        frequency = psutil.cpu_freq()
        cpu_usage = round(float(psutil.cpu_percent(interval=None)), 1)
        try:
            times_pct = psutil.cpu_times_percent(interval=None)
            raw_kernel = float(getattr(times_pct, "system", 0.0) or 0.0)
            cpu_kernel_usage = round(max(0.0, min(cpu_usage, raw_kernel)), 1)
        except OSError:
            cpu_kernel_usage = 0.0
        try:
            per_core = [round(float(v), 1) for v in psutil.cpu_percent(interval=None, percpu=True)]
        except OSError:
            per_core = []

        win_perf = _read_windows_performance_info()
        ram_used_gb = round((memory.total - memory.available) / 1024**3, 1)
        ram_total_gb = round(memory.total / 1024**3, 1)
        ram_available_gb = round(memory.available / 1024**3, 1)

        ram_cached_gb: float | None = None
        ram_free_gb: float | None = None
        ram_committed_gb: float | None = None
        ram_commit_limit_gb: float | None = None

        if win_perf is not None:
            ram_cached_gb = float(win_perf["cached_gb"])
            ram_committed_gb = float(win_perf["committed_gb"])
            ram_commit_limit_gb = float(win_perf["commit_limit_gb"])
            ram_free_gb = round(max(0.0, ram_available_gb - ram_cached_gb), 1)
        else:
            cached_bytes = int(getattr(memory, "cached", 0) or 0) + int(getattr(memory, "buffers", 0) or 0)
            if cached_bytes > 0:
                ram_cached_gb = round(cached_bytes / 1024**3, 1)
            free_bytes = getattr(memory, "free", None)
            if isinstance(free_bytes, (int, float)):
                ram_free_gb = round(float(free_bytes) / 1024**3, 1)
            try:
                swap = psutil.swap_memory()
                ram_committed_gb = round((memory.total - memory.available + swap.used) / 1024**3, 1)
                ram_commit_limit_gb = round((memory.total + swap.total) / 1024**3, 1)
            except OSError:
                pass

        disk_read_mb_s, disk_write_mb_s = self._sample_disk_io()
        net_recv_mb_s, net_send_mb_s = self._sample_net_io()
        net_interface_name = self._sample_net_interface(now)
        disk_volumes = self._sample_disk_volumes(now)
        process_count, thread_count, handle_count = self._sample_process_counts(now, win_perf)

        base = HardwareSnapshot(
            cpu_name=self._cpu_name,
            cpu_cores_physical=self._cpu_cores_physical,
            cpu_cores_logical=self._cpu_cores_logical,
            cpu_usage=cpu_usage,
            cpu_kernel_usage=cpu_kernel_usage,
            cpu_per_core_usage=per_core,
            cpu_frequency_mhz=round(frequency.current, 0) if frequency else 0.0,
            cpu_base_frequency_mhz=self._cpu_base_frequency_mhz,
            ram_used_gb=ram_used_gb,
            ram_total_gb=ram_total_gb,
            ram_available_gb=ram_available_gb,
            ram_cached_gb=ram_cached_gb,
            ram_free_gb=ram_free_gb,
            ram_committed_gb=ram_committed_gb,
            ram_commit_limit_gb=ram_commit_limit_gb,
            disk_read_mb_s=disk_read_mb_s,
            disk_write_mb_s=disk_write_mb_s,
            disk_volumes=disk_volumes,
            net_recv_mb_s=net_recv_mb_s,
            net_send_mb_s=net_send_mb_s,
            net_interface_name=net_interface_name,
            process_count=process_count,
            thread_count=thread_count,
            handle_count=handle_count,
            uptime_seconds=max(0, int(time.time() - psutil.boot_time())),
        )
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
            if gpu is not None and (gpu.get("gpu_pcie_gen") is None or gpu.get("gpu_pcie_width") is None):
                if (now - self._pcie_link_cached_at) >= _PCIE_CACHE_SECONDS or self._pcie_link_cached_at == 0.0:
                    pnp_hint = adl.pnp_string if adl is not None else None
                    self._cached_pcie_link = _read_windows_gpu_pcie_link(pnp_hint)
                    self._pcie_link_cached_at = now
                pcie_gen, pcie_width = self._cached_pcie_link
                if pcie_gen is not None and gpu.get("gpu_pcie_gen") is None:
                    gpu["gpu_pcie_gen"] = pcie_gen
                if pcie_width is not None and gpu.get("gpu_pcie_width") is None:
                    gpu["gpu_pcie_width"] = pcie_width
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
