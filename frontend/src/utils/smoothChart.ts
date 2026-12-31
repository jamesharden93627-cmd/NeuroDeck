/**
 * 单调三次贝塞尔（Fritsch-Carlson）曲线与速率量程工具（参考 Argus 曲线平滑不越界原则）。
 *
 * 与普通 Catmull-Rom 不同，单调三次插值在局部极值点处斜率为 0，永远不会把 0% 压成负数
 * 或把 100% 冲出画布顶部，同时保持类似 Argus 的丝滑曲线质感。
 */

export interface ChartXY {
  x: number;
  y: number;
}

/** 将有序二维坐标转换为不越界的单调三次贝塞尔 SVG path（M ... C ...）。 */
export function buildMonotoneSmoothPath(points: ChartXY[]): string {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  if (n === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`;
  }

  const dx: number[] = new Array(n - 1);
  const dy: number[] = new Array(n - 1);
  const secant: number[] = new Array(n - 1);

  for (let i = 0; i < n - 1; i += 1) {
    dx[i] = Math.max(1e-4, points[i + 1].x - points[i].x);
    dy[i] = points[i + 1].y - points[i].y;
    secant[i] = dy[i] / dx[i];
  }

  const tangent: number[] = new Array(n);
  tangent[0] = secant[0];
  tangent[n - 1] = secant[n - 2];

  for (let i = 1; i < n - 1; i += 1) {
    if (secant[i - 1] * secant[i] <= 0) {
      tangent[i] = 0;
    } else {
      tangent[i] = (secant[i - 1] + secant[i]) * 0.5;
    }
  }

  // Fritsch-Carlson 单调性约束：防止控制点过冲
  for (let i = 0; i < n - 1; i += 1) {
    if (Math.abs(secant[i]) < 1e-6) {
      tangent[i] = 0;
      tangent[i + 1] = 0;
      continue;
    }
    const alpha = tangent[i] / secant[i];
    const beta = tangent[i + 1] / secant[i];
    const mag = alpha * alpha + beta * beta;
    if (mag > 9) {
      const tau = 3 / Math.sqrt(mag);
      tangent[i] = tau * alpha * secant[i];
      tangent[i + 1] = tau * beta * secant[i];
    }
  }

  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const step = dx[i] / 3;
    const cp1x = points[i].x + step;
    const cp1y = points[i].y + tangent[i] * step;
    const cp2x = points[i + 1].x - step;
    const cp2y = points[i + 1].y - tangent[i + 1] * step;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${points[i + 1].x.toFixed(2)} ${points[i + 1].y.toFixed(2)}`;
  }
  return d;
}

/** 构造平滑曲线对应的底部闭合填充路径。 */
export function buildMonotoneAreaPath(points: ChartXY[], baseY: number): string {
  if (points.length < 2) return "";
  const line = buildMonotoneSmoothPath(points);
  const first = points[0];
  const last = points[points.length - 1];
  return `${line} L ${last.x.toFixed(2)} ${baseY.toFixed(2)} L ${first.x.toFixed(2)} ${baseY.toFixed(2)} Z`;
}

/** 磁盘/网络吞吐的整洁预设量程档位（MB/s），避免纵轴上限每帧剧烈抖动。 */
const RATE_STEPS_MB_S = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];

export function niceRateCeilingMb(peakMbPerSec: number, minMbPerSec = 1): number {
  const target = Math.max(minMbPerSec, peakMbPerSec * 1.15);
  for (const step of RATE_STEPS_MB_S) {
    if (step >= target) return step;
  }
  return Math.ceil(target / 1000) * 1000;
}

/** 格式化 MB/s 为更可读的速率（<1 MB/s 自动降级为 KB/s）。 */
export function formatByteRateMb(mbPerSec: number): string {
  if (!Number.isFinite(mbPerSec) || mbPerSec <= 0) return "0 KB/s";
  if (mbPerSec < 1) {
    return `${(mbPerSec * 1024).toFixed(0)} KB/s`;
  }
  if (mbPerSec >= 100) {
    return `${mbPerSec.toFixed(0)} MB/s`;
  }
  return `${mbPerSec.toFixed(1)} MB/s`;
}

/** 格式化 MB/s 为网络比特速率（Mbps / Kbps，按 1000 进位）。 */
export function formatBitRateFromMb(mbPerSec: number): string {
  if (!Number.isFinite(mbPerSec) || mbPerSec <= 0) return "0 Kbps";
  const mbps = (mbPerSec * 1024 * 1024 * 8) / 1_000_000;
  if (mbps < 1) {
    return `${(mbps * 1000).toFixed(0)} Kbps`;
  }
  if (mbps >= 1000) {
    return `${(mbps / 1000).toFixed(2)} Gbps`;
  }
  return `${mbps.toFixed(1)} Mbps`;
}
