import React, { useMemo, useState } from 'react';
import {
  Check,
  ChevronRight,
  ExternalLink,
  File,
  Filter,
  Folder,
  Layers,
  Lock,
} from 'lucide-react';
import type { NodeView } from '../types/api';
import { CATEGORY_META, CLEANUP_RULE_LABELS, formatBytes, formatNumber } from '../utils/format';

interface DirectorySidebarProps {
  currentDir: NodeView;
  items: NodeView[];
  hoveredPath: string | null;
  selectedPath: string | null;
  checkedPaths: Set<string>;
  readOnly: boolean;
  onHoverNode: (node: NodeView | null) => void;
  onSelectNode: (node: NodeView) => void;
  onDrillDown: (dirNode: NodeView) => void;
  onToggleCheck: (node: NodeView) => void;
  onRevealFinder: (path: string) => void;
  onOpenNodeContextMenu: (e: React.MouseEvent, node: NodeView) => void;
}

export const DirectorySidebar: React.FC<DirectorySidebarProps> = ({
  currentDir,
  items,
  hoveredPath,
  selectedPath,
  checkedPaths,
  readOnly,
  onHoverNode,
  onSelectNode,
  onDrillDown,
  onToggleCheck,
  onRevealFinder,
  onOpenNodeContextMenu,
}) => {
  const [filterText, setFilterText] = useState('');

  const filteredItems = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.name.toLowerCase().includes(q));
  }, [items, filterText]);

  return (
    <aside className="dir-sidebar">
      <div className="sidebar-summary-head">
        <div className="summary-title-row">
          <span className="summary-dir-name" title={currentDir.path}>
            {currentDir.name}
          </span>
          <span className="summary-total-size">{formatBytes(currentDir.allocatedSize)}</span>
        </div>
        <div className="summary-counts-row">
          <span>{formatNumber(currentDir.fileCount)} 个文件</span>
          <span>·</span>
          <span>{formatNumber(currentDir.dirCount)} 个子目录</span>
        </div>

        <div className="sidebar-filter-box">
          <Filter size={13} className="filter-icon" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="过滤当前层项目…"
            className="sidebar-filter-input"
          />
          {filterText && (
            <button
              type="button"
              className="filter-clear-btn"
              onClick={() => setFilterText('')}
            >
              ×
            </button>
          )}
        </div>
      </div>

      <div className="dir-items-scroll">
        <div key={currentDir.path} className="dir-level-fade">
          {filteredItems.map((item) => {
          const pal = CATEGORY_META[item.category] || CATEGORY_META.other;
          const isHovered = hoveredPath === item.path;
          const isSelected = selectedPath === item.path;
          const isChecked = checkedPaths.has(item.path);
          const pct = Math.min(100, Math.max(0, item.shareRatio * 100));

          return (
            <div
              key={item.path}
              className={`dir-row ${isHovered ? 'hovered' : ''} ${
                isSelected ? 'selected' : ''
              } ${isChecked ? 'checked' : ''}`}
              onMouseEnter={() => onHoverNode(item)}
              onMouseLeave={() => onHoverNode(null)}
              onClick={() => {
                onSelectNode(item);
                if (item.isDir && !item.isSynthetic) {
                  onDrillDown(item);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onSelectNode(item);
                onOpenNodeContextMenu(e, item);
              }}
            >
              <div
                className="dir-row-share-bar"
                style={{
                  width: `${pct}%`,
                  backgroundColor: pal.solid,
                }}
              />

              {!readOnly && !item.isSynthetic ? (
                <button
                  type="button"
                  className={`row-check-box ${isChecked ? 'checked' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleCheck(item);
                  }}
                  title={isChecked ? '从待清理清单移除' : '加入待清理清单'}
                >
                  {isChecked && <Check size={11} strokeWidth={3} />}
                </button>
              ) : (
                <span className="row-check-placeholder" />
              )}

              <span className="row-type-icon" style={{ color: pal.solid }}>
                {item.isSynthetic ? (
                  <Layers size={15} />
                ) : item.isDir ? (
                  <Folder size={15} />
                ) : (
                  <File size={15} />
                )}
              </span>

              <div className="row-main-info">
                <div className="row-name-line">
                  <span className="row-name" title={item.name}>
                    {item.name}
                  </span>
                  {item.permDenied && (
                    <span title="部分子目录缺少读取权限" className="perm-lock-tag">
                      <Lock size={11} />
                    </span>
                  )}
                </div>
                {item.cleanupKind && (
                  <span className="row-cleanup-tag">
                    {CLEANUP_RULE_LABELS[item.cleanupKind]}
                  </span>
                )}
              </div>

              <div className="row-right-meta">
                <span className="row-size">{formatBytes(item.allocatedSize)}</span>
                <span className="row-pct">{pct >= 0.1 ? `${pct.toFixed(1)}%` : '<0.1%'}</span>
              </div>

              {!item.isSynthetic && (
                <button
                  type="button"
                  className="row-reveal-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRevealFinder(item.path);
                  }}
                  title="在 Finder 中显示"
                >
                  <ExternalLink size={13} />
                </button>
              )}

              {item.isDir && !item.isSynthetic && (
                <ChevronRight size={14} className="row-drill-arrow" />
              )}
            </div>
          );
        })}
        </div>
      </div>
    </aside>
  );
};
