import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { reconcileFrozenRows } from "../utils/hoverFreeze";

export interface UseHoverFreezeResult<T> {
  rows: T[];
  frozen: boolean;
  pendingCount: number;
  flush: () => void;
  containerProps: {
    onMouseEnter: () => void;
    onMouseLeave: () => void;
  };
}

interface FrozenState<T> {
  order: string[];
  snapshots: Map<string, T>;
}

function captureSnapshot<T>(items: T[], getKey: (item: T) => string): FrozenState<T> {
  const snapshots = new Map<string, T>();
  const order: string[] = [];
  for (const item of items) {
    const key = getKey(item);
    if (!snapshots.has(key)) {
      snapshots.set(key, item);
      order.push(key);
    }
  }
  return { order, snapshots };
}

/**
 * 悬停或按住 Ctrl 时冻结实时表格的行序与成员集合，已有行继续原地刷新数值，
 * 新到达的行暂存并提示 pendingCount，避免用户点击行时条目突然跳走。
 */
export function useHoverFreeze<T>(
  items: T[],
  getKey: (item: T) => string,
  forceFreeze = false,
): UseHoverFreezeResult<T> {
  const [hovered, setHovered] = useState(false);
  const [ctrlHeld, setCtrlHeld] = useState(false);
  const [frozenState, setFrozenState] = useState<FrozenState<T> | null>(null);
  const latestItemsRef = useRef<T[]>(items);

  useEffect(() => {
    latestItemsRef.current = items;
  }, [items]);

  const isFrozen = hovered || ctrlHeld || forceFreeze;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Control") setCtrlHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control") setCtrlHeld(false);
    };
    const onBlur = () => setCtrlHeld(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  useEffect(() => {
    if (isFrozen) {
      setFrozenState((current) => current ?? captureSnapshot(latestItemsRef.current, getKey));
    } else {
      setFrozenState(null);
    }
  }, [isFrozen, getKey]);

  const flush = useCallback(() => {
    if (!isFrozen) return;
    setFrozenState(captureSnapshot(latestItemsRef.current, getKey));
  }, [isFrozen, getKey]);

  const reconciled = useMemo(() => {
    if (!frozenState) {
      return { rows: items, pendingCount: 0 };
    }
    return reconcileFrozenRows(items, frozenState.order, frozenState.snapshots, getKey);
  }, [items, frozenState, getKey]);

  const containerProps = useMemo(
    () => ({
      onMouseEnter: () => setHovered(true),
      onMouseLeave: () => setHovered(false),
    }),
    [],
  );

  return {
    rows: reconciled.rows,
    frozen: isFrozen && frozenState !== null,
    pendingCount: reconciled.pendingCount,
    flush,
    containerProps,
  };
}
