import { useEffect, useState } from "react";
import { fetchHardwareProcesses, inspectHardwareProcess } from "../api/dashboard";
import type {
  ProcessInspectResponse,
  ProcessListResponse,
  ProcessSortKey,
} from "../types/dashboard";

export interface UseProcessListOptions {
  enabled: boolean;
  sortBy: ProcessSortKey;
  search: string;
  groupByName: boolean;
  aiOnly: boolean;
  limit?: number;
}

export interface UseProcessListResult {
  data: ProcessListResponse | null;
  loading: boolean;
  error: string | null;
}

/**
 * 功能：仅在「进程检查」页激活时每 2 秒轮询一次只读进程列表，避免在其它页面造成无谓开销。
 */
export function useProcessList({
  enabled,
  sortBy,
  search,
  groupByName,
  aiOnly,
  limit = 160,
}: UseProcessListOptions): UseProcessListResult {
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  const [data, setData] = useState<ProcessListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 180);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let inFlight = false;

    const load = () => {
      if (inFlight) return;
      inFlight = true;
      void fetchHardwareProcesses(
        {
          sortBy,
          search: debouncedSearch,
          groupByName,
          aiOnly,
          limit,
        },
        controller.signal,
      )
        .then((res) => {
          if (controller.signal.aborted) return;
          setData(res);
          setError(null);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
          setError(err instanceof Error ? err.message : "Failed to load processes");
        })
        .finally(() => {
          inFlight = false;
        });
    };

    load();
    const timer = window.setInterval(load, 2_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [enabled, sortBy, debouncedSearch, groupByName, aiOnly, limit]);

  return {
    data,
    loading: enabled && data === null && error === null,
    error,
  };
}

export interface ProcessSamplePoint {
  cpu: number;
  memMb: number;
}

interface InspectState {
  pid: number | null;
  data: ProcessInspectResponse | null;
  error: string | null;
  samples: ProcessSamplePoint[];
}

export interface UseProcessInspectResult {
  data: ProcessInspectResponse | null;
  samples: ProcessSamplePoint[];
  loading: boolean;
  error: string | null;
}

/**
 * 功能：纯只读深度检查单个 PID 的概况、打开文件、网络连接与线程，并维护 30 采样迷你曲线。
 */
export function useProcessInspect(pid: number | null, enabled = true): UseProcessInspectResult {
  const [state, setState] = useState<InspectState>({
    pid: null,
    data: null,
    error: null,
    samples: [],
  });

  useEffect(() => {
    if (!enabled || pid === null) return;
    const controller = new AbortController();
    let inFlight = false;

    const load = () => {
      if (inFlight) return;
      inFlight = true;
      void inspectHardwareProcess(pid, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          setState((prev) => {
            const baseSamples = prev.pid === pid ? prev.samples : [];
            const nextSamples = [
              ...baseSamples,
              {
                cpu: res.basic.cpu_percent,
                memMb: res.basic.memory_rss_mb,
              },
            ].slice(-30);
            return {
              pid,
              data: res,
              error: null,
              samples: nextSamples,
            };
          });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
          const msg = err instanceof Error ? err.message : "Inspect failed";
          setState((prev) => ({
            pid,
            data: prev.pid === pid ? prev.data : null,
            error: msg,
            samples: prev.pid === pid ? prev.samples : [],
          }));
        })
        .finally(() => {
          inFlight = false;
        });
    };

    load();
    const timer = window.setInterval(load, 2_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [pid, enabled]);

  const matchesPid = pid !== null && state.pid === pid;
  return {
    data: matchesPid ? state.data : null,
    samples: matchesPid ? state.samples : [],
    loading: enabled && pid !== null && !matchesPid,
    error: matchesPid ? state.error : null,
  };
}
