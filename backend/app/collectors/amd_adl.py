"""通过 Windows AMD 驱动自带的 atiadlxx.dll (ADL2) 原生读取 Radeon GPU 传感器。"""

from __future__ import annotations

import ctypes
import sys
import threading
from dataclasses import dataclass


# AMD ADL2 PMLog 传感器索引（源自 AMD ADL SDK adl_defines.h）
_ADL_PMLOG_CLK_GFXCLK = 1
_ADL_PMLOG_TEMPERATURE_EDGE = 8
_ADL_PMLOG_FAN_PERCENTAGE = 15
_ADL_PMLOG_INFO_ACTIVITY_GFX = 19
_ADL_PMLOG_TEMPERATURE_HOTSPOT = 27
_ADL_PMLOG_BOARD_POWER = 41
_ADL_PMLOG_MAX_SENSORS = 256


@dataclass(frozen=True, slots=True)
class AmdSensorReading:
    """单次 AMD GPU 原生传感器快照。"""

    gpu_usage: float | None = None
    gpu_temperature_c: float | None = None
    gpu_hotspot_c: float | None = None
    gpu_power_w: float | None = None
    gpu_fan_percent: float | None = None
    gpu_clock_mhz: float | None = None


class _SingleSensorData(ctypes.Structure):
    _fields_ = [("supported", ctypes.c_int), ("value", ctypes.c_int)]


class _PMLogDataOutput(ctypes.Structure):
    _fields_ = [("size", ctypes.c_int), ("sensors", _SingleSensorData * _ADL_PMLOG_MAX_SENSORS)]


_ALLOC_CALLBACK = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_int)


class AmdAdlReader:
    """复用单个 ADL2 上下文以 <2ms 开销读取 AMD GPU 温度、功耗、风扇与算力。

    非 Windows 平台或未安装 AMD 驱动时静默禁用，不影响主硬件采集流程。
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._initialized = False
        self._available = False
        self._dll: ctypes.WinDLL | None = None
        self._ctx = ctypes.c_void_p()
        self._adapter_index: int | None = None
        self._alloc_buffers: list[ctypes.Array[ctypes.c_char]] = []
        self._alloc_cb = _ALLOC_CALLBACK(self._malloc)

    def _malloc(self, size: int) -> int:
        buf = ctypes.create_string_buffer(max(1, size))
        # 保留引用防止 GC 回收；ADL2 初始化仅分配少量元数据缓冲
        if len(self._alloc_buffers) > 64:
            self._alloc_buffers = self._alloc_buffers[-32:]
        self._alloc_buffers.append(buf)
        return ctypes.addressof(buf)

    def _ensure_initialized(self) -> bool:
        if self._initialized:
            return self._available
        self._initialized = True
        if sys.platform != "win32":
            return False
        try:
            dll = ctypes.WinDLL("atiadlxx.dll")
            if not (
                hasattr(dll, "ADL2_Main_Control_Create")
                and hasattr(dll, "ADL2_Adapter_NumberOfAdapters_Get")
                and hasattr(dll, "ADL2_New_QueryPMLogData_Get")
            ):
                return False

            ctx = ctypes.c_void_p()
            rc = dll.ADL2_Main_Control_Create(self._alloc_cb, 1, ctypes.byref(ctx))
            if rc != 0 or not ctx.value:
                return False

            count = ctypes.c_int(0)
            if dll.ADL2_Adapter_NumberOfAdapters_Get(ctx, ctypes.byref(count)) != 0 or count.value <= 0:
                if hasattr(dll, "ADL2_Main_Control_Destroy"):
                    dll.ADL2_Main_Control_Destroy(ctx)
                return False

            # 找到首个支持 PMLog 温度或功耗读数的独显适配器索引
            selected_idx: int | None = None
            for idx in range(min(count.value, 16)):
                pm = _PMLogDataOutput()
                pm.size = ctypes.sizeof(pm)
                if dll.ADL2_New_QueryPMLogData_Get(ctx, idx, ctypes.byref(pm)) == 0:
                    has_temp = bool(pm.sensors[_ADL_PMLOG_TEMPERATURE_EDGE].supported)
                    has_power = bool(pm.sensors[_ADL_PMLOG_BOARD_POWER].supported)
                    if has_temp or has_power:
                        selected_idx = idx
                        break

            if selected_idx is None:
                if hasattr(dll, "ADL2_Main_Control_Destroy"):
                    dll.ADL2_Main_Control_Destroy(ctx)
                return False

            self._dll = dll
            self._ctx = ctx
            self._adapter_index = selected_idx
            self._available = True
            return True
        except OSError:
            return False
        except Exception:
            return False

    def read(self) -> AmdSensorReading | None:
        """读取一次 AMD 传感器；驱动异常或不可用时返回 None。"""

        with self._lock:
            if not self._ensure_initialized() or self._dll is None or self._adapter_index is None:
                return None
            try:
                pm = _PMLogDataOutput()
                pm.size = ctypes.sizeof(pm)
                rc = self._dll.ADL2_New_QueryPMLogData_Get(self._ctx, self._adapter_index, ctypes.byref(pm))
                if rc != 0:
                    return None

                def sensor_val(index: int) -> float | None:
                    item = pm.sensors[index]
                    if not item.supported:
                        return None
                    return float(item.value)

                temp_edge = sensor_val(_ADL_PMLOG_TEMPERATURE_EDGE)
                temp_hotspot = sensor_val(_ADL_PMLOG_TEMPERATURE_HOTSPOT)
                power_w = sensor_val(_ADL_PMLOG_BOARD_POWER)
                fan_pct = sensor_val(_ADL_PMLOG_FAN_PERCENTAGE)
                gfx_act = sensor_val(_ADL_PMLOG_INFO_ACTIVITY_GFX)
                gfx_clk = sensor_val(_ADL_PMLOG_CLK_GFXCLK)

                return AmdSensorReading(
                    gpu_usage=round(max(0.0, min(100.0, gfx_act)), 1) if gfx_act is not None else None,
                    gpu_temperature_c=round(temp_edge, 1) if temp_edge is not None and 0 < temp_edge < 130 else None,
                    gpu_hotspot_c=round(temp_hotspot, 1) if temp_hotspot is not None and 0 < temp_hotspot < 140 else None,
                    gpu_power_w=round(max(0.0, power_w), 1) if power_w is not None and power_w < 1200 else None,
                    gpu_fan_percent=round(max(0.0, min(100.0, fan_pct)), 1) if fan_pct is not None else None,
                    gpu_clock_mhz=round(max(0.0, gfx_clk), 0) if gfx_clk is not None else None,
                )
            except Exception:
                return None

    def close(self) -> None:
        """释放 ADL2 上下文。"""

        with self._lock:
            if self._dll is not None and self._ctx.value:
                try:
                    if hasattr(self._dll, "ADL2_Main_Control_Destroy"):
                        self._dll.ADL2_Main_Control_Destroy(self._ctx)
                except Exception:
                    pass
            self._ctx = ctypes.c_void_p()
            self._dll = None
            self._available = False
            self._alloc_buffers.clear()
