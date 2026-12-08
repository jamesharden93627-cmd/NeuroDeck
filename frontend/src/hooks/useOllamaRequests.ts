import { useEffect, useState } from "react";
import { fetchOllamaProxyStatus, fetchOllamaRequests } from "../api/dashboard";
import type { OllamaProxyStatus, OllamaRequestRecord } from "../types/dashboard";

/** 功能：在 Ollama 详情页轮询最近代理请求和监听地址，状态变化时立即刷新。 */
export function useOllamaRequests(refreshKey: string, limit = 25) {
  const [requests, setRequests] = useState<OllamaRequestRecord[]>([]);
  const [proxyStatus, setProxyStatus] = useState<OllamaProxyStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;

    async function load() {
      try {
        const [reqList, status] = await Promise.all([
          fetchOllamaRequests(limit, controller.signal),
          fetchOllamaProxyStatus(controller.signal).catch(() => null),
        ]);
        if (!controller.signal.aborted) {
          setRequests(reqList);
          if (status) setProxyStatus(status);
          setError(false);
          setLoading(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setError(true);
          setLoading(false);
        }
      } finally {
        if (!controller.signal.aborted) {
          timer = window.setTimeout(() => void load(), 5_000);
        }
      }
    }

    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [refreshKey, limit]);

  return { requests, proxyStatus, loading, error };
}
