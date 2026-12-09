import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ClipboardCopy,
  Compass,
  CornerLeftUp,
  Crosshair,
  ExternalLink,
  File,
  FileSpreadsheet,
  Folder,
  FolderOpen,
  Play,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { CleanupRuleKind, CleanupTarget } from '../types/api';
import { formatBytes } from '../utils/format';

export interface ContextMenuNodeTarget {
  name: string;
  path: string;
  isDir: boolean;
  isSynthetic?: boolean;
  allocatedSize: number;
  cleanupKind?: CleanupRuleKind;
}

export type ContextMenuPayload =
  | {
      kind: 'node';
      x: number;
      y: number;
      target: ContextMenuNodeTarget;
      inLensView: boolean;
    }
  | {
      kind: 'stage';
      x: number;
      y: number;
      currentDir: ContextMenuNodeTarget;
      canGoUp: boolean;
      onResetCamera?: () => void;
    };

interface ContextMenuProps {
  menu: ContextMenuPayload | null;
  checkedPaths: Set<string>;
  readOnly: boolean;
  onClose: () => void;
  onOpenInLens: (target: ContextMenuNodeTarget) => void;
  onJumpToParentInLens: (filePath: string) => void;
  onGoUp: () => void;
  onRescan: () => void;
  onOpenDefaultApp: (path: string) => void;
  onRevealFinder: (path: string) => void;
  onOpenTerminal: (path: string) => void;
  onCopyText: (text: string, label: string) => void;
  onToggleCleanup: (target: CleanupTarget) => void;
  onImmediateTrash: (target: CleanupTarget) => void;
  onRequestPermanentDelete: (target: CleanupTarget) => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  menu,
  checkedPaths,
  readOnly,
  onClose,
  onOpenInLens,
  onJumpToParentInLens,
  onGoUp,
  onRescan,
  onOpenDefaultApp,
  onRevealFinder,
  onOpenTerminal,
  onCopyText,
  onToggleCleanup,
  onImmediateTrash,
  onRequestPermanentDelete,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; origin: string }>({
    left: 0,
    top: 0,
    origin: 'top left',
  });

  // 测量实际尺寸并自动避让视口四边，确保展开动画锚点始终指向鼠标点击处
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 10;

    let left = menu.x;
    let top = menu.y;
    let originX = 'left';
    let originY = 'top';

    if (left + rect.width + margin > vw) {
      left = Math.max(margin, menu.x - rect.width);
      originX = 'right';
    }
    if (top + rect.height + margin > vh) {
      top = Math.max(margin, menu.y - rect.height);
      originY = 'bottom';
    }

    setPos({
      left,
      top,
      origin: `${originY} ${originX}`,
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const handleDismiss = () => onClose();

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', handleDismiss);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener('scroll', handleDismiss, true);

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('blur', handleDismiss);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener('scroll', handleDismiss, true);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  if (menu.kind === 'stage') {
    const cleanDir = menu.currentDir.path.split('#')[0];
    return (
      <div
        ref={menuRef}
        className="macos-context-menu"
        style={{
          left: `${pos.left}px`,
          top: `${pos.top}px`,
          transformOrigin: pos.origin,
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div className="ctx-menu-header">
          <Folder size={13} className="ctx-header-icon" />
          <span className="ctx-header-name">{menu.currentDir.name}</span>
          <span className="ctx-header-size">{formatBytes(menu.currentDir.allocatedSize)}</span>
        </div>

        <div className="ctx-menu-sep" />

        <button
          type="button"
          className="ctx-menu-item"
          disabled={!menu.canGoUp}
          onClick={() => run(onGoUp)}
        >
          <CornerLeftUp size={14} />
          <span>返回上一级目录</span>
          <span className="ctx-shortcut">⌫</span>
        </button>

        {menu.onResetCamera && (
          <button
            type="button"
            className="ctx-menu-item"
            onClick={() => run(menu.onResetCamera!)}
          >
            <Crosshair size={14} />
            <span>复位居中透镜视角</span>
          </button>
        )}

        <div className="ctx-menu-sep" />

        <button
          type="button"
          className="ctx-menu-item"
          onClick={() => run(() => onRevealFinder(cleanDir))}
        >
          <ExternalLink size={14} />
          <span>在 Finder 中显示当前目录</span>
        </button>

        <button
          type="button"
          className="ctx-menu-item"
          onClick={() => run(() => onOpenTerminal(cleanDir))}
        >
          <Terminal size={14} />
          <span>在终端中打开当前目录</span>
        </button>

        <button
          type="button"
          className="ctx-menu-item"
          onClick={() => run(() => onCopyText(cleanDir, '目录路径'))}
        >
          <ClipboardCopy size={14} />
          <span>复制当前目录路径</span>
        </button>

        <div className="ctx-menu-sep" />

        <button type="button" className="ctx-menu-item" onClick={() => run(onRescan)}>
          <RefreshCw size={14} />
          <span>重新扫描当前磁盘</span>
        </button>
      </div>
    );
  }

  const { target, inLensView } = menu;
  const cleanPath = target.path.split('#')[0];
  const isChecked = checkedPaths.has(target.path);
  const isTrashItself =
    target.cleanupKind === 'trash' ||
    cleanPath.endsWith('/.Trash') ||
    cleanPath.endsWith('/.Trashes') ||
    cleanPath.includes('/.Trashes/') ||
    cleanPath.includes('/.Trash/');

  const asCleanupTarget: CleanupTarget = {
    path: target.path,
    name: target.name,
    isDir: target.isDir,
    allocatedSize: target.allocatedSize,
    cleanupKind: target.cleanupKind,
  };

  return (
    <div
      ref={menuRef}
      className="macos-context-menu"
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        transformOrigin: pos.origin,
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="ctx-menu-header">
        {target.isDir ? (
          <Folder size={13} className="ctx-header-icon" />
        ) : (
          <File size={13} className="ctx-header-icon" />
        )}
        <span className="ctx-header-name" title={target.name}>
          {target.name}
        </span>
        <span className="ctx-header-size">{formatBytes(target.allocatedSize)}</span>
      </div>

      <div className="ctx-menu-sep" />

      {!target.isSynthetic && target.isDir && (
        <button
          type="button"
          className="ctx-menu-item"
          onClick={() => run(() => onOpenInLens(target))}
        >
          <FolderOpen size={14} />
          <span>进入该目录透镜</span>
        </button>
      )}

      {!target.isSynthetic && !target.isDir && !inLensView && (
        <button
          type="button"
          className="ctx-menu-item"
          onClick={() => run(() => onJumpToParentInLens(cleanPath))}
        >
          <Compass size={14} />
          <span>在空间透镜中定位所在目录</span>
        </button>
      )}

      {!target.isSynthetic && !target.isDir && (
        <button
          type="button"
          className="ctx-menu-item"
          onClick={() => run(() => onOpenDefaultApp(cleanPath))}
        >
          <Play size={14} />
          <span>使用默认应用打开</span>
        </button>
      )}

      <button
        type="button"
        className="ctx-menu-item"
        onClick={() => run(() => onRevealFinder(cleanPath))}
      >
        <ExternalLink size={14} />
        <span>在 Finder 中显示</span>
      </button>

      <button
        type="button"
        className="ctx-menu-item"
        onClick={() => run(() => onOpenTerminal(cleanPath))}
      >
        <Terminal size={14} />
        <span>在终端中打开</span>
      </button>

      <div className="ctx-menu-sep" />

      <button
        type="button"
        className="ctx-menu-item"
        onClick={() => run(() => onCopyText(cleanPath, '完整路径'))}
      >
        <ClipboardCopy size={14} />
        <span>复制完整路径</span>
      </button>

      {!target.isSynthetic && (
        <button
          type="button"
          className="ctx-menu-item"
          onClick={() => run(() => onCopyText(target.name, '名称'))}
        >
          <FileSpreadsheet size={14} />
          <span>复制名称</span>
        </button>
      )}

      {!readOnly && !target.isSynthetic && (
        <>
          <div className="ctx-menu-sep" />

          <button
            type="button"
            className="ctx-menu-item"
            onClick={() => run(() => onToggleCleanup(asCleanupTarget))}
          >
            {isChecked ? <XCircle size={14} /> : <Plus size={14} />}
            <span>{isChecked ? '从待清理清单移除' : '加入待清理清单'}</span>
          </button>

          {!isTrashItself && (
            <button
              type="button"
              className="ctx-menu-item"
              onClick={() => run(() => onImmediateTrash(asCleanupTarget))}
            >
              <Trash2 size={14} />
              <span>立即移入废纸篓</span>
            </button>
          )}

          <button
            type="button"
            className="ctx-menu-item danger"
            onClick={() => run(() => onRequestPermanentDelete(asCleanupTarget))}
          >
            <Trash2 size={14} />
            <span>直接永久删除…</span>
          </button>
        </>
      )}
    </div>
  );
};
