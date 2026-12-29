import { useEffect, useState } from "react";
import { fetchHistoryEvents } from "../api/dashboard";
import type { HistoryEventsResponse, TimeRange } from "../types/dashboard";

interface HistoryEventsState {
  data: HistoryEventsResponse | null;
  loading: boolean;
  error: boolean;
}

/** 功能：随当前时间范围加载区间高负载事件与未采集空档，每 60 秒自动刷新。 */
export function useHistoryEvents(range: TimeRange, limit = 50): HistoryEventsState {
  const [state, setState] = useState<HistoryEventsState>({
    data: null,
    loading: true,
    error: false,
  });

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;

    const load = (showLoading: boolean) => {
      if (inFlight) return;
      inFlight = true;
      if (showLoading) {
        setState((prev) => ({ ...prev, loading: true, error: false }));
      }
      void fetchHistoryEvents(range, limit, controller.signal)
        .then((data) => {
          if (controller.signal.aborted) return;
          setState({ data, loading: false, error: false });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
          setState((prev) => ({ ...prev, loading: false, error: true }));
        })
        .finally(() => {
          inFlight = false;
        });
    };

    load(true);
    const timer = window.setInterval(() => load(false), 60_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [range, limit]);

  return state;
}
