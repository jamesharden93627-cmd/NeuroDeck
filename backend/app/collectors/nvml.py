"""通过驱动自带的 NVML 原生读取 NVIDIA GPU 遥测，替代每秒启动 nvidia-smi 子进程。

设计参考 Argus 的 `hardware/nvml.rs` 踩坑经验（仅借鉴思路，未复制代码）：
- Windows 只从 System32 加载驱动附带的 ``nvml.dll``，不搜索 PATH，避免加载到旧版或伪造 DLL；
- 已知个别驱动在 NVML 初始化/唤醒时会触发访问冲突，命中黑名单版本时直接停用 NVML；
- 风扇读数为 0 时再查询风扇数量，区分「停转」与「板卡无风扇/不支持」；
- 降频原因用驱动的当前原因位掩码判断，并在后端本次运行期间累计生效时长。

任何失败都静默返回 None，由调用方回退到 nvidia-smi，不影响主采集循环。
"""

from __future__ import annotations

import ctypes
import os
import sys
import threading
import time
from dataclasses import dataclass, field

# nvmlClocksEventReason* 位（nvml.h）。HwSlowdown(0x8) 会在硬件温控与外部功率制动时一并置位。
_REASON_BITS: tuple[tuple[int, str], ...] = (
    (0x0000000000000004, "power_cap"),
    (0x0000000000000008, "hw_slowdown"),
    (0x0000000000000010, "sync_boost"),
    (0x0000000000000020, "sw_thermal"),
    (0x0000000000000040, "hw_thermal"),
    (0x0000000000000080, "power_brake"),
    (0x0000000000000100, "display_clock"),
)

# 已知在唤醒时与 NVML 初始化发生访问冲突的驱动：Windows 驱动版本 32.0.15.6624 对应
# System32\nvml.dll 文件版本 8.17.15.6624。命中时保留 nvidia-smi/Windows 计数器读数。
_BLOCKED_NVML_FILE_VERSIONS = {(8, 17, 15, 6624)}

_NVML_SUCCESS = 0
_NVML_ERROR_NOT_SUPPORTED = 3
_NVML_TEMPERATURE_GPU = 0
_NVML_CLOCK_GRAPHICS = 0
_NVML_PSTATE_UNKNOWN = 32
_FAN_COUNT_RETRY_SECONDS = 5.0
# 累计降频时长时，单次采样间隔上限：服务暂停/休眠后的长空档不计入降频时间。
_MAX_ACCOUNTED_INTERVAL_SECONDS = 30.0


def decode_throttle_reasons(mask: int | None) -> list[str]:
    """把降频原因位掩码转换为稳定的字符串列表。

    当硬件温控或外部功率制动已明确置位时，省略泛化的 ``hw_slowdown``，避免重复提示。
    """

    if not mask:
        return []
    reasons = [name for bit, name in _REASON_BITS if mask & bit]
    if "hw_slowdown" in reasons and ({"hw_thermal", "power_brake"} & set(reasons)):
        reasons.remove("hw_slowdown")
    return reasons


@dataclass
class ThrottleAccumulator:
    """按真实采样间隔累计各降频原因生效的秒数。"""

    totals: dict[str, float] = field(default_factory=dict)
    _last_at: float | None = None

    def update(self, reasons: list[str], now: float | None = None) -> dict[str, float]:
        current = time.monotonic() if now is None else now
        if self._last_at is not None:
            elapsed = min(max(0.0, current - self._last_at), _MAX_ACCOUNTED_INTERVAL_SECONDS)
            for reason in reasons:
                self.totals[reason] = self.totals.get(reason, 0.0) + elapsed
        self._last_at = current
        return {key: round(value, 1) for key, value in self.totals.items() if value > 0}


def resolve_fan_state(fan_percent: float | None, fan_count: int | None) -> str | None:
    """区分风扇转动、停转与无风扇；读不到风扇数量时不猜测。"""

    if fan_percent is None:
        return "no_fan" if fan_count == 0 else None
    if fan_percent > 0:
        return "spinning"
    if fan_count is None:
        return None
    return "no_fan" if fan_count == 0 else "stopped"


@dataclass(frozen=True, slots=True)
class NvmlReading:
    """单次 NVML 读数；每个字段独立校验，缺测为 None。"""

    name: str
    gpu_usage: float | None = None
    vram_used_gb: float | None = None
    vram_total_gb: float | None = None
    gpu_temperature_c: float | None = None
    gpu_power_w: float | None = None
    gpu_power_limit_w: float | None = None
    gpu_fan_percent: float | None = None
    gpu_fan_state: str | None = None
    gpu_clock_mhz: float | None = None
    gpu_pstate: str | None = None
    gpu_pcie_gen: int | None = None
    gpu_pcie_width: int | None = None
    throttle_mask: int | None = None


class _Utilization(ctypes.Structure):
    _fields_ = [("gpu", ctypes.c_uint), ("memory", ctypes.c_uint)]


