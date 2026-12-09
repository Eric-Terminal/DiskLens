import type { NodeView } from '../types/api';
import type { PackedBubble, SubBubble } from './circlePack';
import { CATEGORY_META, CLEANUP_RULE_LABELS, formatBytes } from './format';
import type { SpringValue } from './spring';

// CleanMyMac X 标志性的跨层级圆圈变焦状态：
// progress = 0 代表父层视角（目标目录还是父层中的一个子圆圈）；
// progress = 1 代表子层视角（目标目录圆圈已放大成为包裹整个舞台的父容器大透镜外环，内部子圆圈完全展开）。
// 进入子目录时 progress: 0 -> 1；返回上一级时 progress: 1 -> 0，空间路径完全对称可逆且支持中途打断。
export interface PortalZoomTransition {
  direction: 'in' | 'out';
  parentDir: NodeView;
  parentBubbles: PackedBubble[];
  focusBubble: PackedBubble;
  innerPreviewMap: Map<string, SubBubble>;
  childDir: NodeView;
  childBubbles: PackedBubble[];
  p0Cx: number;
  p0Cy: number;
  p0R: number;
  p1Cx: number;
  p1Cy: number;
  p1R: number;
  progress: SpringValue;
}

export interface LensRenderContext {
  theme: 'dark' | 'light';
  selectedPath: string | null;
  checkedPaths: Set<string>;
  hoverMixMap: Map<string, number>;
  w: number;
  h: number;
}

export interface PortalGeometry {
  p: number;
  clampedP: number;
  focusCx: number;
  focusCy: number;
  focusR: number;
  parentScale: number;
}

// 纯光学同伦定锚变焦几何解：
// 半径按指数规律 R(p) = R0 * (R1/R0)^p 恒速率膨胀，圆心围绕空间唯一光学不动点沿直线推进，彻底消除平移与缩放不同步的滑步感。
export function evalPortalGeometry(portal: PortalZoomTransition): PortalGeometry {
  const p = portal.progress.value;
  const clampedP = Math.max(0, Math.min(1, p));
  const r0 = Math.max(2, portal.p0R);
  const r1 = Math.max(10, portal.p1R);

  const m1 = r1 / r0;
  const mp = Math.exp(p * Math.log(m1));
  const focusR = r0 * mp;

  let tPos = p;
  if (Math.abs(m1 - 1) > 0.015) {
    tPos = (mp - 1) / (m1 - 1);
  }

  const focusCx = portal.p0Cx + (portal.p1Cx - portal.p0Cx) * tPos;
  const focusCy = portal.p0Cy + (portal.p1Cy - portal.p0Cy) * tPos;
  const parentScale = focusR / Math.max(0.01, portal.focusBubble.r);

  return { p, clampedP, focusCx, focusCy, focusR, parentScale };
}

// 计算子气泡在正在放大/缩小的父圆圈腔体内的实时插值坐标与材质透明度
export function evalChildBubbleInPortal(
  portal: PortalZoomTransition,
  geom: PortalGeometry,
  child: PackedBubble
) {
  const p = geom.clampedP;
  const preview = portal.innerPreviewMap.get(child.node.path);

  if (preview) {
    const lx = lerp(preview.relX, child.x, p);
    const ly = lerp(preview.relY, child.y, p);
    const lr = lerp(preview.relR, child.r, p);
    const solidReveal = Math.max(0, Math.min(1, p / 0.38));
    return {
      bx: geom.focusCx + lx * geom.focusR,
      by: geom.focusCy + ly * geom.focusR,
      br: lr * geom.focusR,
      alpha: solidReveal,
      labelAlpha: Math.max(0, Math.min(1, (p - 0.22) / 0.48)),
    };
  }

  const bloom = Math.max(0, Math.min(1, (p - 0.16) / 0.68));
  const scaleGrow = lerp(0.58, 1.0, bloom);
  return {
    bx: geom.focusCx + child.x * scaleGrow * geom.focusR,
    by: geom.focusCy + child.y * scaleGrow * geom.focusR,
    br: child.r * scaleGrow * geom.focusR,
    alpha: bloom,
    labelAlpha: Math.max(0, Math.min(1, (p - 0.36) / 0.5)),
  };
}

