import type { NodeView } from '../types/api';

export interface SubBubble {
  node: NodeView;
  // 相对于父圆中心的归一化偏移与半径（乘以父圆实际像素半径即可绘制）
  relX: number;
  relY: number;
  relR: number;
}

export interface PackedBubble {
  node: NodeView;
  // 归一化世界坐标：整个星团外接圆中心位于 (0, 0)，主星团外接半径为 CLUSTER_RADIUS (0.86)，内嵌于半径 1.0 的当前目录容器大圆环中
  x: number;
  y: number;
  r: number;
  innerBubbles: SubBubble[];
}

export const CLUSTER_RADIUS = 0.86;
export const INNER_PREVIEW_RADIUS = 0.78;

const SIZE_EXPONENT = 0.43;
const PACK_PADDING = 0.028;

interface RawCircle {
  x: number;
  y: number;
  r: number;
}

// packNodesToBubbles 将同一目录下的子节点集合排布为紧凑无重叠的圆形透镜星团，并为每个目录预计算内部透视子气泡坐标。
export function packNodesToBubbles(items: NodeView[]): PackedBubble[] {
  if (!items || items.length === 0) return [];

  const sorted = [...items].sort((a, b) => {
    const diff = b.allocatedSize - a.allocatedSize;
    return diff !== 0 ? diff : b.logicalSize - a.logicalSize;
  });

  const maxSize = Math.max(1, sorted[0].allocatedSize || sorted[0].logicalSize || 1);

  const radii = sorted.map((item) => {
    const raw = Math.max(0, item.allocatedSize || item.logicalSize);
    const ratio = raw / maxSize;
    return Math.max(0.085, Math.min(1.0, Math.pow(ratio, SIZE_EXPONENT)));
  });

  const placed = packCirclesExact(radii.map((r) => r + PACK_PADDING));
  const normalized = normalizeCluster(placed, radii, CLUSTER_RADIUS);

  return sorted.map((node, idx) => {
    const c = normalized[idx];
    let innerBubbles: SubBubble[] = [];
    if (node.isDir && node.children && node.children.length > 0) {
      innerBubbles = buildInnerPreview(node.children);
    }
    return {
      node,
      x: c.x,
      y: c.y,
      r: c.r,
      innerBubbles,
    };
  });
}

// buildInnerPreview 采用与主星团一致的幂次与相切间距参数，确保点击圆圈放大进入下一层时，内部微缩预览圆与目标真实气泡拓扑同构、平滑生长。
function buildInnerPreview(children: NodeView[]): SubBubble[] {
  const top = children.filter((c) => (c.allocatedSize || c.logicalSize) > 0).slice(0, 10);
  if (top.length === 0) return [];

  const maxChild = Math.max(1, top[0].allocatedSize || top[0].logicalSize || 1);
  const radii = top.map((item) => {
    const ratio = Math.max(0, item.allocatedSize || item.logicalSize) / maxChild;
    return Math.max(0.095, Math.min(1.0, Math.pow(ratio, SIZE_EXPONENT)));
  });

  const placed = packCirclesExact(radii.map((r) => r + PACK_PADDING));
  const norm = normalizeCluster(placed, radii, INNER_PREVIEW_RADIUS);

  return top.map((child, i) => ({
    node: child,
    relX: norm[i].x,
    relY: norm[i].y,
    relR: norm[i].r,
  }));
}

