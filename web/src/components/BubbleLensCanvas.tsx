import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, ZoomIn, ZoomOut } from 'lucide-react';
import type { NodeView } from '../types/api';
import { packNodesToBubbles, type PackedBubble } from '../utils/circlePack';
import { CATEGORY_META, CLEANUP_RULE_LABELS, formatBytes } from '../utils/format';
import {
  DEFAULT_SPRING,
  MOMENTUM_SPRING,
  projectMomentum,
  rubberband,
  stepSpring,
  type SpringConfig,
  type SpringValue,
} from '../utils/spring';

interface BubbleLensCanvasProps {
  currentDir: NodeView;
  items: NodeView[];
  theme: 'dark' | 'light';
  hoveredPath: string | null;
  selectedPath: string | null;
  checkedPaths: Set<string>;
  canGoUp: boolean;
  onHoverNode: (node: NodeView | null) => void;
  onSelectNode: (node: NodeView) => void;
  onDrillDown: (dirNode: NodeView) => void;
  onGoUp: () => void;
  onToggleCheck: (node: NodeView) => void;
}

interface PointerSample {
  x: number;
  y: number;
  t: number;
}

export const BubbleLensCanvas: React.FC<BubbleLensCanvasProps> = ({
  currentDir,
  items,
  theme,
  hoveredPath,
  selectedPath,
  checkedPaths,
  canGoUp,
  onHoverNode,
  onSelectNode,
  onDrillDown,
  onGoUp,
  onToggleCheck,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [zoomHud, setZoomHud] = useState(100);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);

  const bubbles = useMemo(() => packNodesToBubbles(items), [items]);
  const bubblesRef = useRef<PackedBubble[]>(bubbles);
  bubblesRef.current = bubbles;

  // 维护独立 X / Y / Scale / Entrance 弹簧状态，确保中途打断时速度连续无跳帧
  const camRef = useRef<{
    panX: SpringValue;
    panY: SpringValue;
    zoom: SpringValue;
    entrance: SpringValue;
    springCfg: SpringConfig;
    isDragging: boolean;
    pointerId: number | null;
    dragStartX: number;
    dragStartY: number;
    panOriginX: number;
    panOriginY: number;
    hasMoved: boolean;
    history: PointerSample[];
    lastDrillOrigin: { nx: number; ny: number } | null;
  }>({
    panX: { value: 0, target: 0, velocity: 0 },
    panY: { value: 0, target: 0, velocity: 0 },
    zoom: { value: 1, target: 1, velocity: 0 },
    entrance: { value: 0.86, target: 1, velocity: 0 },
    springCfg: DEFAULT_SPRING,
    isDragging: false,
    pointerId: null,
    dragStartX: 0,
    dragStartY: 0,
    panOriginX: 0,
    panOriginY: 0,
    hasMoved: false,
    history: [],
    lastDrillOrigin: null,
  });

  // 最新交互属性引用，避免高频 rAF 循环频繁重建
  const stateRef = useRef({
    theme,
    hoveredPath,
    selectedPath,
    checkedPaths,
  });
  stateRef.current = { theme, hoveredPath, selectedPath, checkedPaths };

  const rafIdRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number>(0);
  const sizeRef = useRef<{ w: number; h: number }>({ w: 800, h: 600 });

  const scheduleFrame = () => {
    if (rafIdRef.current !== null) return;
    lastFrameTsRef.current = performance.now();
    rafIdRef.current = requestAnimationFrame(tickFrame);
  };

  // 当切换目录层级时，从点击气泡的方向平滑展开新星团（支持 prefers-reduced-motion 降级）
  useEffect(() => {
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const cam = camRef.current;
    cam.springCfg = DEFAULT_SPRING;
    cam.zoom.target = 1;
    cam.panX.target = 0;
    cam.panY.target = 0;

    if (prefersReduced) {
      cam.panX.value = 0;
      cam.panY.value = 0;
      cam.zoom.value = 1;
      cam.entrance.value = 1;
      cam.entrance.target = 1;
    } else {
      if (cam.lastDrillOrigin) {
        cam.panX.value = -cam.lastDrillOrigin.nx * 70;
        cam.panY.value = -cam.lastDrillOrigin.ny * 70;
        cam.lastDrillOrigin = null;
      }
      cam.entrance.value = 0.84;
      cam.entrance.velocity = 1.2;
      cam.entrance.target = 1;
    }
    setZoomHud(100);
    scheduleFrame();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentDir.path]);

  // 外部状态（主题、悬停联动、勾选集合、气泡数据）变更时触发重绘
  useEffect(() => {
    scheduleFrame();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bubbles, theme, hoveredPath, selectedPath, checkedPaths]);

  // 监听容器尺寸与 Retina DPR 变化
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const canvas = canvasRef.current;
      if (!canvas || rect.width <= 0 || rect.height <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      sizeRef.current = { w: rect.width, h: rect.height };
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      scheduleFrame();
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 原生非被动滚轮监听：实现以鼠标指针为不动锚点的丝滑无级缩放
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const { w, h } = sizeRef.current;
      const cx = w / 2;
      const cy = h / 2;

      const cam = camRef.current;
      cam.springCfg = DEFAULT_SPRING;

      const delta = -e.deltaY * (e.ctrlKey ? 0.01 : 0.0018);
      const prevZoom = cam.zoom.target;
      const nextZoom = Math.max(0.45, Math.min(4.8, prevZoom * Math.exp(delta)));
      const ratio = nextZoom / prevZoom;

      // 保持指针所指的世界坐标点在缩放前后屏幕位置不变
      cam.panX.target = mx - cx - (mx - cx - cam.panX.target) * ratio;
      cam.panY.target = my - cy - (my - cy - cam.panY.target) * ratio;
      cam.zoom.target = nextZoom;

      setZoomHud(Math.round(nextZoom * 100));
      scheduleFrame();
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tickFrame = (now: number) => {
    rafIdRef.current = null;
    const dt = Math.max(0.001, (now - lastFrameTsRef.current) / 1000);
    lastFrameTsRef.current = now;

    const cam = camRef.current;
    let moving = false;

    if (!cam.isDragging) {
      const mX = stepSpring(cam.panX, dt, cam.springCfg);
      const mY = stepSpring(cam.panY, dt, cam.springCfg);
      moving = mX || mY || moving;
    }
    const mZ = stepSpring(cam.zoom, dt, DEFAULT_SPRING);
    const mE = stepSpring(cam.entrance, dt, DEFAULT_SPRING);
    moving = mZ || mE || moving;

    drawScene();

    if (moving) {
      rafIdRef.current = requestAnimationFrame(tickFrame);
    }
  };

  const getBaseRadius = () => {
    const { w, h } = sizeRef.current;
    return Math.max(80, Math.min(w, h) * 0.43);
  };

  const hitTestBubble = (localX: number, localY: number): PackedBubble | null => {
    const { w, h } = sizeRef.current;
    const cam = camRef.current;
    const scale = getBaseRadius() * cam.zoom.value * cam.entrance.value;
    const cx = w / 2 + cam.panX.value;
    const cy = h / 2 + cam.panY.value;

    const list = bubblesRef.current;
    for (let i = list.length - 1; i >= 0; i--) {
      const b = list[i];
      const bx = cx + b.x * scale;
      const by = cy + b.y * scale;
      const br = b.r * scale;
      const dx = localX - bx;
      const dy = localY - by;
      if (dx * dx + dy * dy <= br * br) {
        return b;
      }
    }
    return null;
  };

  const drawScene = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const { w, h } = sizeRef.current;
    const {
      theme: curTheme,
      hoveredPath: curHover,
      selectedPath: curSelect,
      checkedPaths: curChecked,
    } = stateRef.current;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const cam = camRef.current;
    const baseR = getBaseRadius();
    const scale = baseR * cam.zoom.value * cam.entrance.value;
    const cx = w / 2 + cam.panX.value;
    const cy = h / 2 + cam.panY.value;

    // 绘制光学透镜极坐标参考刻度环，赋予空间纵深感
    const ringStroke = curTheme === 'dark' ? 'rgba(148, 163, 184, 0.08)' : 'rgba(15, 23, 42, 0.06)';
    ctx.strokeStyle = ringStroke;
    ctx.lineWidth = 1;
    for (const factor of [0.38, 0.72, 1.05]) {
      ctx.beginPath();
      ctx.arc(cx, cy, scale * factor, 0, Math.PI * 2);
      ctx.stroke();
    }

    const list = bubblesRef.current;
    for (const b of list) {
      const isHovered = curHover === b.node.path;
      const isSelected = curSelect === b.node.path;
      const isChecked = curChecked.has(b.node.path);

      const bx = cx + b.x * scale;
      const by = cy + b.y * scale;
      const br = b.r * scale * (isHovered ? 1.028 : 1.0);

      // 视口外剔除，保障极端放大时依然满帧运行
      if (bx + br < -20 || bx - br > w + 20 || by + br < -20 || by - br > h + 20 || br < 1.2) {
        continue;
      }

      const palette = CATEGORY_META[b.node.category] || CATEGORY_META.other;

      // 悬停或选中时的柔和环境光晕
      if (isHovered || isSelected) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(bx, by, br + 4, 0, Math.PI * 2);
        ctx.shadowColor = palette.glow;
        ctx.shadowBlur = isHovered ? 24 : 16;
        ctx.fillStyle = palette.glow;
        ctx.fill();
        ctx.restore();
      }

      // 主球体立体光学渐变
      const grad = ctx.createRadialGradient(
        bx - br * 0.32,
        by - br * 0.34,
        br * 0.06,
        bx,
        by,
        br
      );

      if (b.node.isSynthetic) {
        grad.addColorStop(0, curTheme === 'dark' ? 'rgba(100, 116, 139, 0.42)' : 'rgba(148, 163, 184, 0.45)');
        grad.addColorStop(1, curTheme === 'dark' ? 'rgba(30, 41, 59, 0.72)' : 'rgba(100, 116, 139, 0.62)');
      } else if (b.node.isDir) {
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

      // 双层透视透镜：在目录气泡内部描绘子文件夹/大文件的缩微星团轮廓
      if (b.node.isDir && b.innerBubbles.length > 0 && br >= 30) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(bx, by, Math.max(1, br - 2), 0, Math.PI * 2);
        ctx.clip();

        for (const sub of b.innerBubbles) {
          const sx = bx + sub.relX * br;
          const sy = by + sub.relY * br;
          const sr = sub.relR * br;
          if (sr < 2.2) continue;

          const subPal = CATEGORY_META[sub.node.category] || CATEGORY_META.other;
          ctx.beginPath();
          ctx.arc(sx, sy, sr, 0, Math.PI * 2);
          ctx.fillStyle = hexWithAlpha(subPal.gradStart, curTheme === 'dark' ? 0.2 : 0.24);
          ctx.fill();
          ctx.lineWidth = 0.9;
          ctx.strokeStyle =
            curTheme === 'dark' ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.42)';
          ctx.stroke();
        }
        ctx.restore();
      }

      // 气泡玻璃高光外缘描边
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.lineWidth = isHovered || isSelected ? 2.2 : 1.15;
      if (isSelected) {
        ctx.strokeStyle = curTheme === 'dark' ? '#f8fafc' : '#0f172a';
      } else if (isHovered) {
        ctx.strokeStyle = palette.gradStart;
      } else {
        ctx.strokeStyle =
          curTheme === 'dark' ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.65)';
      }
      ctx.stroke();

      // 待清理清单选中态：外圈珊瑚橙虚线警示环与角标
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

      // 气泡内文本排版：根据屏幕像素半径分级展示标题、物理体积与可清理徽章
      if (br >= 24) {
        drawBubbleLabels(ctx, b.node, bx, by, br);
      }
    }

    ctx.restore();
  };

  const drawBubbleLabels = (
    ctx: CanvasRenderingContext2D,
    node: NodeView,
    bx: number,
    by: number,
    br: number
  ) => {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const maxTextWidth = br * 1.62;
    const titleSize = Math.round(Math.max(11, Math.min(17, br * 0.21)));
    const subSize = Math.round(Math.max(10, Math.min(13.5, titleSize * 0.82)));

    // 半透明胶囊底衬确保在双层嵌套子气泡纹理之上文字依然清晰锐利
    ctx.shadowColor = 'rgba(2, 6, 23, 0.65)';
    ctx.shadowBlur = 6;

    ctx.font = `600 ${titleSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif`;
    const clippedName = truncateText(ctx, node.name, maxTextWidth);

    if (br < 38) {
      ctx.fillStyle = '#ffffff';
      ctx.fillText(clippedName, bx, by);
      ctx.restore();
      return;
    }

    const hasBadge = Boolean(node.cleanupKind) && br >= 58;
    const yOffset = hasBadge ? -subSize * 0.85 : -subSize * 0.55;

    ctx.fillStyle = '#ffffff';
    ctx.fillText(clippedName, bx, by + yOffset);

    ctx.font = `500 ${subSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif`;
    ctx.fillStyle = 'rgba(241, 245, 249, 0.92)';
    const sizeText = formatBytes(node.allocatedSize);
    ctx.fillText(sizeText, bx, by + yOffset + titleSize * 0.98);

    if (hasBadge && node.cleanupKind) {
      const badgeLabel = CLEANUP_RULE_LABELS[node.cleanupKind];
      ctx.font = `600 10px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
      const pillW = Math.min(maxTextWidth, ctx.measureText(badgeLabel).width + 14);
      const pillH = 17;
      const pillY = by + yOffset + titleSize * 0.98 + subSize * 1.08;

      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.56)';
      roundRectPath(ctx, bx - pillW / 2, pillY - pillH / 2, pillW, pillH, 8.5);
      ctx.fill();
      ctx.strokeStyle = 'rgba(45, 212, 191, 0.65)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#5eead4';
      ctx.fillText(truncateText(ctx, badgeLabel, pillW - 8), bx, pillY + 0.5);
    }

    ctx.restore();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);

    const cam = camRef.current;
    cam.isDragging = true;
    cam.pointerId = e.pointerId;
    cam.dragStartX = e.clientX;
    cam.dragStartY = e.clientY;
    // 从当前屏幕上真实呈现位置抓起，支持在弹簧动画飞行途中随时一把接住！
    cam.panOriginX = cam.panX.value;
    cam.panOriginY = cam.panY.value;
    cam.panX.velocity = 0;
    cam.panY.velocity = 0;
    cam.hasMoved = false;
    cam.history = [{ x: e.clientX, y: e.clientY, t: performance.now() }];
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;

    const cam = camRef.current;
    if (cam.isDragging && cam.pointerId === e.pointerId) {
      const rawDx = e.clientX - cam.dragStartX;
      const rawDy = e.clientY - cam.dragStartY;
      if (!cam.hasMoved && Math.hypot(rawDx, rawDy) >= 7) {
        cam.hasMoved = true;
      }

      if (cam.hasMoved) {
        const { w, h } = sizeRef.current;
        const limitX = Math.max(w * 0.42, getBaseRadius() * cam.zoom.value * 0.85);
        const limitY = Math.max(h * 0.42, getBaseRadius() * cam.zoom.value * 0.85);

        const desiredX = cam.panOriginX + rawDx;
        const desiredY = cam.panOriginY + rawDy;

        cam.panX.value = applySoftBoundary(desiredX, limitX, w);
        cam.panY.value = applySoftBoundary(desiredY, limitY, h);
        cam.panX.target = cam.panX.value;
        cam.panY.target = cam.panY.value;

        const now = performance.now();
        cam.history.push({ x: e.clientX, y: e.clientY, t: now });
        while (cam.history.length > 6 && now - cam.history[0].t > 100) {
          cam.history.shift();
        }
        setTooltipPos(null);
        scheduleFrame();
        return;
      }
    }

    const hit = hitTestBubble(lx, ly);
    if (hit) {
      onHoverNode(hit.node);
      setTooltipPos({ x: lx, y: ly });
    } else {
      onHoverNode(null);
      setTooltipPos(null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const cam = camRef.current;
    if (!cam.isDragging || cam.pointerId !== e.pointerId) return;

    if (canvas && canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
    cam.isDragging = false;
    cam.pointerId = null;

    if (cam.hasMoved) {
      // 计算松手瞬间的真实手势速度并执行 Apple 动量落点预测与边界回弹
      let vx = 0;
      let vy = 0;
      if (cam.history.length >= 2) {
        const first = cam.history[0];
        const last = cam.history[cam.history.length - 1];
        const dtSec = (last.t - first.t) / 1000;
        if (dtSec > 0.008) {
          vx = (last.x - first.x) / dtSec;
          vy = (last.y - first.y) / dtSec;
        }
      }

      const { w, h } = sizeRef.current;
      const limitX = Math.max(w * 0.36, getBaseRadius() * cam.zoom.value * 0.78);
      const limitY = Math.max(h * 0.36, getBaseRadius() * cam.zoom.value * 0.78);

      cam.panX.velocity = vx;
      cam.panY.velocity = vy;
      const projX = cam.panX.value + projectMomentum(vx, 0.992);
      const projY = cam.panY.value + projectMomentum(vy, 0.992);
      cam.panX.target = Math.max(-limitX, Math.min(limitX, projX));
      cam.panY.target = Math.max(-limitY, Math.min(limitY, projY));
      cam.springCfg = Math.hypot(vx, vy) > 160 ? MOMENTUM_SPRING : DEFAULT_SPRING;
      scheduleFrame();
      return;
    }

    // 轻点判定
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;
    const hit = hitTestBubble(lx, ly);

    if (!hit) {
      return;
    }

    // ⌘+点击 或 Shift+点击 直接快捷将节点加入/移出清理清单
    if ((e.metaKey || e.shiftKey) && !hit.node.isSynthetic) {
      onToggleCheck(hit.node);
      return;
    }

    onSelectNode(hit.node);
    if (hit.node.isDir && !hit.node.isSynthetic) {
      cam.lastDrillOrigin = { nx: hit.x, ny: hit.y };
      onDrillDown(hit.node);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !canGoUp) return;
    const rect = canvas.getBoundingClientRect();
    const hit = hitTestBubble(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) {
      onGoUp();
    }
  };

  const adjustZoom = (factor: number) => {
    const cam = camRef.current;
    cam.springCfg = DEFAULT_SPRING;
    const next = Math.max(0.45, Math.min(4.8, cam.zoom.target * factor));
    cam.zoom.target = next;
    setZoomHud(Math.round(next * 100));
    scheduleFrame();
  };

  const resetCamera = () => {
    const cam = camRef.current;
    cam.springCfg = DEFAULT_SPRING;
    cam.panX.target = 0;
    cam.panY.target = 0;
    cam.zoom.target = 1;
    setZoomHud(100);
    scheduleFrame();
  };

  const hoveredItem = useMemo(
    () => (hoveredPath ? items.find((i) => i.path === hoveredPath) || null : null),
    [hoveredPath, items]
  );

  return (
    <div ref={containerRef} className="lens-canvas-stage">
      {items.length === 0 ? (
        <div className="empty-stage-notice">
          <p className="empty-title">该目录为空或无可见文件</p>
          <p className="empty-sub">可能是空文件夹，或当前账户缺少读取权限</p>
        </div>
      ) : (
        <canvas
          ref={canvasRef}
          className="bubble-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={() => {
            if (!camRef.current.isDragging) {
              onHoverNode(null);
              setTooltipPos(null);
            }
          }}
          onDoubleClick={handleDoubleClick}
        />
      )}

      {hoveredItem && tooltipPos && (
        <div
          className="bubble-floating-hud"
          style={{
            transform: `translate3d(${Math.min(
              sizeRef.current.w - 250,
              Math.max(12, tooltipPos.x + 16)
            )}px, ${Math.min(sizeRef.current.h - 100, Math.max(12, tooltipPos.y + 16))}px, 0)`,
          }}
        >
          <div className="hud-header">
            <span
              className="hud-dot"
              style={{ backgroundColor: CATEGORY_META[hoveredItem.category].solid }}
            />
            <span className="hud-name">{hoveredItem.name}</span>
          </div>
          <div className="hud-metrics">
            <span className="hud-size">{formatBytes(hoveredItem.allocatedSize)}</span>
            <span className="hud-pct">{(hoveredItem.shareRatio * 100).toFixed(1)}%</span>
          </div>
          <div className="hud-hint">
            {hoveredItem.isSynthetic
              ? '已自动聚合的长尾零碎项目'
              : hoveredItem.isDir
                ? '点击进入文件夹 · ⌘+点击加入清理'
                : '点击检视文件 · ⌘+点击加入清理'}
          </div>
        </div>
      )}

      <div className="stage-bottom-hint">
        <span>点击气泡钻取</span>
        <span className="hint-sep">·</span>
        <span>⌘+点击勾选清理</span>
        <span className="hint-sep">·</span>
        <span>滚轮缩放</span>
        {canGoUp && (
          <>
            <span className="hint-sep">·</span>
            <span>双击空白或按 ⌫ 返回上级</span>
          </>
        )}
      </div>

      <div className="stage-camera-controls" role="group" aria-label="视角控制">
        <button
          type="button"
          className="cam-btn"
          onClick={() => adjustZoom(1 / 1.25)}
          title="缩小视角"
        >
          <ZoomOut size={15} />
        </button>
        <button
          type="button"
          className="cam-btn cam-zoom-readout"
          onClick={resetCamera}
          title="复位中心视角"
        >
          {zoomHud}%
        </button>
        <button
          type="button"
          className="cam-btn"
          onClick={() => adjustZoom(1.25)}
          title="放大视角"
        >
          <ZoomIn size={15} />
        </button>
        <button
          type="button"
          className="cam-btn"
          onClick={resetCamera}
          title="居中对齐星团"
        >
          <Crosshair size={15} />
        </button>
      </div>
    </div>
  );
};

function applySoftBoundary(val: number, limit: number, dimension: number): number {
  if (val > limit) {
    return limit + rubberband(val - limit, dimension);
  }
  if (val < -limit) {
    return -limit + rubberband(val + limit, dimension);
  }
  return val;
}

function hexWithAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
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
