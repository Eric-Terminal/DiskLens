import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, ZoomIn, ZoomOut } from 'lucide-react';
import type { NodeView } from '../types/api';
import {
  evalChildBubbleInPortal,
  evalPortalGeometry,
  renderPortalTransitionScene,
  renderSteadyLensScene,
  type PortalZoomTransition,
} from '../utils/bubbleRenderer';
import {
  packNodesToBubbles,
  type PackedBubble,
  type SubBubble,
} from '../utils/circlePack';
import { CATEGORY_META, formatBytes } from '../utils/format';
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
  onOpenNodeContextMenu: (e: React.MouseEvent, node: NodeView) => void;
  onOpenStageContextMenu: (e: React.MouseEvent, onResetCamera: () => void) => void;
}

interface PointerSample {
  x: number;
  y: number;
  t: number;
}

const PORTAL_ZOOM_SPRING: SpringConfig = {
  damping: 0.98,
  response: 0.44,
};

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
  onOpenNodeContextMenu,
  onOpenStageContextMenu,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [zoomHud, setZoomHud] = useState(100);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);

  const bubbles = useMemo(() => packNodesToBubbles(items), [items]);
  const bubblesRef = useRef<PackedBubble[]>(bubbles);
  bubblesRef.current = bubbles;
  const currentDirRef = useRef<NodeView>(currentDir);
  currentDirRef.current = currentDir;

  const hoverMixMapRef = useRef<Map<string, number>>(new Map());

  const prevSceneSnapRef = useRef<{
    dir: NodeView;
    bubbles: PackedBubble[];
    panX: number;
    panY: number;
    zoom: number;
  } | null>(null);

  const portalRef = useRef<PortalZoomTransition | null>(null);

  const camRef = useRef<{
    panX: SpringValue;
    panY: SpringValue;
    zoom: SpringValue;
    crossFade: SpringValue;
    springCfg: SpringConfig;
    isDragging: boolean;
    pointerId: number | null;
    dragStartX: number;
    dragStartY: number;
    panOriginX: number;
    panOriginY: number;
    hasMoved: boolean;
    history: PointerSample[];
  }>({
    panX: { value: 0, target: 0, velocity: 0 },
    panY: { value: 0, target: 0, velocity: 0 },
    zoom: { value: 1, target: 1, velocity: 0 },
    crossFade: { value: 1, target: 1, velocity: 0 },
    springCfg: DEFAULT_SPRING,
    isDragging: false,
    pointerId: null,
    dragStartX: 0,
    dragStartY: 0,
    panOriginX: 0,
    panOriginY: 0,
    hasMoved: false,
    history: [],
  });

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

  const getBaseRadius = () => {
    const { w, h } = sizeRef.current;
    return Math.max(90, Math.min(w, h) * 0.44);
  };

  const scheduleFrame = () => {
    if (rafIdRef.current !== null) return;
    lastFrameTsRef.current = performance.now();
    rafIdRef.current = requestAnimationFrame(tickFrame);
  };

  // 获取目标圆圈当前帧在屏幕上的真实呈现圆心与半径（确保在动画飞行中途连点打断时零跳变衔接）
  const getLiveBubbleScreenPos = (
    targetPath: string
  ): { cx: number; cy: number; r: number } | null => {
    const { w, h } = sizeRef.current;
    const portal = portalRef.current;
    if (portal) {
      const geom = evalPortalGeometry(portal);
      const activeList = portal.direction === 'in' ? portal.childBubbles : portal.parentBubbles;
      const found = activeList.find((b) => b.node.path === targetPath);
      if (found) {
        if (portal.direction === 'in') {
          const sub = evalChildBubbleInPortal(portal, geom, found);
          return { cx: sub.bx, cy: sub.by, r: sub.br };
        }
        return {
          cx: geom.focusCx + (found.x - portal.focusBubble.x) * geom.parentScale,
          cy: geom.focusCy + (found.y - portal.focusBubble.y) * geom.parentScale,
          r: found.r * geom.parentScale,
        };
      }
    }

    const cam = camRef.current;
    const scale = getBaseRadius() * cam.zoom.value;
    const cx = w / 2 + cam.panX.value;
    const cy = h / 2 + cam.panY.value;
    const b = bubblesRef.current.find((item) => item.node.path === targetPath);
    if (!b) return null;
    return {
      cx: cx + b.x * scale,
      cy: cy + b.y * scale,
      r: b.r * scale,
    };
  };

  // 点击画布圆圈时 0ms 立即启动圆圈放大变焦动画
  const startImmediateZoomIn = (clickedBubble: PackedBubble) => {
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const { w, h } = sizeRef.current;
    const baseR = getBaseRadius();
    const livePos = getLiveBubbleScreenPos(clickedBubble.node.path) || {
      cx: w / 2 + clickedBubble.x * baseR,
      cy: h / 2 + clickedBubble.y * baseR,
      r: clickedBubble.r * baseR,
    };

    const previewMap = new Map<string, SubBubble>();
    for (const sb of clickedBubble.innerBubbles) {
      previewMap.set(sb.node.path, sb);
    }

    portalRef.current = {
      direction: 'in',
      parentDir: currentDirRef.current,
      parentBubbles: bubblesRef.current,
      focusBubble: clickedBubble,
      innerPreviewMap: previewMap,
      childDir: clickedBubble.node,
      childBubbles: packNodesToBubbles(clickedBubble.node.children || []),
      p0Cx: livePos.cx,
      p0Cy: livePos.cy,
      p0R: Math.max(4, livePos.r),
      p1Cx: w / 2,
      p1Cy: h / 2,
      p1R: baseR,
      progress: { value: 0, target: 1, velocity: 0 },
    };

    prevSceneSnapRef.current = {
      dir: currentDirRef.current,
      bubbles: bubblesRef.current,
      panX: 0,
      panY: 0,
      zoom: 1,
    };

    scheduleFrame();
  };

  useEffect(() => {
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const cam = camRef.current;
    const { w, h } = sizeRef.current;
    const baseR = getBaseRadius();

    const activePortal = portalRef.current;
    if (
      activePortal &&
      activePortal.direction === 'in' &&
      activePortal.childDir.path === currentDir.path
    ) {
      activePortal.childDir = currentDir;
      activePortal.childBubbles = bubbles;
      activePortal.p1Cx = w / 2;
      activePortal.p1Cy = h / 2;
      activePortal.p1R = baseR;

      cam.panX = { value: 0, target: 0, velocity: 0 };
      cam.panY = { value: 0, target: 0, velocity: 0 };
      cam.zoom = { value: 1, target: 1, velocity: 0 };
      setZoomHud(100);

      prevSceneSnapRef.current = {
        dir: currentDir,
        bubbles,
        panX: 0,
        panY: 0,
        zoom: 1,
      };
      scheduleFrame();
      return;
    }

    const prev = prevSceneSnapRef.current;

    if (!prefersReduced && prev && prev.dir.path !== currentDir.path) {
      // 从左侧列表或检视器点击进入子目录时，同样自动定位父层对应圆圈并播放圆圈放大动画
      const forwardFocus = prev.bubbles.find((b) => b.node.path === currentDir.path);
      if (forwardFocus) {
        const prevScale = baseR * prev.zoom;
        const startCx = w / 2 + prev.panX + forwardFocus.x * prevScale;
        const startCy = h / 2 + prev.panY + forwardFocus.y * prevScale;
        const startR = Math.max(4, forwardFocus.r * prevScale);

        const previewMap = new Map<string, SubBubble>();
        for (const sb of forwardFocus.innerBubbles) {
          previewMap.set(sb.node.path, sb);
        }

        portalRef.current = {
          direction: 'in',
          parentDir: prev.dir,
          parentBubbles: prev.bubbles,
          focusBubble: forwardFocus,
          innerPreviewMap: previewMap,
          childDir: currentDir,
          childBubbles: bubbles,
          p0Cx: startCx,
          p0Cy: startCy,
          p0R: startR,
          p1Cx: w / 2,
          p1Cy: h / 2,
          p1R: baseR,
          progress: { value: 0, target: 1, velocity: 0 },
        };
      } else {
        // 返回上级（按钮 / 面包屑 / Backspace / 双击外圈）：满屏大外环与子气泡精准缩回父目录对应圆圈内
        const backwardFocus = bubbles.find((b) => b.node.path === prev.dir.path);
        if (backwardFocus) {
          let curContainerCx = w / 2 + cam.panX.value;
          let curContainerCy = h / 2 + cam.panY.value;
          let curContainerR = baseR * cam.zoom.value;

          if (
            activePortal &&
            activePortal.direction === 'in' &&
            activePortal.childDir.path === prev.dir.path
          ) {
            const liveGeom = evalPortalGeometry(activePortal);
            curContainerCx = liveGeom.focusCx;
            curContainerCy = liveGeom.focusCy;
            curContainerR = liveGeom.focusR;
          }

          const previewMap = new Map<string, SubBubble>();
          for (const sb of backwardFocus.innerBubbles) {
            previewMap.set(sb.node.path, sb);
          }

          portalRef.current = {
            direction: 'out',
            parentDir: currentDir,
            parentBubbles: bubbles,
            focusBubble: backwardFocus,
            innerPreviewMap: previewMap,
            childDir: prev.dir,
            childBubbles: prev.bubbles,
            p0Cx: w / 2 + backwardFocus.x * baseR,
            p0Cy: h / 2 + backwardFocus.y * baseR,
            p0R: Math.max(4, backwardFocus.r * baseR),
            p1Cx: curContainerCx,
            p1Cy: curContainerCy,
            p1R: Math.max(12, curContainerR),
            progress: { value: 1, target: 0, velocity: 0 },
          };
        } else {
          portalRef.current = null;
          cam.crossFade = { value: 0.86, target: 1, velocity: 0 };
        }
      }
    } else {
      portalRef.current = null;
    }

    cam.springCfg = DEFAULT_SPRING;
    cam.panX = { value: 0, target: 0, velocity: 0 };
    cam.panY = { value: 0, target: 0, velocity: 0 };
    cam.zoom = { value: 1, target: 1, velocity: 0 };
    setZoomHud(100);

    prevSceneSnapRef.current = {
      dir: currentDir,
      bubbles,
      panX: 0,
      panY: 0,
      zoom: 1,
    };

    scheduleFrame();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentDir.path, bubbles]);

  const syncCameraToSnap = () => {
    if (
      prevSceneSnapRef.current &&
      prevSceneSnapRef.current.dir.path === currentDirRef.current.path
    ) {
      prevSceneSnapRef.current.panX = camRef.current.panX.value;
      prevSceneSnapRef.current.panY = camRef.current.panY.value;
      prevSceneSnapRef.current.zoom = camRef.current.zoom.value;
    }
  };

  useEffect(() => {
    scheduleFrame();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, hoveredPath, selectedPath, checkedPaths]);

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

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (portalRef.current) {
        portalRef.current = null;
      }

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
    const dt = Math.max(0.001, Math.min(0.064, (now - lastFrameTsRef.current) / 1000));
    lastFrameTsRef.current = now;

    const cam = camRef.current;
    let moving = false;

    if (portalRef.current) {
      const stillZooming = stepSpring(portalRef.current.progress, dt, PORTAL_ZOOM_SPRING);
      if (stillZooming) {
        moving = true;
      } else {
        portalRef.current = null;
      }
    }

    if (!cam.isDragging) {
      const mX = stepSpring(cam.panX, dt, cam.springCfg);
      const mY = stepSpring(cam.panY, dt, cam.springCfg);
      moving = mX || mY || moving;
    }
    const mZ = stepSpring(cam.zoom, dt, DEFAULT_SPRING);
    const mF = stepSpring(cam.crossFade, dt, DEFAULT_SPRING);
    moving = mZ || mF || moving;

    const curHover = stateRef.current.hoveredPath;
    const mixMap = hoverMixMapRef.current;
    const decay = 1 - Math.exp(-dt * 20);
    if (curHover) {
      const prevVal = mixMap.get(curHover) || 0;
      if (1 - prevVal > 0.004) {
        mixMap.set(curHover, prevVal + (1 - prevVal) * decay);
        moving = true;
      } else {
        mixMap.set(curHover, 1);
      }
    }
    for (const [pathKey, val] of mixMap.entries()) {
      if (pathKey !== curHover) {
        const nextVal = val * (1 - decay);
        if (nextVal < 0.004) {
          mixMap.delete(pathKey);
        } else {
          mixMap.set(pathKey, nextVal);
          moving = true;
        }
      }
    }

    syncCameraToSnap();
    drawScene();

    if (moving) {
      rafIdRef.current = requestAnimationFrame(tickFrame);
    }
  };

  const hitTestBubble = (localX: number, localY: number): PackedBubble | null => {
    const { w, h } = sizeRef.current;
    const portal = portalRef.current;

    if (portal) {
      const geom = evalPortalGeometry(portal);
      if (portal.direction === 'in') {
        for (let i = portal.childBubbles.length - 1; i >= 0; i--) {
          const b = portal.childBubbles[i];
          const sub = evalChildBubbleInPortal(portal, geom, b);
          if (Math.hypot(localX - sub.bx, localY - sub.by) <= sub.br) {
            return b;
          }
        }
        return null;
      }
      for (let i = portal.parentBubbles.length - 1; i >= 0; i--) {
        const b = portal.parentBubbles[i];
        const bx = geom.focusCx + (b.x - portal.focusBubble.x) * geom.parentScale;
        const by = geom.focusCy + (b.y - portal.focusBubble.y) * geom.parentScale;
        const br = b.r * geom.parentScale;
        if (Math.hypot(localX - bx, localY - by) <= br) {
          return b;
        }
      }
      return null;
    }

    const cam = camRef.current;
    const scale = getBaseRadius() * cam.zoom.value * cam.crossFade.value;
    const cx = w / 2 + cam.panX.value;
    const cy = h / 2 + cam.panY.value;

    const list = bubblesRef.current;
    for (let i = list.length - 1; i >= 0; i--) {
      const b = list[i];
      const bx = cx + b.x * scale;
      const by = cy + b.y * scale;
      const br = b.r * scale;
      if (Math.hypot(localX - bx, localY - by) <= br) {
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
    const { theme: curTheme, selectedPath: curSelect, checkedPaths: curChecked } = stateRef.current;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const rc = {
      theme: curTheme,
      selectedPath: curSelect,
      checkedPaths: curChecked,
      hoverMixMap: hoverMixMapRef.current,
      w,
      h,
    };

    if (portalRef.current) {
      renderPortalTransitionScene(ctx, portalRef.current, rc);
      ctx.restore();
      return;
    }

    const cam = camRef.current;
    const scale = getBaseRadius() * cam.zoom.value * cam.crossFade.value;
    const cx = w / 2 + cam.panX.value;
    const cy = h / 2 + cam.panY.value;

    renderSteadyLensScene(ctx, currentDirRef.current, bubblesRef.current, cx, cy, scale, rc);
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
        portalRef.current = null;
      }

      if (cam.hasMoved) {
        const { w, h } = sizeRef.current;
        const limitX = Math.max(w * 0.42, getBaseRadius() * cam.zoom.value * 0.85);
        const limitY = Math.max(h * 0.42, getBaseRadius() * cam.zoom.value * 0.85);

        cam.panX.value = applySoftBoundary(cam.panOriginX + rawDx, limitX, w);
        cam.panY.value = applySoftBoundary(cam.panOriginY + rawDy, limitY, h);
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
    scheduleFrame();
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

    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const hit = hitTestBubble(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) return;

    if ((e.metaKey || e.shiftKey) && !hit.node.isSynthetic) {
      onToggleCheck(hit.node);
      return;
    }

    onSelectNode(hit.node);
    if (hit.node.isDir && !hit.node.isSynthetic) {
      setTooltipPos(null);
      startImmediateZoomIn(hit);
      onDrillDown(hit.node);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !canGoUp) return;
    const rect = canvas.getBoundingClientRect();
    const hit = hitTestBubble(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) {
      setTooltipPos(null);
      onGoUp();
    }
  };

  const adjustZoom = (factor: number) => {
    portalRef.current = null;
    const cam = camRef.current;
    cam.springCfg = DEFAULT_SPRING;
    const next = Math.max(0.45, Math.min(4.8, cam.zoom.target * factor));
    cam.zoom.target = next;
    setZoomHud(Math.round(next * 100));
    scheduleFrame();
  };

  const resetCamera = () => {
    portalRef.current = null;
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
    <div
      ref={containerRef}
      className="lens-canvas-stage"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const canvas = canvasRef.current;
        if (canvas) {
          const rect = canvas.getBoundingClientRect();
          const hit = hitTestBubble(e.clientX - rect.left, e.clientY - rect.top);
          if (hit) {
            setTooltipPos(null);
            onSelectNode(hit.node);
            onOpenNodeContextMenu(e, hit.node);
            return;
          }
        }
        setTooltipPos(null);
        onOpenStageContextMenu(e, resetCamera);
      }}
    >
      {items.length === 0 && !portalRef.current ? (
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
              scheduleFrame();
            }
          }}
          onDoubleClick={handleDoubleClick}
        />
      )}

      {hoveredItem && tooltipPos && !portalRef.current && (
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
                ? '点击圆圈放大进入 · ⌘+点击加入清理'
                : '点击检视文件 · ⌘+点击加入清理'}
          </div>
        </div>
      )}

      <div className="stage-bottom-hint">
        <span>点击圆圈放大钻取</span>
        <span className="hint-sep">·</span>
        <span>右键快捷操作</span>
        <span className="hint-sep">·</span>
        <span>滚轮缩放</span>
        {canGoUp && (
          <>
            <span className="hint-sep">·</span>
            <span>双击外圈空白或按 ⌫ 缩回上级</span>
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
