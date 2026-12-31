"""通过 Windows AMD 驱动自带的 atiadlxx.dll (ADL2) 原生读取 Radeon GPU 传感器。

加固点（借鉴 Argus `hardware/vendor_gpu/adl.rs` 实战经验，仅参考思路未复制代码）：
- 使用 ``ADL2_Adapter_AdapterInfo_Get`` 枚举适配器并保留 ``iExist`` 或 ``iPresent``
  为真的项，确保息屏或 RDP 远程桌面期间仍能读取 PMLog；同一物理卡多索引时优先已接显示者。
- 通过 ``ADL2_Adapter_ASICFamilyType_Get`` 区分独显（discrete）与核显（integrated/fusion），
  优先选择独显；查询失败时不永久缓存结果，后续重试。
- 屏蔽已知空闲功耗读数异常的 AMD 核显（Granite Ridge ``DEV_13C0`` / Raphael ``DEV_164E``
  Radeon 610M），避免把未验证的数十瓦空闲读数当作真实显卡功耗。
- 过滤 ``0xFFFF`` 等未接线哨兵值，并区分风扇转动 / 停转状态。
"""

from __future__ import annotations

import ctypes
import re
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
_ADL_MAX_PATH = 256

# AMD ADL SDK ASIC Family 标志位（adl_defines.h）
ADL_ASIC_DISCRETE = 1 << 0
ADL_ASIC_INTEGRATED = 1 << 1
ADL_ASIC_FUSION = 1 << 5

# 已知 ADL 图形核心/板卡瓦数在空闲时仍报告异常高值的核显 PCI Device ID（Radeon 610M 等）
_UNVERIFIED_POWER_PCI_DEVICES = frozenset({"13C0", "164E"})

_PCI_DEV_RE = re.compile(r"DEV_([0-9A-Fa-f]{4})")
_SENTINEL_UNWIRED = 0xFFFF


@dataclass(frozen=True, slots=True)
class AmdAdapterCandidate:
    """适配器筛选用的纯数据结构，方便在非 Windows 环境做单元测试。"""

    adapter_index: int
    bus: int
    device: int
    function: int
    present: bool
    exist: bool
    name: str = ""
    pnp_string: str = ""
    udid: str = ""
    gpu_kind: str | None = None  # "discrete" | "integrated" | None
    has_pmlog: bool = False


@dataclass(frozen=True, slots=True)
class AmdSensorReading:
    """单次 AMD GPU 原生传感器快照。"""

    gpu_usage: float | None = None
    gpu_temperature_c: float | None = None
    gpu_hotspot_c: float | None = None
    gpu_power_w: float | None = None
    gpu_fan_percent: float | None = None
    gpu_fan_state: str | None = None
    gpu_clock_mhz: float | None = None
    gpu_kind: str | None = None
    adapter_name: str | None = None
    pnp_string: str | None = None


def extract_pci_device_id(text: str) -> str | None:
    """从 PNP 字符串或 UDID 中提取 4 位十六进制 PCI Device ID（大写）。"""

    if not text:
        return None
    # 截断潜在 NUL 之后残留的缓冲区垃圾，避免误匹配旧内存内容。
    cleaned = text.split("\x00", 1)[0]
    match = _PCI_DEV_RE.search(cleaned)
    return match.group(1).upper() if match else None


def classify_amd_asic_family(asic_type: int | None, valids: int | None = None) -> str | None:
    """依据 ADL2_Adapter_ASICFamilyType_Get 位掩码区分独显与核显。"""

    if asic_type is None:
        return None
    effective = asic_type if valids is None else (asic_type & valids)
    if effective & (ADL_ASIC_INTEGRATED | ADL_ASIC_FUSION):
        return "integrated"
    if effective & ADL_ASIC_DISCRETE:
        return "discrete"
    return None


def should_suppress_amd_power(gpu_kind: str | None, pci_device_id: str | None) -> bool:
    """判断当前 AMD 适配器是否应屏蔽板卡功耗读数。

    - 命中已知异常核显（如 13C0 / 164E Radeon 610M）时始终屏蔽；
    - 确认为核显（integrated）时屏蔽板卡功耗，避免把整颗 APU 封装或未校准值当作显卡功耗。
    """

    if pci_device_id and pci_device_id.upper() in _UNVERIFIED_POWER_PCI_DEVICES:
        return True
    if gpu_kind == "integrated":
        return True
    return False


