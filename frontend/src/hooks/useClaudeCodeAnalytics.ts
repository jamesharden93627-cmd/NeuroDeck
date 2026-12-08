import { useEffect, useState } from "react";

import { fetchClaudeCodeAnalytics, type ClaudeCodeAnalyticsResponse } from "../api/dashboard";
import type { TimeRange } from "../types/dashboard";

interface ClaudeCodeAnalyticsState {
  data: ClaudeCodeAnalyticsResponse | null;
  loading: boolean;
  error: boolean;
}

interface InternalState extends ClaudeCodeAnalyticsState {
  loadedRange: TimeRange | null;
}

/** 功能：仅在 Claude Code 详情页挂载时轮询分析，避免总览页额外请求。 */
export function useClaudeCodeAnalytics(range: TimeRange): ClaudeCodeAnalyticsState {
  const [state, setState] = useState<InternalState>({
    data: null,
    loading: true,
    error: false,
    loadedRange: null,
  });

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;

    const load = () => {
      if (inFlight) return;
      inFlight = true;
      void fetchClaudeCodeAnalytics(range, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) {
            setState({ data, loading: false, error: false, loadedRange: range });
          }
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
          setState({ data: null, loading: false, error: true, loadedRange: range });
        })
        .finally(() => {
          inFlight = false;
        });
    };

    load();
    const timer = window.setInterval(load, 5_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [range]);

  if (state.loadedRange !== range) {
    return { data: null, loading: true, error: false };
  }
  return { data: state.data, loading: state.loading, error: state.error };
}
