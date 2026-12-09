import type { NodeView } from '../types/api';

export interface TreemapRect {
  node: NodeView;
  x: number;
  y: number;
  w: number;
  h: number;
}

// computeSquarifiedTreemap 使用经典 Bruls-Huizing-van Wijk 算法切分矩形，使色块长宽比尽可能接近正方形。
export function computeSquarifiedTreemap(
  items: NodeView[],
  width: number,
  height: number,
  padding = 4
): TreemapRect[] {
  if (!items.length || width <= 2 * padding || height <= 2 * padding) return [];

  const valid = items
    .map((node) => ({
      node,
      weight: Math.max(0, node.allocatedSize || node.logicalSize),
    }))
    .filter((d) => d.weight > 0)
    .sort((a, b) => b.weight - a.weight);

  if (!valid.length) return [];

  const x0 = padding;
  const y0 = padding;
  const availW = width - padding * 2;
  const availH = height - padding * 2;
  const totalArea = availW * availH;
  const totalWeight = valid.reduce((s, d) => s + d.weight, 0);

  const scaled = valid.map((d) => ({
    node: d.node,
    area: (d.weight / totalWeight) * totalArea,
  }));

  const out: TreemapRect[] = [];
  squarifyRecursive(scaled, [], { x: x0, y: y0, w: availW, h: availH }, out);
  return out;
}

interface AreaNode {
  node: NodeView;
  area: number;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function squarifyRecursive(
  children: AreaNode[],
  row: AreaNode[],
  box: Box,
  out: TreemapRect[]
) {
  if (children.length === 0) {
    if (row.length > 0) layoutRow(row, box, out);
    return;
  }

  const shortSide = Math.min(box.w, box.h);
  if (shortSide <= 0) return;

  const next = children[0];
  const candidateRow = [...row, next];

  if (row.length === 0 || worstAspectRatio(candidateRow, shortSide) <= worstAspectRatio(row, shortSide)) {
    squarifyRecursive(children.slice(1), candidateRow, box, out);
  } else {
    const remainingBox = layoutRow(row, box, out);
    squarifyRecursive(children, [], remainingBox, out);
  }
}

function worstAspectRatio(row: AreaNode[], sideLength: number): number {
  let sum = 0;
  let minA = Infinity;
  let maxA = -Infinity;
  for (const r of row) {
    sum += r.area;
    if (r.area < minA) minA = r.area;
    if (r.area > maxA) maxA = r.area;
  }
  if (sum <= 0 || minA <= 0 || sideLength <= 0) return Infinity;
  const sSq = sum * sum;
  const wSq = sideLength * sideLength;
  return Math.max((wSq * maxA) / sSq, sSq / (wSq * minA));
}

function layoutRow(row: AreaNode[], box: Box, out: TreemapRect[]): Box {
  const rowArea = row.reduce((s, r) => s + r.area, 0);
  const horizontalSplit = box.w >= box.h;

  if (horizontalSplit) {
    const stripW = box.h > 0 ? rowArea / box.h : 0;
    let curY = box.y;
    for (const item of row) {
      const h = stripW > 0 ? item.area / stripW : 0;
      out.push({
        node: item.node,
        x: box.x,
        y: curY,
        w: Math.max(0, stripW),
        h: Math.max(0, h),
      });
      curY += h;
    }
    return {
      x: box.x + stripW,
      y: box.y,
      w: Math.max(0, box.w - stripW),
      h: box.h,
    };
  } else {
    const stripH = box.w > 0 ? rowArea / box.w : 0;
    let curX = box.x;
    for (const item of row) {
      const w = stripH > 0 ? item.area / stripH : 0;
      out.push({
        node: item.node,
        x: curX,
        y: box.y,
        w: Math.max(0, w),
        h: Math.max(0, stripH),
      });
      curX += w;
    }
    return {
      x: box.x,
      y: box.y + stripH,
      w: box.w,
      h: Math.max(0, box.h - stripH),
    };
  }
}
