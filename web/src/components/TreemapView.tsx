import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Folder } from 'lucide-react';
import type { NodeView } from '../types/api';
import { CATEGORY_META, formatBytes } from '../utils/format';
import { computeSquarifiedTreemap } from '../utils/treemap';

interface TreemapViewProps {
  items: NodeView[];
  hoveredPath: string | null;
  selectedPath: string | null;
  checkedPaths: Set<string>;
  onHoverNode: (node: NodeView | null) => void;
  onSelectNode: (node: NodeView) => void;
  onDrillDown: (dirNode: NodeView) => void;
  onToggleCheck: (node: NodeView) => void;
  onOpenNodeContextMenu: (e: React.MouseEvent, node: NodeView) => void;
  onOpenStageContextMenu: (e: React.MouseEvent) => void;
}

export const TreemapView: React.FC<TreemapViewProps> = ({
  items,
  hoveredPath,
  selectedPath,
  checkedPaths,
  onHoverNode,
  onSelectNode,
  onDrillDown,
  onToggleCheck,
  onOpenNodeContextMenu,
  onOpenStageContextMenu,
}) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState({ w: 800, h: 560 });

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setDims({ w: r.width, h: r.height });
      }
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rects = useMemo(
    () => computeSquarifiedTreemap(items, dims.w, dims.h, 8),
    [items, dims.w, dims.h]
  );

  return (
    <div
      ref={boxRef}
      className="treemap-stage"
      onContextMenu={(e) => {
        e.preventDefault();
        onOpenStageContextMenu(e);
      }}
    >
      {rects.map((r) => {
        const pal = CATEGORY_META[r.node.category] || CATEGORY_META.other;
        const isHovered = hoveredPath === r.node.path;
        const isSelected = selectedPath === r.node.path;
        const isChecked = checkedPaths.has(r.node.path);
        const showTitle = r.w >= 54 && r.h >= 30;
        const showSize = r.w >= 68 && r.h >= 48;

        return (
          <div
            key={r.node.path}
            className={`treemap-tile ${isHovered ? 'hovered' : ''} ${
              isSelected ? 'selected' : ''
            } ${isChecked ? 'checked' : ''}`}
            style={{
              transform: `translate3d(${r.x}px, ${r.y}px, 0)`,
              width: `${Math.max(0, r.w - 3)}px`,
              height: `${Math.max(0, r.h - 3)}px`,
              background: `linear-gradient(145deg, ${pal.gradStart}cc, ${pal.gradEnd}e6)`,
            }}
            onMouseEnter={() => onHoverNode(r.node)}
            onMouseLeave={() => onHoverNode(null)}
            onClick={(e) => {
              if ((e.metaKey || e.shiftKey) && !r.node.isSynthetic) {
                onToggleCheck(r.node);
                return;
              }
              onSelectNode(r.node);
              if (r.node.isDir && !r.node.isSynthetic) {
                onDrillDown(r.node);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onSelectNode(r.node);
              onOpenNodeContextMenu(e, r.node);
            }}
            title={`${r.node.name} (${formatBytes(r.node.allocatedSize)})`}
          >
            {isChecked && (
              <span className="treemap-check-badge">
                <Check size={11} strokeWidth={3} />
              </span>
            )}
            {showTitle && (
              <div className="treemap-tile-label">
                {r.node.isDir && <Folder size={12} className="treemap-folder-icon" />}
                <span className="treemap-name">{r.node.name}</span>
              </div>
            )}
            {showSize && (
              <div className="treemap-size">{formatBytes(r.node.allocatedSize)}</div>
            )}
          </div>
        );
      })}
    </div>
  );
};