// 绘制静止态下的主场景（外围父容器大透镜外环 + 气泡星团）
export function renderSteadyLensScene(
  ctx: CanvasRenderingContext2D,
  currentDir: NodeView,
  bubbles: PackedBubble[],
  cx: number,
  cy: number,
  scale: number,
  rc: LensRenderContext
) {
  drawContainerLensRing(ctx, currentDir, cx, cy, scale, 1.0, rc.theme);

  for (const b of bubbles) {
    const hoverMix = rc.hoverMixMap.get(b.node.path) || 0;
    const bx = cx + b.x * scale;
    const by = cy + b.y * scale;
    const br = b.r * scale * (1 + hoverMix * 0.032);

    drawSingleBubble(ctx, b.node, b.innerBubbles, bx, by, br, rc, {
      alpha: 1,
      labelAlpha: 1,
      hoverMix,
    });
  }
}

// 绘制跨层级圆圈光学变焦过渡帧（p: 0 -> 1 放大进入子圆圈；p: 1 -> 0 缩小退回父圆圈）
export function renderPortalTransitionScene(
  ctx: CanvasRenderingContext2D,
  portal: PortalZoomTransition,
  rc: LensRenderContext
) {
  const geom = evalPortalGeometry(portal);
  const p = geom.clampedP;

  // 1. 父层周围向四周扩散退开（或从四周收拢浮现）的兄弟圆圈
  const siblingAlpha = Math.pow(Math.max(0, 1 - p), 1.45);
  if (siblingAlpha > 0.008) {
    const parentOriginCx = geom.focusCx - portal.focusBubble.x * geom.parentScale;
    const parentOriginCy = geom.focusCy - portal.focusBubble.y * geom.parentScale;
    drawContainerLensRing(
      ctx,
      portal.parentDir,
      parentOriginCx,
      parentOriginCy,
      geom.parentScale,
      siblingAlpha,
      rc.theme
    );

    for (const b of portal.parentBubbles) {
      if (b.node.path === portal.focusBubble.node.path) continue;
      const bx = geom.focusCx + (b.x - portal.focusBubble.x) * geom.parentScale;
      const by = geom.focusCy + (b.y - portal.focusBubble.y) * geom.parentScale;
      const br = b.r * geom.parentScale;

      drawSingleBubble(ctx, b.node, b.innerBubbles, bx, by, br, rc, {
        alpha: siblingAlpha,
        labelAlpha: siblingAlpha,
        hoverMix: 0,
      });
    }
  }

  // 2. 主角圆圈 B*：从一个普通目录圆圈连续膨胀变薄，像素级无缝化作包裹整个舞台的大透镜容器外环
  drawMorphingFocusRing(
    ctx,
    portal.focusBubble,
    geom.focusCx,
    geom.focusCy,
    geom.focusR,
    p,
    rc.theme
  );

  // 3. 主角圆圈 B* 肚子里的子气泡群：从半透明预览内胆原地生长为新一代主星团
  for (const child of portal.childBubbles) {
    const sub = evalChildBubbleInPortal(portal, geom, child);
    if (sub.alpha <= 0.008) continue;

    const hoverMix = rc.hoverMixMap.get(child.node.path) || 0;
    drawSingleBubble(
      ctx,
      child.node,
      child.innerBubbles,
      sub.bx,
      sub.by,
      sub.br * (1 + hoverMix * 0.03),
      rc,
      {
        alpha: sub.alpha,
        labelAlpha: sub.labelAlpha,
        innerAlphaScale: p,
        hoverMix,
      }
    );
  }
}