def select_best_amd_adapter(candidates: list[AmdAdapterCandidate]) -> AmdAdapterCandidate | None:
    """按物理设备去重并挑选最适合采集的 AMD 适配器。

    规则：
    1. 仅保留 ``exist`` 或 ``present`` 为真且支持 PMLog 的适配器（息屏/RDP 时仅 exist 为真）；
    2. 同一 PCI 位置（bus, device, function）的多个逻辑索引去重时，优先 ``present=True``；
    3. 多块物理 AMD 显卡共存时，优先独显 > 未知类型 > 核显，其次优先已接显示器者。
    """

    usable = [c for c in candidates if (c.exist or c.present) and c.has_pmlog]
    if not usable:
        return None

    # 同物理卡去重：保留 present 优先，其次索引更小者。
    by_bdf: dict[tuple[int, int, int], AmdAdapterCandidate] = {}
    for cand in usable:
        key = (cand.bus, cand.device, cand.function)
        prev = by_bdf.get(key)
        if prev is None or (cand.present and not prev.present):
            by_bdf[key] = cand

    kind_rank = {"discrete": 0, None: 1, "integrated": 2}
    deduped = list(by_bdf.values())
    deduped.sort(
        key=lambda c: (
            kind_rank.get(c.gpu_kind, 1),
            0 if c.present else 1,
            c.adapter_index,
        )
    )
    return deduped[0]


class _SingleSensorData(ctypes.Structure):
    _fields_ = [("supported", ctypes.c_int), ("value", ctypes.c_int)]


class _PMLogDataOutput(ctypes.Structure):
    _fields_ = [("size", ctypes.c_int), ("sensors", _SingleSensorData * _ADL_PMLOG_MAX_SENSORS)]