class _Memory(ctypes.Structure):
    _fields_ = [("total", ctypes.c_ulonglong), ("free", ctypes.c_ulonglong), ("used", ctypes.c_ulonglong)]


def _windows_file_version(path: str) -> tuple[int, int, int, int] | None:
    """读取 Windows PE 文件版本；失败返回 None。"""

    if sys.platform != "win32":
        return None
    try:
        version = ctypes.WinDLL("version.dll")
        version.GetFileVersionInfoSizeW.argtypes = [ctypes.c_wchar_p, ctypes.c_void_p]
        version.GetFileVersionInfoSizeW.restype = ctypes.c_uint32
        version.GetFileVersionInfoW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p]
        version.GetFileVersionInfoW.restype = ctypes.c_int
        version.VerQueryValueW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_uint)]
        version.VerQueryValueW.restype = ctypes.c_int

        size = version.GetFileVersionInfoSizeW(path, None)
        if not size:
            return None
        buffer = ctypes.create_string_buffer(size)
        if not version.GetFileVersionInfoW(path, 0, size, buffer):
            return None
        value = ctypes.c_void_p()
        length = ctypes.c_uint()
        if not version.VerQueryValueW(buffer, "\\", ctypes.byref(value), ctypes.byref(length)):
            return None
        # VS_FIXEDFILEINFO: dwSignature, dwStrucVersion, dwFileVersionMS, dwFileVersionLS, ...
        words = ctypes.cast(value, ctypes.POINTER(ctypes.c_uint32))
        ms, ls = words[2], words[3]
        return (ms >> 16, ms & 0xFFFF, ls >> 16, ls & 0xFFFF)
    except (OSError, AttributeError, ValueError):
        return None


