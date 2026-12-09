import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckSquare,
  Clock,
  Compass,
  ExternalLink,
  File,
  Folder,
  Sparkles,
} from 'lucide-react';
import { api } from '../api/client';
import type { ContextMenuNodeTarget } from './ContextMenu';
import type {
  Category,
  CleanupCandidate,
  CleanupRuleKind,
  CleanupTarget,
  InsightsResponse,
  LargeFileItem,
  NodeView,
} from '../types/api';
import {
  CATEGORY_META,
  CLEANUP_RULE_LABELS,
  formatBytes,
  formatNumber,
  formatRelativeTime,
} from '../utils/format';

interface LargeFilesViewProps {
  insights: InsightsResponse;
  checkedPaths: Set<string>;
  readOnly: boolean;
  onToggleTarget: (target: CleanupTarget) => void;
  onBatchAddTargets: (targets: CleanupTarget[]) => void;
  onBatchRemovePaths: (paths: string[]) => void;
  onRevealFinder: (path: string) => void;
  onJumpToParentLens: (filePath: string) => void;
  onOpenContextMenu: (e: React.MouseEvent, target: ContextMenuNodeTarget) => void;
}

export const LargeFilesView: React.FC<LargeFilesViewProps> = ({
  insights,
  checkedPaths,
  readOnly,
  onToggleTarget,
  onBatchAddTargets,
  onBatchRemovePaths,
  onRevealFinder,
  onJumpToParentLens,
  onOpenContextMenu,
}) => {
  const [catFilter, setCatFilter] = useState<Category | 'all'>('all');
  const [minMiB, setMinMiB] = useState<number>(0);
  const [olderDays, setOlderDays] = useState<number>(0);

  const filtered = useMemo(() => {
    const minBytes = minMiB * 1024 * 1024;
    const cutoffSec = olderDays > 0 ? Math.floor(Date.now() / 1000) - olderDays * 86400 : 0;

    return insights.largeFiles.filter((f) => {
      if (catFilter !== 'all' && f.category !== catFilter) return false;
      if (minBytes > 0 && f.allocatedSize < minBytes) return false;
      if (cutoffSec > 0 && f.modTime > cutoffSec) return false;
      return true;
    });
  }, [insights.largeFiles, catFilter, minMiB, olderDays]);

  const filteredTotal = useMemo(
    () => filtered.reduce((acc, cur) => acc + cur.allocatedSize, 0),
    [filtered]
  );

  const toTarget = (f: LargeFileItem): CleanupTarget => ({
    path: f.path,
    name: f.name,
    isDir: false,
    allocatedSize: f.allocatedSize,
  });

  const allFilteredChecked = useMemo(
    () => filtered.length > 0 && filtered.every((f) => checkedPaths.has(f.path)),
    [filtered, checkedPaths]
  );

  return (
    <div className="insight-page">
      <div className="insight-toolbar-card">
        <div className="toolbar-heading">
          <div>
            <h2 className="insight-title">大文件与冷数据检索</h2>
            <p className="insight-subtitle">
              共匹配 {filtered.length} 个大文件，合计占用{' '}
              <strong>{formatBytes(filteredTotal)}</strong>
            </p>
          </div>

          {!readOnly && filtered.length > 0 && (
            <button
              type="button"
              className="batch-select-btn"
              onClick={() => {
                if (allFilteredChecked) {
                  onBatchRemovePaths(filtered.map((f) => f.path));
                } else {
                  onBatchAddTargets(filtered.map(toTarget));
                }
              }}
            >
              <CheckSquare size={15} />
              <span>
                {allFilteredChecked
                  ? `取消全选当前 ${filtered.length} 项`
                  : `一键全部加入清理清单 (${filtered.length} 项 · ${formatBytes(filteredTotal)})`}
              </span>
            </button>
          )}
        </div>

        <div className="filter-pills-bar">
          <div className="pill-group">
            <span className="pill-group-label">文件类型</span>
            <button
              type="button"
              className={`filter-chip ${catFilter === 'all' ? 'active' : ''}`}
              onClick={() => setCatFilter('all')}
            >
              全部
            </button>
            {(Object.keys(CATEGORY_META) as Category[]).map((cat) => (
              <button
                key={cat}
                type="button"
                className={`filter-chip ${catFilter === cat ? 'active' : ''}`}
                onClick={() => setCatFilter(cat)}
              >
                <span
                  className="chip-dot"
                  style={{ backgroundColor: CATEGORY_META[cat].solid }}
                />
                {CATEGORY_META[cat].label}
              </button>
            ))}
          </div>

          <div className="pill-group-row">
            <div className="pill-group">
              <span className="pill-group-label">最低体积</span>
              {[
                { label: '不限', val: 0 },
                { label: '≥ 50 MiB', val: 50 },
                { label: '≥ 250 MiB', val: 250 },
                { label: '≥ 1 GiB', val: 1024 },
              ].map((opt) => (
                <button
                  key={opt.val}
                  type="button"
                  className={`filter-chip ${minMiB === opt.val ? 'active' : ''}`}
                  onClick={() => setMinMiB(opt.val)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="pill-group">
              <span className="pill-group-label">
                <Clock size={12} /> 陈旧时长
              </span>
              {[
                { label: '全部时间', val: 0 },
                { label: '> 30 天未动', val: 30 },
                { label: '> 90 天未动', val: 90 },
                { label: '> 1 年冷数据', val: 365 },
              ].map((opt) => (
                <button
                  key={opt.val}
                  type="button"
                  className={`filter-chip ${olderDays === opt.val ? 'active' : ''}`}
                  onClick={() => setOlderDays(opt.val)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="insight-table-card">
        {filtered.length === 0 ? (
          <div className="empty-insight-state">当前筛选条件下没有匹配的大文件</div>
        ) : (
          <div className="insight-rows-list">
            {filtered.map((file) => {
              const pal = CATEGORY_META[file.category] || CATEGORY_META.other;
              const isChecked = checkedPaths.has(file.path);
              return (
                <div
                  key={file.path}
                  className={`insight-item-row ${isChecked ? 'checked' : ''}`}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenContextMenu(e, {
                      name: file.name,
                      path: file.path,
                      isDir: false,
                      allocatedSize: file.allocatedSize,
                    });
                  }}
                >
                  {!readOnly && (
                    <button
                      type="button"
                      className={`row-check-box ${isChecked ? 'checked' : ''}`}
                      onClick={() => onToggleTarget(toTarget(file))}
                    >
                      {isChecked && <Check size={11} strokeWidth={3} />}
                    </button>
                  )}

                  <span className="insight-item-icon" style={{ color: pal.solid }}>
                    <File size={17} />
                  </span>

                  <div className="insight-item-main">
                    <div className="insight-item-name-row">
                      <span className="insight-item-name">{file.name}</span>
                      <span
                        className="insight-cat-pill"
                        style={{
                          borderColor: `${pal.solid}55`,
                          color: pal.gradStart,
                        }}
                      >
                        {pal.label}
                      </span>
                    </div>
                    <div className="insight-item-path" title={file.path}>
                      {file.path}
                    </div>
                  </div>

                  <div className="insight-item-stats">
                    <span className="insight-item-size">{formatBytes(file.allocatedSize)}</span>
                    <span className="insight-item-time">{formatRelativeTime(file.modTime)}</span>
                  </div>

                  <div className="insight-item-actions">
                    <button
                      type="button"
                      className="mini-action-btn"
                      onClick={() => onJumpToParentLens(file.path)}
                      title="在空间透镜中打开所在目录"
                    >
                      <Compass size={14} />
                      <span>定位透镜</span>
                    </button>
                    <button
                      type="button"
                      className="mini-action-btn"
                      onClick={() => onRevealFinder(file.path)}
                      title="在 Finder 中显示"
                    >
                      <ExternalLink size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

interface CleanupHunterViewProps {
  insights: InsightsResponse;
  checkedPaths: Set<string>;
  readOnly: boolean;
  onToggleTarget: (target: CleanupTarget) => void;
  onBatchAddTargets: (targets: CleanupTarget[]) => void;
  onBatchRemovePaths: (paths: string[]) => void;
  onRevealFinder: (path: string) => void;
  onOpenInLens: (dirPath: string) => void;
  onOpenContextMenu: (e: React.MouseEvent, target: ContextMenuNodeTarget) => void;
}

export const CleanupHunterView: React.FC<CleanupHunterViewProps> = ({
  insights,
  checkedPaths,
  readOnly,
  onToggleTarget,
  onBatchAddTargets,
  onBatchRemovePaths,
  onRevealFinder,
  onOpenInLens,
  onOpenContextMenu,
}) => {
  const [ruleFilter, setRuleFilter] = useState<CleanupRuleKind | 'all'>('all');
  const [visibleLimit, setVisibleLimit] = useState(120);

  const ruleGroups = useMemo(() => {
    const counts = new Map<CleanupRuleKind, { count: number; bytes: number }>();
    for (const c of insights.cleanupCandidates) {
      const prev = counts.get(c.kind) || { count: 0, bytes: 0 };
      counts.set(c.kind, {
        count: prev.count + 1,
        bytes: prev.bytes + c.allocatedSize,
      });
    }
    return counts;
  }, [insights.cleanupCandidates]);

  const filtered = useMemo(() => {
    if (ruleFilter === 'all') return insights.cleanupCandidates;
    return insights.cleanupCandidates.filter((c) => c.kind === ruleFilter);
  }, [insights.cleanupCandidates, ruleFilter]);

  const totalBytes = useMemo(
    () => filtered.reduce((acc, c) => acc + c.allocatedSize, 0),
    [filtered]
  );

  const visibleSlice = useMemo(
    () => filtered.slice(0, visibleLimit),
    [filtered, visibleLimit]
  );

  const toTarget = (c: CleanupCandidate): CleanupTarget => ({
    path: c.path,
    name: c.name,
    isDir: true,
    allocatedSize: c.allocatedSize,
    cleanupKind: c.kind,
  });

  const allFilteredChecked = useMemo(
    () => filtered.length > 0 && filtered.every((c) => checkedPaths.has(c.path)),
    [filtered, checkedPaths]
  );

  return (
    <div className="insight-page">
      <div className="insight-toolbar-card">
        <div className="toolbar-heading">
          <div>
            <h2 className="insight-title">
              <Sparkles size={18} className="inline-sparkle" />
              开发构建缓存与隐藏废纸篓
            </h2>
            <p className="insight-subtitle">
              发现 {formatNumber(filtered.length)} 处可再生缓存与废纸篓残留，共占用{' '}
              <strong>{formatBytes(totalBytes)}</strong>
            </p>
          </div>

          {!readOnly && filtered.length > 0 && (
            <button
              type="button"
              className="batch-select-btn"
              onClick={() => {
                if (allFilteredChecked) {
                  onBatchRemovePaths(filtered.map((c) => c.path));
                } else {
                  onBatchAddTargets(filtered.map(toTarget));
                }
              }}
            >
              <CheckSquare size={15} />
              <span>
                {allFilteredChecked
                  ? `取消全选当前 ${formatNumber(filtered.length)} 项`
                  : `一键全部加入清理清单 (${formatNumber(filtered.length)} 项 · ${formatBytes(totalBytes)})`}
              </span>
            </button>
          )}
        </div>

        <div className="filter-pills-bar">
          <div className="pill-group">
            <button
              type="button"
              className={`filter-chip ${ruleFilter === 'all' ? 'active' : ''}`}
              onClick={() => {
                setRuleFilter('all');
                setVisibleLimit(120);
              }}
            >
              全部类别 ({formatNumber(insights.cleanupCandidates.length)})
            </button>
            {(Object.keys(CLEANUP_RULE_LABELS) as CleanupRuleKind[]).map((rk) => {
              const stat = ruleGroups.get(rk);
              if (!stat) return null;
              return (
                <button
                  key={rk}
                  type="button"
                  className={`filter-chip ${ruleFilter === rk ? 'active' : ''}`}
                  onClick={() => {
                    setRuleFilter(rk);
                    setVisibleLimit(120);
                  }}
                >
                  <span>{CLEANUP_RULE_LABELS[rk]}</span>
                  <span className="chip-sub-bytes">{formatBytes(stat.bytes, 0)}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="insight-table-card">
        {filtered.length === 0 ? (
          <div className="empty-insight-state">
            当前扫描路径非常干净，未发现开发依赖缓存或废纸篓残留
          </div>
        ) : (
          <div className="insight-rows-list">
            {visibleSlice.map((cand) => {
              const isChecked = checkedPaths.has(cand.path);
              const isTrash = cand.kind === 'trash';
              return (
                <div
                  key={cand.path}
                  className={`insight-item-row ${isChecked ? 'checked' : ''}`}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenContextMenu(e, {
                      name: cand.name,
                      path: cand.path,
                      isDir: true,
                      allocatedSize: cand.allocatedSize,
                      cleanupKind: cand.kind,
                    });
                  }}
                >
                  {!readOnly && (
                    <button
                      type="button"
                      className={`row-check-box ${isChecked ? 'checked' : ''}`}
                      onClick={() => onToggleTarget(toTarget(cand))}
                    >
                      {isChecked && <Check size={11} strokeWidth={3} />}
                    </button>
                  )}

                  <span
                    className="insight-item-icon"
                    style={{ color: isTrash ? '#fb7185' : '#2dd4bf' }}
                  >
                    <Folder size={18} />
                  </span>

                  <div className="insight-item-main">
                    <div className="insight-item-name-row">
                      <span className="insight-item-name">{cand.path}</span>
                      <span className={`rule-kind-badge ${isTrash ? 'trash' : ''}`}>
                        {CLEANUP_RULE_LABELS[cand.kind]}
                      </span>
                    </div>
                    <div className="insight-item-reason">
                      {cand.reason} · 共 {formatNumber(cand.fileCount)} 个文件
                    </div>
                  </div>

                  <div className="insight-item-stats">
                    <span className="insight-item-size">{formatBytes(cand.allocatedSize)}</span>
                    <span className="insight-item-time">{formatRelativeTime(cand.modTime)}</span>
                  </div>

                  <div className="insight-item-actions">
                    <button
                      type="button"
                      className="mini-action-btn"
                      onClick={() => onOpenInLens(cand.path)}
                    >
                      <Compass size={14} />
                      <span>透视内部</span>
                    </button>
                    <button
                      type="button"
                      className="mini-action-btn"
                      onClick={() => onRevealFinder(cand.path)}
                      title="在 Finder 中显示"
                    >
                      <ExternalLink size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
            {filtered.length > visibleLimit && (
              <button
                type="button"
                className="custom-folder-btn"
                onClick={() => setVisibleLimit((l) => l + 150)}
              >
                继续展开更多（已显示前 {formatNumber(visibleSlice.length)} /{' '}
                {formatNumber(filtered.length)} 项）
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

interface SpectrumViewProps {
  insights: InsightsResponse;
  checkedPaths: Set<string>;
  readOnly: boolean;
  onToggleTarget: (target: CleanupTarget) => void;
  onJumpToNode: (node: NodeView) => void;
  onRevealFinder: (path: string) => void;
  onOpenContextMenu: (e: React.MouseEvent, target: ContextMenuNodeTarget) => void;
}

export const SpectrumView: React.FC<SpectrumViewProps> = ({
  insights,
  checkedPaths,
  readOnly,
  onToggleTarget,
  onJumpToNode,
  onRevealFinder,
  onOpenContextMenu,
}) => {
  const [selectedCat, setSelectedCat] = useState<Category>(
    insights.categories[0]?.category || 'video'
  );
  const [topItems, setTopItems] = useState<NodeView[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .search({
        root: insights.rootPath,
        category: selectedCat,
        type: 'file',
      })
      .then((list) => {
        if (!cancelled) setTopItems(list.slice(0, 50));
      })
      .catch(() => {
        if (!cancelled) setTopItems([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [insights.rootPath, selectedCat]);

  return (
    <div className="insight-page">
      <div className="insight-toolbar-card">
        <div className="toolbar-heading">
          <div>
            <h2 className="insight-title">全盘文件类型光谱</h2>
            <p className="insight-subtitle">
              已分析 {formatNumber(insights.totalFiles)} 个文件、{formatNumber(insights.totalDirs)}{' '}
              个目录，总物理占用 <strong>{formatBytes(insights.totalAllocated)}</strong>
            </p>
          </div>
        </div>

        <div className="full-spectrum-ribbon">
          {insights.categories.map((c) => {
            const pct = c.ratio * 100;
            if (pct < 0.3) return null;
            const pal = CATEGORY_META[c.category] || CATEGORY_META.other;
            return (
              <div
                key={c.category}
                className={`ribbon-segment ${selectedCat === c.category ? 'focused' : ''}`}
                style={{
                  width: `${pct}%`,
                  backgroundColor: pal.solid,
                }}
                onClick={() => setSelectedCat(c.category)}
                title={`${c.label}: ${formatBytes(c.allocatedSize)} (${pct.toFixed(1)}%)`}
              />
            );
          })}
        </div>

        <div className="spectrum-cards-grid">
          {insights.categories.map((c) => {
            const pal = CATEGORY_META[c.category] || CATEGORY_META.other;
            const active = selectedCat === c.category;
            return (
              <button
                key={c.category}
                type="button"
                className={`spectrum-cat-card ${active ? 'active' : ''}`}
                onClick={() => setSelectedCat(c.category)}
              >
                <div className="cat-card-top">
                  <span className="cat-color-orb" style={{ backgroundColor: pal.solid }} />
                  <span className="cat-pct-text">{(c.ratio * 100).toFixed(1)}%</span>
                </div>
                <div className="cat-card-label">{c.label}</div>
                <div className="cat-card-bytes">{formatBytes(c.allocatedSize)}</div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="insight-table-card">
        <div className="sub-table-header">
          <span>「{CATEGORY_META[selectedCat].label}」排名前列的文件</span>
        </div>
        {loading ? (
          <div className="empty-insight-state">正在检索该类别最大文件…</div>
        ) : topItems.length === 0 ? (
          <div className="empty-insight-state">该类别下暂无文件</div>
        ) : (
          <div className="insight-rows-list">
            {topItems.map((item) => {
              const isChecked = checkedPaths.has(item.path);
              return (
                <div
                  key={item.path}
                  className={`insight-item-row ${isChecked ? 'checked' : ''}`}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenContextMenu(e, {
                      name: item.name,
                      path: item.path,
                      isDir: item.isDir,
                      allocatedSize: item.allocatedSize,
                      cleanupKind: item.cleanupKind,
                    });
                  }}
                >
                  {!readOnly && (
                    <button
                      type="button"
                      className={`row-check-box ${isChecked ? 'checked' : ''}`}
                      onClick={() =>
                        onToggleTarget({
                          path: item.path,
                          name: item.name,
                          isDir: item.isDir,
                          allocatedSize: item.allocatedSize,
                          cleanupKind: item.cleanupKind,
                        })
                      }
                    >
                      {isChecked && <Check size={11} strokeWidth={3} />}
                    </button>
                  )}
                  <span
                    className="insight-item-icon"
                    style={{ color: CATEGORY_META[item.category].solid }}
                  >
                    <File size={16} />
                  </span>
                  <div className="insight-item-main">
                    <div className="insight-item-name">{item.name}</div>
                    <div className="insight-item-path">{item.path}</div>
                  </div>
                  <div className="insight-item-stats">
                    <span className="insight-item-size">{formatBytes(item.allocatedSize)}</span>
                    <span className="insight-item-time">{formatRelativeTime(item.modTime)}</span>
                  </div>
                  <div className="insight-item-actions">
                    <button
                      type="button"
                      className="mini-action-btn"
                      onClick={() => onJumpToNode(item)}
                    >
                      <Compass size={14} />
                      <span>定位透镜</span>
                    </button>
                    <button
                      type="button"
                      className="mini-action-btn"
                      onClick={() => onRevealFinder(item.path)}
                    >
                      <ExternalLink size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
