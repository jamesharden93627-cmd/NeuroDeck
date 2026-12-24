import { useEffect, useState } from "react";

import { fetchClaudeCodeAnalytics, fetchOpenCodeAnalytics, type ClaudeCodeAnalyticsResponse } from "../api/dashboard";
import type { TimeRange } from "../types/dashboard";

interface ClaudeCodeAnalyticsState {
  data: ClaudeCodeAnalyticsResponse | null;
  loading: boolean;
  error: boolean;
}

interface InternalState extends ClaudeCodeAnalyticsState {
  loadedKey: string | null;
}

/** 功能：仅在 Claude Code / OpenCode 详情页挂载时轮询分析，避免总览页额外请求。 */
export function useClaudeCodeAnalytics(
  range: TimeRange,
  provider: "claude_code" | "opencode" = "claude_code",
): ClaudeCodeAnalyticsState {
  const queryKey = `${provider}:${range}`;
  const [state, setState] = useState<InternalState>({
    data: null,
    loading: true,
    error: false,
    loadedKey: null,
  });

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    const fetcher = provider === "opencode" ? fetchOpenCodeAnalytics : fetchClaudeCodeAnalytics;

    const load = () => {
      if (inFlight) return;
      inFlight = true;
      void fetcher(range, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) {
            setState({ data, loading: false, error: false, loadedKey: queryKey });
          }
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
          setState({ data: null, loading: false, error: true, loadedKey: queryKey });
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
  }, [range, provider, queryKey]);

  if (state.loadedKey !== queryKey) {
    return { data: null, loading: true, error: false };
  }
  return { data: state.data, loading: state.loading, error: state.error };
}