class NvmlReader:
    """延迟初始化并复用 NVML 句柄；不可用时永久禁用，调用方回退 nvidia-smi。"""

    def __init__(self, enabled: bool | None = None) -> None:
        if enabled is None:
            enabled = os.getenv("NEURODECK_NVML", "1").strip().lower() not in {"0", "false", "off", "no"}
        self._enabled = enabled
        self._lock = threading.Lock()
        self._initialized = False
        self._available = False
        self._lib: ctypes.CDLL | None = None
        self._handle = ctypes.c_void_p()
        self._fan_count: int | None = None
        self._fan_count_retry_at = 0.0
        self._fan_seen_spinning = False
        self.disabled_reason: str | None = None

    @property
    def available(self) -> bool:
        return self._available

    def _load_library(self) -> ctypes.CDLL | None:
        if sys.platform == "win32":
            system_root = os.environ.get("SystemRoot") or os.environ.get("WINDIR") or r"C:\Windows"
            path = os.path.join(system_root, "System32", "nvml.dll")
            if not os.path.isfile(path):
                self.disabled_reason = "nvml.dll not found in System32"
                return None
            file_version = _windows_file_version(path)
            if file_version in _BLOCKED_NVML_FILE_VERSIONS:
                self.disabled_reason = f"blocked NVML version {'.'.join(map(str, file_version))}"
                return None
            return ctypes.WinDLL(path)
        if sys.platform.startswith("linux"):
            return ctypes.CDLL("libnvidia-ml.so.1")
        self.disabled_reason = "unsupported platform"
        return None

    def _ensure_initialized(self) -> bool:
        if self._initialized:
            return self._available
        self._initialized = True
        if not self._enabled:
            self.disabled_reason = "disabled by NEURODECK_NVML"
            return False
        try:
            lib = self._load_library()
            if lib is None:
                return False
            init = getattr(lib, "nvmlInit_v2", None) or getattr(lib, "nvmlInit")
            if init() != _NVML_SUCCESS:
                self.disabled_reason = "nvmlInit failed"
                return False
            count = ctypes.c_uint(0)
            get_count = getattr(lib, "nvmlDeviceGetCount_v2", None) or getattr(lib, "nvmlDeviceGetCount")
            if get_count(ctypes.byref(count)) != _NVML_SUCCESS or count.value == 0:
                self.disabled_reason = "no NVIDIA device"
                lib.nvmlShutdown()
                return False
            handle = ctypes.c_void_p()
            get_handle = getattr(lib, "nvmlDeviceGetHandleByIndex_v2", None) or getattr(lib, "nvmlDeviceGetHandleByIndex")
            if get_handle(0, ctypes.byref(handle)) != _NVML_SUCCESS:
                self.disabled_reason = "nvmlDeviceGetHandleByIndex failed"
                lib.nvmlShutdown()
                return False
            self._lib = lib
            self._handle = handle
            self._available = True
            return True
        except (OSError, AttributeError) as exc:
            self.disabled_reason = type(exc).__name__
            return False

    def _uint(self, func_name: str, *args: object) -> int | None:
        func = getattr(self._lib, func_name, None)
        if func is None:
            return None
        out = ctypes.c_uint(0)
        if func(self._handle, *args, ctypes.byref(out)) != _NVML_SUCCESS:
            return None
        return int(out.value)

    def _throttle_mask(self) -> int | None:
        for name in ("nvmlDeviceGetCurrentClocksEventReasons", "nvmlDeviceGetCurrentClocksThrottleReasons"):
            func = getattr(self._lib, name, None)
            if func is None:
                continue
            out = ctypes.c_ulonglong(0)
            if func(self._handle, ctypes.byref(out)) == _NVML_SUCCESS:
                return int(out.value)
        return None

    def read(self) -> NvmlReading | None:
        """读取一次首张 NVIDIA GPU；任何驱动异常都返回 None。"""

        with self._lock:
            if not self._ensure_initialized() or self._lib is None:
                return None
            try:
                return self._read_locked()
            except (OSError, ValueError):
                return None

    def _read_locked(self) -> NvmlReading:
        lib = self._lib
        assert lib is not None
        name_buffer = ctypes.create_string_buffer(96)
        name = "NVIDIA GPU"
        if lib.nvmlDeviceGetName(self._handle, name_buffer, 96) == _NVML_SUCCESS:
            name = name_buffer.value.decode(errors="replace").strip() or name

        utilization = _Utilization()
        gpu_usage: float | None = None
        if lib.nvmlDeviceGetUtilizationRates(self._handle, ctypes.byref(utilization)) == _NVML_SUCCESS:
            gpu_usage = float(min(100, utilization.gpu))

        memory = _Memory()
        vram_used = vram_total = None
        if lib.nvmlDeviceGetMemoryInfo(self._handle, ctypes.byref(memory)) == _NVML_SUCCESS and memory.total:
            vram_used = round(memory.used / 1024**3, 1)
            vram_total = round(memory.total / 1024**3, 1)

        temperature = self._uint("nvmlDeviceGetTemperature", _NVML_TEMPERATURE_GPU)
        power_mw = self._uint("nvmlDeviceGetPowerUsage")
        limit_mw = self._uint("nvmlDeviceGetEnforcedPowerLimit")
        fan = self._uint("nvmlDeviceGetFanSpeed")
        # 0xFFFF 等哨兵值视为缺测。
        fan_percent = float(fan) if fan is not None and fan <= 100 else None
        if fan_percent and fan_percent > 0:
            self._fan_seen_spinning = True
        elif self._fan_count is None and not self._fan_seen_spinning:
            now = time.monotonic()
            if now >= self._fan_count_retry_at:
                num_fans_func = getattr(lib, "nvmlDeviceGetNumFans", None)
                if num_fans_func is not None:
                    out = ctypes.c_uint(0)
                    rc = num_fans_func(self._handle, ctypes.byref(out))
                    if rc == _NVML_SUCCESS:
                        self._fan_count = int(out.value)
                    elif rc == _NVML_ERROR_NOT_SUPPORTED:
                        self._fan_count = 0
                    else:
                        self._fan_count_retry_at = now + _FAN_COUNT_RETRY_SECONDS
                else:
                    self._fan_count_retry_at = now + _FAN_COUNT_RETRY_SECONDS
        fan_state = resolve_fan_state(fan_percent, None if self._fan_seen_spinning else self._fan_count)
        if self._fan_seen_spinning and fan_percent == 0:
            fan_state = "stopped"

        clock = self._uint("nvmlDeviceGetClockInfo", _NVML_CLOCK_GRAPHICS)
        pstate_value: int | None = None
        pstate_func = getattr(lib, "nvmlDeviceGetPerformanceState", None)
        if pstate_func is not None:
            out = ctypes.c_int(0)
            if pstate_func(self._handle, ctypes.byref(out)) == _NVML_SUCCESS and out.value != _NVML_PSTATE_UNKNOWN:
                pstate_value = int(out.value)

        pcie_gen = self._uint("nvmlDeviceGetCurrPcieLinkGeneration")
        pcie_width = self._uint("nvmlDeviceGetCurrPcieLinkWidth")
        return NvmlReading(
            name=name,
            gpu_usage=gpu_usage,
            vram_used_gb=vram_used,
            vram_total_gb=vram_total,
            gpu_temperature_c=float(temperature) if temperature is not None and 0 < temperature < 130 else None,
            gpu_power_w=round(power_mw / 1000, 1) if power_mw is not None and power_mw < 2_000_000 else None,
            gpu_power_limit_w=round(limit_mw / 1000, 1) if limit_mw else None,
            gpu_fan_percent=fan_percent,
            gpu_fan_state=fan_state,
            gpu_clock_mhz=float(clock) if clock else None,
            gpu_pstate=f"P{pstate_value}" if pstate_value is not None and 0 <= pstate_value <= 15 else None,
            gpu_pcie_gen=pcie_gen if pcie_gen and pcie_gen <= 8 else None,
            gpu_pcie_width=pcie_width if pcie_width and pcie_width <= 32 else None,
            throttle_mask=self._throttle_mask(),
        )

    def close(self) -> None:
        with self._lock:
            if self._lib is not None and self._available:
                try:
                    self._lib.nvmlShutdown()
                except OSError:
                    pass
            self._lib = None
            self._available = False