function drawContainerLensRing(
  ctx: CanvasRenderingContext2D,
  dirNode: NodeView,
  cx: number,
  cy: number,
  radius: number,
  alpha: number,
  curTheme: 'dark' | 'light'
) {
  if (alpha <= 0.01 || radius < 8) return;
  const pal = CATEGORY_META[dirNode.category] || CATEGORY_META.other;

  ctx.save();
  ctx.globalAlpha = alpha;

  const bgGrad = ctx.createRadialGradient(
    cx - radius * 0.25,
    cy - radius * 0.25,
    radius * 0.08,
    cx,
    cy,
    radius
  );
  bgGrad.addColorStop(0, hexWithAlpha(pal.gradStart, curTheme === 'dark' ? 0.045 : 0.06));
  bgGrad.addColorStop(0.82, hexWithAlpha(pal.solid, curTheme === 'dark' ? 0.03 : 0.045));
  bgGrad.addColorStop(1, hexWithAlpha(pal.gradEnd, curTheme === 'dark' ? 0.095 : 0.11));

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = bgGrad;
  ctx.fill();

  ctx.lineWidth = 1.4;
  ctx.strokeStyle = hexWithAlpha(pal.gradStart, curTheme === 'dark' ? 0.26 : 0.34);
  ctx.stroke();

  ctx.strokeStyle =
    curTheme === 'dark' ? 'rgba(148, 163, 184, 0.065)' : 'rgba(15, 23, 42, 0.05)';
  ctx.lineWidth = 1;
  for (const factor of [0.38, 0.68]) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius * factor, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

function drawMorphingFocusRing(
  ctx: CanvasRenderingContext2D,
  focusBubble: PackedBubble,
  cx: number,
  cy: number,
  r: number,
  p: number,
  curTheme: 'dark' | 'light'
) {
  const node = focusBubble.node;
  const pal = CATEGORY_META[node.category] || CATEGORY_META.other;
  ctx.save();

  const a0 = lerp(curTheme === 'dark' ? 0.56 : 0.72, curTheme === 'dark' ? 0.045 : 0.06, p);
  const aMid = lerp(curTheme === 'dark' ? 0.34 : 0.52, curTheme === 'dark' ? 0.03 : 0.045, p);
  const a1 = lerp(curTheme === 'dark' ? 0.62 : 0.75, curTheme === 'dark' ? 0.095 : 0.11, p);

  const grad = ctx.createRadialGradient(
    cx - r * lerp(0.32, 0.25, p),
    cy - r * lerp(0.34, 0.25, p),
    r * 0.08,
    cx,
    cy,
    r
  );
  grad.addColorStop(0, hexWithAlpha(pal.gradStart, a0));
  grad.addColorStop(lerp(0.65, 0.82, p), hexWithAlpha(pal.solid, aMid));
  grad.addColorStop(1, hexWithAlpha(pal.gradEnd, a1));

  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  const previewGhostAlpha = Math.max(0, 1 - p / 0.38);
  if (previewGhostAlpha > 0.01 && focusBubble.innerBubbles.length > 0 && r >= 26) {
    ctx.save();
    ctx.globalAlpha = previewGhostAlpha;
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1, r - 1.8), 0, Math.PI * 2);
    ctx.clip();
    for (const sub of focusBubble.innerBubbles) {
      const sx = cx + sub.relX * r;
      const sy = cy + sub.relY * r;
      const sr = sub.relR * r;
      if (sr < 2.0) continue;
      const subPal = CATEGORY_META[sub.node.category] || CATEGORY_META.other;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fillStyle = hexWithAlpha(subPal.gradStart, curTheme === 'dark' ? 0.22 : 0.26);
      ctx.fill();
      ctx.lineWidth = 0.9;
      ctx.strokeStyle =
        curTheme === 'dark' ? 'rgba(255, 255, 255, 0.17)' : 'rgba(255, 255, 255, 0.44)';
      ctx.stroke();
    }
    ctx.restore();
  }

  if (p > 0.25) {
    const ringAlpha = (p - 0.25) / 0.75;
    ctx.save();
    ctx.globalAlpha = ringAlpha;
    ctx.strokeStyle =
      curTheme === 'dark' ? 'rgba(148, 163, 184, 0.065)' : 'rgba(15, 23, 42, 0.05)';
    ctx.lineWidth = 1;
    for (const factor of [0.38, 0.68]) {
      ctx.beginPath();
      ctx.arc(cx, cy, r * factor, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.lineWidth = lerp(1.15, 1.4, p) + Math.sin(p * Math.PI) * 0.8;
  ctx.strokeStyle = hexWithAlpha(
    pal.gradStart,
    lerp(curTheme === 'dark' ? 0.24 : 0.55, curTheme === 'dark' ? 0.26 : 0.34, p) +
      Math.sin(p * Math.PI) * 0.28
  );
  ctx.stroke();

  if (p < 0.4 && r >= 22) {
    const titleFade = Math.max(0, 1 - p / 0.4);
    const liftY = -p * r * 0.32;
    const radiusFade = Math.min(1, (r - 22) / 10);
    drawBubbleLabels(ctx, node, cx, cy + liftY, r, titleFade * titleFade * radiusFade);
  }

  ctx.restore();
}

function drawSingleBubble(
  ctx: CanvasRenderingContext2D,
  node: NodeView,
  innerBubbles: SubBubble[],
  bx: number,
  by: number,
  br: number,
  rc: LensRenderContext,
  opts: {
    alpha: number;
    labelAlpha: number;
    innerAlphaScale?: number;
    hoverMix: number;
  }
) {
  if (
    opts.alpha <= 0.005 ||
    br < 1.1 ||
    bx + br < -30 ||
    bx - br > rc.w + 30 ||
    by + br < -30 ||
    by - br > rc.h + 30
  ) {
    return;
  }

  const curTheme = rc.theme;
  const isSelected = rc.selectedPath === node.path;
  const isChecked = rc.checkedPaths.has(node.path);
  const palette = CATEGORY_META[node.category] || CATEGORY_META.other;

  ctx.save();
  ctx.globalAlpha = opts.alpha;

  if (opts.hoverMix > 0.02 || isSelected) {
    const glowStrength = isSelected ? 1 : opts.hoverMix;
    ctx.save();
    ctx.globalAlpha = opts.alpha * glowStrength;
    ctx.beginPath();
    ctx.arc(bx, by, br + 3, 0, Math.PI * 2);
    ctx.shadowColor = palette.glow;
    ctx.shadowBlur = 14 + 12 * glowStrength;
    ctx.fillStyle = palette.glow;
    ctx.fill();
    ctx.restore();
  }

  const grad = ctx.createRadialGradient(
    bx - br * 0.32,
    by - br * 0.34,
    br * 0.06,
    bx,
    by,
    br
  );

  if (node.isSynthetic) {
    grad.addColorStop(
      0,
      curTheme === 'dark' ? 'rgba(100, 116, 139, 0.44)' : 'rgba(148, 163, 184, 0.48)'
    );
    grad.addColorStop(
      1,
      curTheme === 'dark' ? 'rgba(30, 41, 59, 0.74)' : 'rgba(100, 116, 139, 0.65)'
    );
  } else if (node.isDir) {
    grad.addColorStop(0, hexWithAlpha(palette.gradStart, curTheme === 'dark' ? 0.56 : 0.72));
    grad.addColorStop(0.65, hexWithAlpha(palette.solid, curTheme === 'dark' ? 0.34 : 0.52));
    grad.addColorStop(1, hexWithAlpha(palette.gradEnd, curTheme === 'dark' ? 0.62 : 0.75));
  } else {
    grad.addColorStop(0, hexWithAlpha(palette.gradStart, curTheme === 'dark' ? 0.85 : 0.9));
    grad.addColorStop(1, hexWithAlpha(palette.gradEnd, curTheme === 'dark' ? 0.88 : 0.92));
  }

  ctx.beginPath();
  ctx.arc(bx, by, br, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  const innerScale = opts.innerAlphaScale ?? 1;
  if (node.isDir && innerBubbles.length > 0 && br >= 26 && innerScale > 0.05) {
    ctx.save();
    ctx.globalAlpha = opts.alpha * innerScale;
    ctx.beginPath();
    ctx.arc(bx, by, Math.max(1, br - 1.8), 0, Math.PI * 2);
    ctx.clip();

    for (const sub of innerBubbles) {
      const sx = bx + sub.relX * br;
      const sy = by + sub.relY * br;
      const sr = sub.relR * br;
      if (sr < 2.0) continue;

      const subPal = CATEGORY_META[sub.node.category] || CATEGORY_META.other;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fillStyle = hexWithAlpha(subPal.gradStart, curTheme === 'dark' ? 0.22 : 0.26);
      ctx.fill();
      ctx.lineWidth = 0.9;
      ctx.strokeStyle =
        curTheme === 'dark' ? 'rgba(255, 255, 255, 0.17)' : 'rgba(255, 255, 255, 0.44)';
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.beginPath();
  ctx.arc(bx, by, br, 0, Math.PI * 2);
  ctx.lineWidth = isSelected ? 2.2 : 1.15 + opts.hoverMix * 1.05;
  if (isSelected) {
    ctx.strokeStyle = curTheme === 'dark' ? '#f8fafc' : '#0f172a';
  } else if (opts.hoverMix > 0.15) {
    ctx.strokeStyle = hexWithAlpha(palette.gradStart, 0.4 + opts.hoverMix * 0.6);
  } else {
    ctx.strokeStyle =
      curTheme === 'dark' ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.65)';
  }
  ctx.stroke();

  if (isChecked) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(bx, by, br + 4, 0, Math.PI * 2);
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = '#fb7185';
    ctx.stroke();
    ctx.restore();

    if (br >= 18) {
      const badgeR = Math.min(11, Math.max(7, br * 0.18));
      const badgeX = bx + br * 0.68;
      const badgeY = by - br * 0.68;
      ctx.beginPath();
      ctx.arc(badgeX, badgeY, badgeR, 0, Math.PI * 2);
      ctx.fillStyle = '#f43f5e';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(badgeX - badgeR * 0.42, badgeY);
      ctx.lineTo(badgeX - badgeR * 0.08, badgeY + badgeR * 0.34);
      ctx.lineTo(badgeX + badgeR * 0.46, badgeY - badgeR * 0.34);
      ctx.stroke();
    }
  }

  if (br >= 22 && opts.labelAlpha > 0.02) {
    const radiusFade = Math.min(1, (br - 22) / 10);
    drawBubbleLabels(ctx, node, bx, by, br, opts.alpha * opts.labelAlpha * radiusFade);
  }

  ctx.restore();
}

// 使用固定基准字号 + 浮点矩阵 ctx.scale 进行亚像素连续文字缩放，彻底杜绝动画中整数级字号跳变抖动
function drawBubbleLabels(
  ctx: CanvasRenderingContext2D,
  node: NodeView,
  bx: number,
  by: number,
  br: number,
  effectiveAlpha: number
) {
  if (effectiveAlpha <= 0.01) return;

  const desiredTitlePx = Math.max(10.5, Math.min(17, br * 0.205));
  const baseTitlePx = 16;
  const textScale = desiredTitlePx / baseTitlePx;
  const maxLocalWidth = (br * 1.62) / textScale;

  ctx.save();
  ctx.globalAlpha = effectiveAlpha;
  ctx.translate(bx, by);
  ctx.scale(textScale, textScale);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(2, 6, 23, 0.68)';
  ctx.shadowBlur = 6;

  ctx.font = `600 ${baseTitlePx}px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif`;
  const clippedName = truncateText(ctx, node.name, maxLocalWidth);

  if (br < 38) {
    const subFade = Math.max(0, (br - 32) / 6);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(clippedName, 0, -subFade * 6);
    if (subFade > 0.05) {
      ctx.globalAlpha = effectiveAlpha * subFade;
      ctx.font = `500 13px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif`;
      ctx.fillStyle = 'rgba(241, 245, 249, 0.92)';
      ctx.fillText(formatBytes(node.allocatedSize), 0, 10);
    }
    ctx.restore();
    return;
  }

  const hasBadge = Boolean(node.cleanupKind) && br >= 58;
  const yOffset = hasBadge ? -11 : -7.5;

  ctx.fillStyle = '#ffffff';
  ctx.fillText(clippedName, 0, yOffset);

  ctx.font = `500 13px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(241, 245, 249, 0.92)';
  ctx.fillText(formatBytes(node.allocatedSize), 0, yOffset + 16);

  if (hasBadge && node.cleanupKind) {
    const badgeFade = Math.min(1, (br - 58) / 10);
    ctx.globalAlpha = effectiveAlpha * badgeFade;
    const badgeLabel = CLEANUP_RULE_LABELS[node.cleanupKind];
    ctx.font = `600 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
    const pillW = Math.min(maxLocalWidth, ctx.measureText(badgeLabel).width + 14);
    const pillH = 17.5;
    const pillY = yOffset + 33;

    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.58)';
    roundRectPath(ctx, -pillW / 2, pillY - pillH / 2, pillW, pillH, 8.5);
    ctx.fill();
    ctx.strokeStyle = 'rgba(45, 212, 191, 0.65)';
    ctx.lineWidth = 1 / textScale;
    ctx.stroke();

    ctx.fillStyle = '#5eead4';
    ctx.fillText(truncateText(ctx, badgeLabel, pillW - 8), 0, pillY + 0.5);
  }

  ctx.restore();
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function hexWithAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? text.slice(0, lo) + ellipsis : ellipsis;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
