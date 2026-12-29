/**
 * 悬停/按键冻结实时表格排序与行集合的纯函数逻辑（参考 Argus 列表交互设计）。
 *
 * 冻结期间：
 * - 已展示行的相对顺序保持不变；
 * - 仍在最新列表中的行会原地更新为最新数值；
 * - 暂时移出最新列表的行保留旧快照直到解冻；
 * - 新出现的行暂不插入，返回 pendingCount 供界面显示“N 条新记录”提示。
 */
export interface FreezeReconcileResult<T> {
  rows: T[];
  pendingCount: number;
}

export function reconcileFrozenRows<T>(
  liveItems: T[],
  frozenOrder: string[] | null,
  frozenSnapshots: Map<string, T>,
  getKey: (item: T) => string,
): FreezeReconcileResult<T> {
  if (!frozenOrder) {
    return { rows: liveItems, pendingCount: 0 };
  }

  const liveByKey = new Map<string, T>();
  for (const item of liveItems) {
    liveByKey.set(getKey(item), item);
  }

  const frozenKeySet = new Set(frozenOrder);
  const rows: T[] = [];
  for (const key of frozenOrder) {
    const updated = liveByKey.get(key);
    if (updated !== undefined) {
      rows.push(updated);
    } else {
      const prev = frozenSnapshots.get(key);
      if (prev !== undefined) {
        rows.push(prev);
      }
    }
  }

  let pendingCount = 0;
  for (const item of liveItems) {
    if (!frozenKeySet.has(getKey(item))) {
      pendingCount += 1;
    }
  }

  return { rows, pendingCount };
}
