import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  File,
  Folder,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import type { CleanupTarget } from '../types/api';
import { computeEffectiveCleanupTargets, formatBytes, formatNumber } from '../utils/format';

interface CleanupDockProps {
  targetsMap: Map<string, CleanupTarget>;
  busy: boolean;
  onRemoveItem: (path: string) => void;
  onClearAll: () => void;
  onExecuteCleanup: (mode: 'trash' | 'permanent') => Promise<void>;
}

export const CleanupDock: React.FC<CleanupDockProps> = ({
  targetsMap,
  busy,
  onRemoveItem,
  onClearAll,
  onExecuteCleanup,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [drawerLimit, setDrawerLimit] = useState(120);
  const [confirmPermanentOpen, setConfirmPermanentOpen] = useState(false);

  const { effective, totalBytes } = useMemo(
    () => computeEffectiveCleanupTargets(targetsMap),
    [targetsMap]
  );

  const drawerSlice = useMemo(
    () => effective.slice(0, drawerLimit),
    [effective, drawerLimit]
  );

  if (targetsMap.size === 0) return null;

  const hasTrashContainer = effective.some(
    (t) =>
      t.cleanupKind === 'trash' ||
      t.path.endsWith('/.Trash') ||
      t.path.endsWith('/.Trashes') ||
      t.path.includes('/.Trashes/') ||
      t.path.includes('/.Trash/')
  );

  return (
    <>
      <div className="cleanup-dock-container">
        {expanded && (
          <div className="cleanup-drawer-list">
            <div className="drawer-header">
              <span>
                待清理项目明细（已自动折叠父子重复项，共 {formatNumber(effective.length)} 项）
              </span>
              <button
                type="button"
                className="drawer-close-btn"
                onClick={() => setExpanded(false)}
              >
                <X size={14} />
              </button>
            </div>
            <div className="drawer-scroll-items">
              {drawerSlice.map((item) => (
                <div key={item.path} className="drawer-target-row">
                  {item.isDir ? <Folder size={14} /> : <File size={14} />}
                  <span className="drawer-target-path" title={item.path}>
                    {item.path}
                  </span>
                  <span className="drawer-target-size">{formatBytes(item.allocatedSize)}</span>
                  <button
                    type="button"
                    className="drawer-remove-item"
                    onClick={() => onRemoveItem(item.path)}
                    title="取消勾选此项"
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
              {effective.length > drawerLimit && (
                <button
                  type="button"
                  className="custom-folder-btn"
                  onClick={() => setDrawerLimit((l) => l + 200)}
                >
                  继续显示更多（已展示 {formatNumber(drawerSlice.length)} /{' '}
                  {formatNumber(effective.length)} 项）
                </button>
              )}
            </div>
          </div>
        )}

        <div className="cleanup-dock-bar">
          <div className="dock-summary-left">
            <button
              type="button"
              className="dock-expand-toggle"
              onClick={() => setExpanded((e) => !e)}
            >
              <span className="dock-count-badge">{targetsMap.size}</span>
              <span>个已选项目</span>
              {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            </button>

            <div className="dock-freed-estimate">
              <span className="est-label">预计释放空间</span>
              <span className="est-bytes">{formatBytes(totalBytes)}</span>
            </div>
          </div>

          <div className="dock-actions-right">
            <button
              type="button"
              className="dock-btn-ghost"
              onClick={onClearAll}
              disabled={busy}
            >
              清空选择
            </button>

            {!hasTrashContainer && (
              <button
                type="button"
                className="dock-btn-trash"
                disabled={busy}
                onClick={() => onExecuteCleanup('trash')}
                title="安全移入对应磁盘的 macOS 废纸篓，随时可在 Finder 放回原处"
              >
                {busy ? <Loader2 size={15} className="spin" /> : <Trash2 size={15} />}
                <span>移入废纸篓</span>
              </button>
            )}

            <button
              type="button"
              className="dock-btn-permanent"
              disabled={busy}
              onClick={() => setConfirmPermanentOpen(true)}
              title="跳过废纸篓直接抹除，立即释放外置硬盘物理空间"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
            >
              {busy && <Loader2 size={14} className="spin" />}
              <span>
                {busy
                  ? '正在清理磁盘文件…'
                  : hasTrashContainer
                    ? '清空并立即释放空间…'
                    : '直接永久删除…'}
              </span>
            </button>
          </div>
        </div>
      </div>

      {confirmPermanentOpen && (
        <div className="modal-scrim" onClick={() => setConfirmPermanentOpen(false)}>
          <div
            className="modal-sheet confirm-danger-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="danger-header">
              <div className="danger-icon-circle">
                <AlertTriangle size={22} />
              </div>
              <div>
                <h3>确认永久删除并立即释放 {formatBytes(totalBytes)}？</h3>
                <p>
                  此操作将跳过 macOS 废纸篓直接释放磁盘物理块（非常适合外置硬盘空间告急时立即腾出容量），删除后无法通过 Finder 撤销。
                </p>
              </div>
            </div>

            <div className="confirm-preview-box">
              {effective.slice(0, 8).map((item) => (
                <div key={item.path} className="confirm-path-line">
                  <span>{item.path}</span>
                  <strong>{formatBytes(item.allocatedSize)}</strong>
                </div>
              ))}
              {effective.length > 8 && (
                <div className="confirm-more-line">…以及其余 {effective.length - 8} 个项目</div>
              )}
            </div>

            <div className="modal-footer-btns">
              <button
                type="button"
                className="modal-btn-cancel"
                onClick={() => setConfirmPermanentOpen(false)}
              >
                返回取消
              </button>
              <button
                type="button"
                className="modal-btn-danger"
                disabled={busy}
                onClick={async () => {
                  setConfirmPermanentOpen(false);
                  await onExecuteCleanup('permanent');
                }}
              >
                确认永久删除 ({formatBytes(totalBytes)})
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