class _AdapterInfo(ctypes.Structure):
    _fields_ = [
        ("iSize", ctypes.c_int),
        ("iAdapterIndex", ctypes.c_int),
        ("strUDID", ctypes.c_char * _ADL_MAX_PATH),
        ("iBusNumber", ctypes.c_int),
        ("iDeviceNumber", ctypes.c_int),
        ("iFunctionNumber", ctypes.c_int),
        ("iVendorID", ctypes.c_int),
        ("strAdapterName", ctypes.c_char * _ADL_MAX_PATH),
        ("strDisplayName", ctypes.c_char * _ADL_MAX_PATH),
        ("iPresent", ctypes.c_int),
        ("iExist", ctypes.c_int),
        ("strDriverPath", ctypes.c_char * _ADL_MAX_PATH),
        ("strDriverPathExt", ctypes.c_char * _ADL_MAX_PATH),
        ("strPNPString", ctypes.c_char * _ADL_MAX_PATH),
        ("iOSDisplayIndex", ctypes.c_int),
    ]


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
        self._adapter_name: str | None = None
        self._pci_device_id: str | None = None
        self._pnp_string: str | None = None
        self._gpu_kind: str | None = None
        self._fan_seen_spinning = False
        self._alloc_buffers: list[ctypes.Array[ctypes.c_char]] = []
        self._alloc_cb = _ALLOC_CALLBACK(self._malloc)

    def _malloc(self, size: int) -> int:
        buf = ctypes.create_string_buffer(max(1, size))
        # 保留引用防止 GC 回收；ADL2 初始化仅分配少量元数据缓冲
        if len(self._alloc_buffers) > 64:
            self._alloc_buffers = self._alloc_buffers[-32:]
        self._alloc_buffers.append(buf)
        return ctypes.addressof(buf)

    def _query_asic_kind(self, dll: ctypes.WinDLL, ctx: ctypes.c_void_p, adapter_index: int) -> str | None:
        """查询单个适配器的独显/核显分类；失败返回 None 且不固化失败结论。"""

        func = getattr(dll, "ADL2_Adapter_ASICFamilyType_Get", None)
        if func is None:
            return None
        try:
            asic_type = ctypes.c_int(0)
            valids = ctypes.c_int(0)
            rc = func(ctx, adapter_index, ctypes.byref(asic_type), ctypes.byref(valids))
            if rc != 0:
                return None
            return classify_amd_asic_family(asic_type.value, valids.value)
        except Exception:
            return None

    def _has_pmlog(self, dll: ctypes.WinDLL, ctx: ctypes.c_void_p, adapter_index: int) -> bool:
        pm = _PMLogDataOutput()
        pm.size = ctypes.sizeof(pm)
        if dll.ADL2_New_QueryPMLogData_Get(ctx, adapter_index, ctypes.byref(pm)) != 0:
            return False
        has_temp = bool(pm.sensors[_ADL_PMLOG_TEMPERATURE_EDGE].supported)
        has_power = bool(pm.sensors[_ADL_PMLOG_BOARD_POWER].supported)
        has_act = bool(pm.sensors[_ADL_PMLOG_INFO_ACTIVITY_GFX].supported)
        return has_temp or has_power or has_act

    def _select_adapter(self, dll: ctypes.WinDLL, ctx: ctypes.c_void_p, count: int) -> AmdAdapterCandidate | None:
        capped = min(count, 32)
        info_func = getattr(dll, "ADL2_Adapter_AdapterInfo_Get", None)
        if info_func is not None:
            arr_type = _AdapterInfo * capped
            infos = arr_type()
            try:
                rc = info_func(ctx, ctypes.byref(infos), ctypes.sizeof(infos))
            except Exception:
                rc = -1
            if rc == 0:
                candidates: list[AmdAdapterCandidate] = []
                for idx in range(capped):
                    info = infos[idx]
                    present = bool(info.iPresent)
                    exist = bool(info.iExist)
                    if not (present or exist):
                        continue
                    adapter_idx = int(info.iAdapterIndex)
                    if not self._has_pmlog(dll, ctx, adapter_idx):
                        continue
                    pnp = info.strPNPString.decode(errors="replace").strip()
                    udid = info.strUDID.decode(errors="replace").strip()
                    name = info.strAdapterName.decode(errors="replace").strip()
                    kind = self._query_asic_kind(dll, ctx, adapter_idx)
                    candidates.append(
                        AmdAdapterCandidate(
                            adapter_index=adapter_idx,
                            bus=int(info.iBusNumber),
                            device=int(info.iDeviceNumber),
                            function=int(info.iFunctionNumber),
                            present=present,
                            exist=exist,
                            name=name,
                            pnp_string=pnp,
                            udid=udid,
                            gpu_kind=kind,
                            has_pmlog=True,
                        )
                    )
                selected = select_best_amd_adapter(candidates)
                if selected is not None:
                    return selected

        # 回退路径：若驱动未导出 AdapterInfo，则沿用索引顺序查找首个支持 PMLog 的适配器。
        for idx in range(min(count, 16)):
            if self._has_pmlog(dll, ctx, idx):
                return AmdAdapterCandidate(
                    adapter_index=idx,
                    bus=0,
                    device=idx,
                    function=0,
                    present=True,
                    exist=True,
                    gpu_kind=self._query_asic_kind(dll, ctx, idx),
                    has_pmlog=True,
                )
        return None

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

            selected = self._select_adapter(dll, ctx, int(count.value))
            if selected is None:
                if hasattr(dll, "ADL2_Main_Control_Destroy"):
                    dll.ADL2_Main_Control_Destroy(ctx)
                return False

            self._dll = dll
            self._ctx = ctx
            self._adapter_index = selected.adapter_index
            self._adapter_name = selected.name or None
            self._pci_device_id = extract_pci_device_id(selected.pnp_string) or extract_pci_device_id(selected.udid)
            self._pnp_string = selected.pnp_string or None
            self._gpu_kind = selected.gpu_kind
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
                # 首次 ASIC 分类失败时不固化失败结论，后续继续按需重试。
                if self._gpu_kind is None:
                    self._gpu_kind = self._query_asic_kind(self._dll, self._ctx, self._adapter_index)

                pm = _PMLogDataOutput()
                pm.size = ctypes.sizeof(pm)
                rc = self._dll.ADL2_New_QueryPMLogData_Get(self._ctx, self._adapter_index, ctypes.byref(pm))
                if rc != 0:
                    return None

                def sensor_val(index: int) -> float | None:
                    item = pm.sensors[index]
                    if not item.supported or item.value == _SENTINEL_UNWIRED:
                        return None
                    return float(item.value)

                temp_edge = sensor_val(_ADL_PMLOG_TEMPERATURE_EDGE)
                temp_hotspot = sensor_val(_ADL_PMLOG_TEMPERATURE_HOTSPOT)
                power_w = sensor_val(_ADL_PMLOG_BOARD_POWER)
                fan_pct = sensor_val(_ADL_PMLOG_FAN_PERCENTAGE)
                gfx_act = sensor_val(_ADL_PMLOG_INFO_ACTIVITY_GFX)
                gfx_clk = sensor_val(_ADL_PMLOG_CLK_GFXCLK)

                if should_suppress_amd_power(self._gpu_kind, self._pci_device_id):
                    power_w = None

                clean_fan = round(max(0.0, min(100.0, fan_pct)), 1) if fan_pct is not None else None
                fan_state: str | None = None
                if clean_fan is not None:
                    if clean_fan > 0:
                        self._fan_seen_spinning = True
                        fan_state = "spinning"
                    elif self._fan_seen_spinning or self._gpu_kind == "discrete":
                        fan_state = "stopped"
                elif self._gpu_kind == "integrated":
                    fan_state = "no_fan"

                return AmdSensorReading(
                    gpu_usage=round(max(0.0, min(100.0, gfx_act)), 1) if gfx_act is not None else None,
                    gpu_temperature_c=round(temp_edge, 1) if temp_edge is not None and 0 < temp_edge < 130 else None,
                    gpu_hotspot_c=round(temp_hotspot, 1) if temp_hotspot is not None and 0 < temp_hotspot < 140 else None,
                    gpu_power_w=round(max(0.0, power_w), 1) if power_w is not None and power_w < 1200 else None,
                    gpu_fan_percent=clean_fan,
                    gpu_fan_state=fan_state,
                    gpu_clock_mhz=round(max(0.0, gfx_clk), 0) if gfx_clk is not None else None,
                    gpu_kind=self._gpu_kind,
                    adapter_name=self._adapter_name,
                    pnp_string=self._pnp_string,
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
