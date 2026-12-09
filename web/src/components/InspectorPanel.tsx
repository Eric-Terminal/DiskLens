import React, { useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  FileText,
  Folder,
  Plus,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { Category, NodeView } from '../types/api';
import {
  CATEGORY_META,
  CLEANUP_RULE_LABELS,
  formatBytes,
  formatExactDate,
  formatNumber,
  formatRelativeTime,
} from '../utils/format';

interface InspectorPanelProps {
  target: NodeView;
  isChecked: boolean;
  readOnly: boolean;
  onToggleCheck: (node: NodeView) => void;
  onRevealFinder: (path: string) => void;
  onOpenTerminal: (path: string) => void;
  onDrillDown: (node: NodeView) => void;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  target,
  isChecked,
  readOnly,
  onToggleCheck,
  onRevealFinder,
  onOpenTerminal,
  onDrillDown,
}) => {
  const [copied, setCopied] = useState(false);
  const pal = CATEGORY_META[target.category] || CATEGORY_META.other;

  const copyPath = async () => {
    const cleanPath = target.path.split('#')[0];
    try {
      await navigator.clipboard.writeText(cleanPath);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // 忽略剪贴板受限情况
    }
  };

  // 提取内部非零分类构成
  const breakdown = Object.entries(target.categorySizes || {})
    .map(([cat, bytes]) => ({
      category: cat as Category,
      bytes: bytes || 0,
    }))
    .filter((d) => d.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes);

  const sizeDiffRatio =
    target.logicalSize > 0 ? target.allocatedSize / target.logicalSize : 1;

  return (
    <aside className="inspector-panel">
      <div className="inspector-header">
        <div
          className="inspector-badge-icon"
          style={{
            background: `linear-gradient(135deg, ${pal.gradStart}, ${pal.gradEnd})`,
          }}
        >
          {target.isDir ? <Folder size={20} color="#fff" /> : <FileText size={20} color="#fff" />}
        </div>
        <div className="inspector-titles">
          <h3 className="inspector-name" title={target.name}>
            {target.name}
          </h3>
          <span className="inspector-cat-label">
            {target.isDir ? '目录' : '文件'} · {pal.label}
          </span>
        </div>
      </div>

      {target.cleanupKind && (
        <div className="inspector-cleanup-callout">
          <Sparkles size={14} className="callout-icon" />
          <div>
            <div className="callout-title">
              可清理对象：{CLEANUP_RULE_LABELS[target.cleanupKind]}
            </div>
            <div className="callout-desc">
              {target.cleanupKind === 'trash'
                ? '这是磁盘废纸篓目录，执行永久清空后即可释放外置盘物理空间。'
                : '属于可重新构建或安装的缓存产物，安全移除不会丢失源代码。'}
            </div>
          </div>
        </div>
      )}

      <div className="inspector-size-cards">
        <div className="size-metric-box primary">
          <span className="metric-label">实际物理占用</span>
          <span className="metric-val">{formatBytes(target.allocatedSize)}</span>
        </div>
        <div className="size-metric-box">
          <span className="metric-label">文件逻辑大小</span>
          <span className="metric-val">{formatBytes(target.logicalSize)}</span>
        </div>
      </div>

      {target.logicalSize > 1024 * 1024 && sizeDiffRatio < 0.65 && (
        <div className="sparse-hint-box">
          检测到稀疏文件或云端未下载占位：实际占用磁盘空间显著低于逻辑大小。
        </div>
      )}

      <div className="inspector-kv-list">
        {target.isDir && (
          <>
            <div className="kv-row">
              <span className="kv-key">包含文件数</span>
              <span className="kv-val">{formatNumber(target.fileCount)}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">包含子目录</span>
              <span className="kv-val">{formatNumber(target.dirCount)}</span>
            </div>
          </>
        )}
        <div className="kv-row">
          <span className="kv-key">最后修改</span>
          <span className="kv-val" title={formatExactDate(target.modTime)}>
            {formatRelativeTime(target.modTime)}
          </span>
        </div>
        <div className="kv-row">
          <span className="kv-key">修改日期</span>
          <span className="kv-val">{formatExactDate(target.modTime)}</span>
        </div>
      </div>

      {target.isDir && breakdown.length > 0 && target.allocatedSize > 0 && (
        <div className="inspector-spectrum-block">
          <div className="block-subtitle">内部空间构成</div>
          <div className="mini-spectrum-bar">
            {breakdown.map((b) => {
              const w = (b.bytes / target.allocatedSize) * 100;
              if (w < 0.6) return null;
              return (
                <div
                  key={b.category}
                  style={{
                    width: `${w}%`,
                    backgroundColor: CATEGORY_META[b.category].solid,
                  }}
                  title={`${CATEGORY_META[b.category].label}: ${formatBytes(b.bytes)}`}
                />
              );
            })}
          </div>
          <div className="mini-legend-list">
            {breakdown.slice(0, 4).map((b) => (
              <div key={b.category} className="mini-legend-item">
                <span
                  className="legend-dot"
                  style={{ backgroundColor: CATEGORY_META[b.category].solid }}
                />
                <span className="legend-name">{CATEGORY_META[b.category].label}</span>
                <span className="legend-bytes">{formatBytes(b.bytes)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="inspector-path-box">
        <div className="path-text">{target.path.split('#')[0]}</div>
        <button type="button" className="copy-path-btn" onClick={copyPath}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied ? '已复制' : '复制路径'}</span>
        </button>
      </div>

      {!target.isSynthetic && (
        <div className="inspector-actions-stack">
          {target.isDir && (
            <button
              type="button"
              className="action-btn secondary"
              onClick={() => onDrillDown(target)}
            >
              <Folder size={14} />
              <span>进入该目录透镜</span>
            </button>
          )}

          {!readOnly && (
            <button
              type="button"
              className={`action-btn ${isChecked ? 'checked-danger' : 'primary-clean'}`}
              onClick={() => onToggleCheck(target)}
            >
              {isChecked ? <Trash2 size={14} /> : <Plus size={14} />}
              <span>{isChecked ? '从清理清单中移除' : '加入待清理清单'}</span>
            </button>
          )}

          <div className="action-btn-pair">
            <button
              type="button"
              className="action-btn ghost"
              onClick={() => onRevealFinder(target.path)}
            >
              <ExternalLink size={14} />
              <span>在 Finder 显示</span>
            </button>
            <button
              type="button"
              className="action-btn ghost"
              onClick={() => onOpenTerminal(target.path)}
            >
              <Terminal size={14} />
              <span>打开终端</span>
            </button>
          </div>
        </div>
      )}
    </aside>
  );
};
