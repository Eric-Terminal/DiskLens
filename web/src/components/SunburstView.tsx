import React, { useMemo } from 'react';
import { CornerLeftUp } from 'lucide-react';
import type { NodeView } from '../types/api';
import { CATEGORY_META, formatBytes } from '../utils/format';

interface SunburstViewProps {
  currentDir: NodeView;
  items: NodeView[];
  hoveredPath: string | null;
  checkedPaths: Set<string>;
  canGoUp: boolean;
  onHoverNode: (node: NodeView | null) => void;
  onSelectNode: (node: NodeView) => void;
  onDrillDown: (dirNode: NodeView) => void;
  onGoUp: () => void;
  onToggleCheck: (node: NodeView) => void;
  onOpenNodeContextMenu: (e: React.MouseEvent, node: NodeView) => void;
  onOpenStageContextMenu: (e: React.MouseEvent) => void;
}

interface ArcSegment {
  node: NodeView;
  depth: 1 | 2;
  startAngle: number;
  endAngle: number;
  innerR: number;
  outerR: number;
}

export const SunburstView: React.FC<SunburstViewProps> = ({
  currentDir,
  items,
  hoveredPath,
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
  const segments = useMemo(() => {
    const total = items.reduce((s, n) => s + Math.max(0, n.allocatedSize || n.logicalSize), 0);
    if (total <= 0) return [];

    const arcs: ArcSegment[] = [];
    let cursor = -Math.PI / 2;
    const gap = 0.006;

    for (const item of items) {
      const val = Math.max(0, item.allocatedSize || item.logicalSize);
      if (val <= 0) continue;
      const span = (val / total) * Math.PI * 2;
      if (span < 0.008) {
        cursor += span;
        continue;
      }

      const start = cursor + Math.min(gap / 2, span * 0.1);
      const end = cursor + span - Math.min(gap / 2, span * 0.1);
      arcs.push({
        node: item,
        depth: 1,
        startAngle: start,
        endAngle: end,
        innerR: 92,
        outerR: 174,
      });

      // 第二圈外环透视子项占比
      if (item.isDir && item.children && item.children.length > 0 && span >= 0.04) {
        let subCursor = start;
        const parentSpan = end - start;
        for (const child of item.children) {
          const cVal = Math.max(0, child.allocatedSize || child.logicalSize);
          if (cVal <= 0) continue;
          const cSpan = Math.min(end - subCursor, (cVal / val) * parentSpan);
          if (cSpan >= 0.012) {
            arcs.push({
              node: child,
              depth: 2,
              startAngle: subCursor + 0.002,
              endAngle: subCursor + cSpan - 0.002,
              innerR: 180,
              outerR: 242,
            });
          }
          subCursor += cSpan;
        }
      }

      cursor += span;
    }

    return arcs;
  }, [items]);

  const activeNode = useMemo(() => {
    if (!hoveredPath) return null;
    for (const seg of segments) {
      if (seg.node.path === hoveredPath) return seg.node;
    }
    return null;
  }, [hoveredPath, segments]);

  const centerTitle = activeNode ? activeNode.name : currentDir.name;
  const centerSize = activeNode ? activeNode.allocatedSize : currentDir.allocatedSize;
  const centerSub = activeNode
    ? `占当前层级 ${((activeNode.allocatedSize / Math.max(1, currentDir.allocatedSize)) * 100).toFixed(1)}%`
    : `${items.length} 个子项`;

  return (
    <div
      className="sunburst-stage"
      onContextMenu={(e) => {
        e.preventDefault();
        onOpenStageContextMenu(e);
      }}
    >
      <svg key={currentDir.path} viewBox="-265 -265 530 530" className="sunburst-svg">
        {segments.map((seg) => {
          const pal = CATEGORY_META[seg.node.category] || CATEGORY_META.other;
          const isHovered = hoveredPath === seg.node.path;
          const isChecked = checkedPaths.has(seg.node.path);
          const d = describeAnnularArc(
            0,
            0,
            seg.innerR,
            isHovered ? seg.outerR + 5 : seg.outerR,
            seg.startAngle,
            seg.endAngle
          );

          return (
            <path
              key={`${seg.depth}:${seg.node.path}`}
              d={d}
              fill={seg.depth === 1 ? pal.solid : pal.gradStart}
              fillOpacity={isHovered ? 0.96 : seg.depth === 1 ? 0.82 : 0.62}
              stroke={isChecked ? '#fb7185' : 'rgba(255,255,255,0.18)'}
              strokeWidth={isChecked ? 2.2 : 1}
              className="sunburst-arc"
              onMouseEnter={() => onHoverNode(seg.node)}
              onMouseLeave={() => onHoverNode(null)}
              onClick={(e) => {
                if ((e.metaKey || e.shiftKey) && !seg.node.isSynthetic) {
                  onToggleCheck(seg.node);
                  return;
                }
                onSelectNode(seg.node);
                if (seg.node.isDir && !seg.node.isSynthetic) {
                  onDrillDown(seg.node);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onSelectNode(seg.node);
                onOpenNodeContextMenu(e, seg.node);
              }}
            />
          );
        })}

        <g
          className={canGoUp ? 'sunburst-center clickable' : 'sunburst-center'}
          onClick={() => {
            if (canGoUp) onGoUp();
          }}
        >
          <circle r={84} className="sunburst-hub-circle" />
        </g>
      </svg>

      <div
        className={canGoUp ? 'sunburst-hub-overlay clickable' : 'sunburst-hub-overlay'}
        onClick={() => {
          if (canGoUp) onGoUp();
        }}
        title={canGoUp ? '点击返回上一级目录' : undefined}
      >
        {canGoUp && !activeNode && (
          <span className="hub-back-badge">
            <CornerLeftUp size={12} /> 返回上级
          </span>
        )}
        <div className="hub-title" title={centerTitle}>
          {centerTitle}
        </div>
        <div className="hub-size">{formatBytes(centerSize)}</div>
        <div className="hub-sub">{centerSub}</div>
      </div>
    </div>
  );
};

function describeAnnularArc(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  startAngle: number,
  endAngle: number
): string {
  const clampedEnd = Math.min(endAngle, startAngle + Math.PI * 1.9995);
  const largeArc = clampedEnd - startAngle > Math.PI ? 1 : 0;

  const x1 = cx + outerR * Math.cos(startAngle);
  const y1 = cy + outerR * Math.sin(startAngle);
  const x2 = cx + outerR * Math.cos(clampedEnd);
  const y2 = cy + outerR * Math.sin(clampedEnd);

  const x3 = cx + innerR * Math.cos(clampedEnd);
  const y3 = cy + innerR * Math.sin(clampedEnd);
  const x4 = cx + innerR * Math.cos(startAngle);
  const y4 = cy + innerR * Math.sin(startAngle);

  return [
    `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `L ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)}`,
    'Z',
  ].join(' ');
}