// 精确相切圆紧密堆积：每放入一个新圆，枚举所有可行的双圆外切候选位，选取距离当前星团质心最近且零碰撞的位置
function packCirclesExact(paddedRadii: number[]): RawCircle[] {
  const n = paddedRadii.length;
  const circles: RawCircle[] = [];
  if (n === 0) return circles;

  circles.push({ x: 0, y: 0, r: paddedRadii[0] });
  if (n === 1) return circles;

  circles.push({
    x: paddedRadii[0] + paddedRadii[1],
    y: 0,
    r: paddedRadii[1],
  });

  for (let k = 2; k < n; k++) {
    const rk = paddedRadii[k];

    let cx = 0;
    let cy = 0;
    let wSum = 0;
    for (let i = 0; i < circles.length; i++) {
      const w = circles[i].r * circles[i].r;
      cx += circles[i].x * w;
      cy += circles[i].y * w;
      wSum += w;
    }
    if (wSum > 0) {
      cx /= wSum;
      cy /= wSum;
    }

    let bestX = 0;
    let bestY = 0;
    let bestDistSq = Infinity;
    let found = false;

    const m = circles.length;
    for (let i = 0; i < m; i++) {
      const ci = circles[i];
      const di = ci.r + rk;

      for (let j = i + 1; j < m; j++) {
        const cj = circles[j];
        const dj = cj.r + rk;

        const dx = cj.x - ci.x;
        const dy = cj.y - ci.y;
        const dSq = dx * dx + dy * dy;
        const d = Math.sqrt(dSq);

        if (d > di + dj || d < Math.abs(di - dj) || d === 0) {
          continue;
        }

        const a = (di * di - dj * dj + dSq) / (2 * d);
        const hSq = Math.max(0, di * di - a * a);
        const h = Math.sqrt(hSq);

        const midX = ci.x + (a * dx) / d;
        const midY = ci.y + (a * dy) / d;
        const offX = (-h * dy) / d;
        const offY = (h * dx) / d;

        const candidates: [number, number][] = [
          [midX + offX, midY + offY],
          [midX - offX, midY - offY],
        ];

        for (const [px, py] of candidates) {
          const distToCenterSq = (px - cx) * (px - cx) + (py - cy) * (py - cy);
          if (distToCenterSq >= bestDistSq) continue;

          if (!overlapsAny(px, py, rk, circles, i, j)) {
            bestDistSq = distToCenterSq;
            bestX = px;
            bestY = py;
            found = true;
          }
        }
      }
    }

    if (!found) {
      let maxEdge = 0;
      for (const c of circles) {
        const edge = Math.hypot(c.x - cx, c.y - cy) + c.r;
        if (edge > maxEdge) maxEdge = edge;
      }
      const angle = k * 2.399963;
      bestX = cx + (maxEdge + rk) * Math.cos(angle);
      bestY = cy + (maxEdge + rk) * Math.sin(angle);
    }

    circles.push({ x: bestX, y: bestY, r: rk });
  }

  return circles;
}

function overlapsAny(
  px: number,
  py: number,
  rk: number,
  circles: RawCircle[],
  skipA: number,
  skipB: number
): boolean {
  const eps = 1e-5;
  for (let idx = 0; idx < circles.length; idx++) {
    if (idx === skipA || idx === skipB) continue;
    const c = circles[idx];
    const minDist = c.r + rk - eps;
    const dx = px - c.x;
    const dy = py - c.y;
    if (dx * dx + dy * dy < minDist * minDist) {
      return true;
    }
  }
  return false;
}

function normalizeCluster(placed: RawCircle[], visualRadii: number[], targetRadius = 1.0): RawCircle[] {
  if (placed.length === 0) return [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < placed.length; i++) {
    const c = placed[i];
    const vr = visualRadii[i];
    minX = Math.min(minX, c.x - vr);
    maxX = Math.max(maxX, c.x + vr);
    minY = Math.min(minY, c.y - vr);
    maxY = Math.max(maxY, c.y + vr);
  }

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  let boundR = 0.001;
  for (let i = 0; i < placed.length; i++) {
    const dist = Math.hypot(placed[i].x - centerX, placed[i].y - centerY) + visualRadii[i];
    if (dist > boundR) boundR = dist;
  }

  const scale = targetRadius / boundR;
  return placed.map((c, i) => ({
    x: (c.x - centerX) * scale,
    y: (c.y - centerY) * scale,
    r: visualRadii[i] * scale,
  }));
}
