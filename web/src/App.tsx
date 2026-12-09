import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  CircleDot,
  Cloud,
  CornerLeftUp,
  FolderOpen,
  HardDrive,
  Home,
  Laptop,
  LayoutGrid,
  PieChart,
  Play,
} from 'lucide-react';
import { api, setSessionToken } from './api/client';
import { BubbleLensCanvas } from './components/BubbleLensCanvas';
import { CleanupDock } from './components/CleanupDock';
import { DirectorySidebar } from './components/DirectorySidebar';
import {
  CleanupHunterView,
  LargeFilesView,
  SpectrumView,
} from './components/InsightsViews';
import { InspectorPanel } from './components/InspectorPanel';
import {
  CustomPathModal,
  ScanProgressOverlay,
  SearchModal,
} from './components/ModalsAndOverlays';
import { SunburstView } from './components/SunburstView';
import { TopBar, type MainTab } from './components/TopBar';
import { TreemapView } from './components/TreemapView';
import type {
  CleanupTarget,
  InsightsResponse,
  NodeView,
  ScanProgress,
  TreeQueryResponse,
  Volume,
} from './types/api';
import {
  computeEffectiveCleanupTargets,
  formatBytes,
  VOLUME_KIND_LABELS,
} from './utils/format';

type LensVisualMode = 'bubble' | 'sunburst' | 'treemap';

interface ToastBanner {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [readOnly, setReadOnly] = useState(false);
  const [volumes, setVolumes] = useState<Volume[]>([]);

  const [activeRoot, setActiveRoot] = useState<string>('');
  const [currentSubPath, setCurrentSubPath] = useState<string>('');
  const [activeTab, setActiveTab] = useState<MainTab>('lens');
  const [visualMode, setVisualMode] = useState<LensVisualMode>('bubble');

  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [treeData, setTreeData] = useState<TreeQueryResponse | null>(null);
  const [insights, setInsights] = useState<InsightsResponse | null>(null);

  const [hoveredNode, setHoveredNode] = useState<NodeView | null>(null);
  const [selectedNode, setSelectedNode] = useState<NodeView | null>(null);
  const [cleanupMap, setCleanupMap] = useState<Map<string, CleanupTarget>>(new Map());
  const [cleanupBusy, setCleanupBusy] = useState(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [customBrowseOpen, setCustomBrowseOpen] = useState(false);
  const [toast, setToast] = useState<ToastBanner | null>(null);

  const activeRootRef = useRef(activeRoot);
  activeRootRef.current = activeRoot;

  const pushToast = useCallback((kind: ToastBanner['kind'], text: string) => {
    const id = Date.now();
    setToast({ id, kind, text });
    setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
    }, 3800);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const loadReadyRootData = useCallback(
    async (rootPath: string, targetSubPath = '') => {
      try {
        const [treeRes, insRes, volsRes] = await Promise.all([
          api.getTree(rootPath, targetSubPath || rootPath, 2),
          api.getInsights(rootPath),
          api.getVolumes(),
        ]);
        setActiveRoot(treeRes.rootPath);
        setCurrentSubPath(treeRes.current.path);
        setTreeData(treeRes);
        setInsights(insRes);
        setVolumes(volsRes);
        setSelectedNode(null);
        setHoveredNode(null);
      } catch (err) {
        pushToast('error', (err as Error).message);
      }
    },
    [pushToast]
  );

  // 初始化会话令牌、磁盘卷列表与实时扫描 SSE 事件流
  useEffect(() => {
    let unsubSSE: (() => void) | null = null;

    const bootstrap = async () => {
      try {
        const sess = await api.getSession();
        setSessionToken(sess.token);
        setReadOnly(sess.readOnly);

        const vols = await api.getVolumes();
        setVolumes(vols);

        if (sess.activeScan && sess.activeScan.status === 'running') {
          setActiveRoot(sess.activeScan.rootPath);
          setScanProgress(sess.activeScan);
        } else if (sess.cachedRoots.length > 0) {
          await loadReadyRootData(sess.cachedRoots[0]);
        } else if (sess.initialPath) {
          setActiveRoot(sess.initialPath);
        }

        unsubSSE = api.subscribeScanEvents((prog) => {
          setScanProgress(prog);
          if (prog.status === 'completed') {
            setScanProgress(null);
            loadReadyRootData(prog.rootPath);
          } else if (prog.status === 'cancelled') {
            setScanProgress(null);
            pushToast('info', '已取消磁盘扫描');
          } else if (prog.status === 'failed') {
            setScanProgress(null);
            pushToast('error', prog.errorMessage || '扫描失败');
          }
        });
      } catch (err) {
        pushToast('error', `连接本地服务失败: ${(err as Error).message}`);
      }
    };

    bootstrap();
    return () => {
      if (unsubSSE) unsubSSE();
    };
  }, [loadReadyRootData, pushToast]);

  const triggerScan = useCallback(
    async (targetRoot: string, force = false) => {
      try {
        setActiveRoot(targetRoot);
        setActiveTab('lens');
        const res = await api.startScan(targetRoot, force);
        if (res.cached) {
          setScanProgress(null);
          await loadReadyRootData(res.progress.rootPath);
        } else {
          setScanProgress(res.progress);
        }
      } catch (err) {
        pushToast('error', (err as Error).message);
      }
    },
    [loadReadyRootData, pushToast]
  );

  const navigateDirectory = useCallback(
    async (dirPath: string) => {
      if (!activeRoot) return;
      try {
        const res = await api.getTree(activeRoot, dirPath, 2);
        setTreeData(res);
        setCurrentSubPath(res.current.path);
        setSelectedNode(null);
        setHoveredNode(null);
      } catch (err) {
        pushToast('error', (err as Error).message);
      }
    },
    [activeRoot, pushToast]
  );

  const canGoUp = Boolean(
    treeData && treeData.breadcrumbs.length > 1 && currentSubPath !== activeRoot
  );

  const goUpDirectory = useCallback(() => {
    if (!treeData || treeData.breadcrumbs.length < 2) return;
    const parentCrumb = treeData.breadcrumbs[treeData.breadcrumbs.length - 2];
    navigateDirectory(parentCrumb.path);
  }, [treeData, navigateDirectory]);

  // 全局桌面级键盘快捷键：⌘K 搜索，Backspace / Esc 返回上一级目录
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA';

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (treeData) setSearchOpen((o) => !o);
        return;
      }

      if (inInput) return;

      if (e.key === 'Escape') {
        if (searchOpen) {
          setSearchOpen(false);
        } else if (customBrowseOpen) {
          setCustomBrowseOpen(false);
        } else if (selectedNode) {
          setSelectedNode(null);
        }
        return;
      }

      if (e.key === 'Backspace' && !searchOpen && !customBrowseOpen && activeTab === 'lens') {
        if (canGoUp) {
          e.preventDefault();
          goUpDirectory();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, canGoUp, customBrowseOpen, goUpDirectory, searchOpen, selectedNode, treeData]);

  const checkedPathsSet = useMemo(() => new Set(cleanupMap.keys()), [cleanupMap]);

  const toggleCleanupTarget = useCallback((target: CleanupTarget) => {
    setCleanupMap((prev) => {
      const next = new Map(prev);
      if (next.has(target.path)) {
        next.delete(target.path);
      } else {
        next.set(target.path, target);
      }
      return next;
    });
  }, []);

  const toggleNodeCheck = useCallback(
    (node: NodeView) => {
      if (readOnly || node.isSynthetic) return;
      toggleCleanupTarget({
        path: node.path,
        name: node.name,
        isDir: node.isDir,
        allocatedSize: node.allocatedSize,
        cleanupKind: node.cleanupKind,
      });
    },
    [readOnly, toggleCleanupTarget]
  );

  const batchAddCleanupTargets = useCallback((targets: CleanupTarget[]) => {
    setCleanupMap((prev) => {
      const next = new Map(prev);
      for (const t of targets) {
        next.set(t.path, t);
      }
      return next;
    });
  }, []);

  const batchRemoveCleanupPaths = useCallback((paths: string[]) => {
    setCleanupMap((prev) => {
      const next = new Map(prev);
      for (const p of paths) {
        next.delete(p);
      }
      return next;
    });
  }, []);

  const handleExecuteCleanup = async (mode: 'trash' | 'permanent') => {
    if (!activeRoot || cleanupMap.size === 0) return;
    setCleanupBusy(true);
    try {
      const { effective } = computeEffectiveCleanupTargets(cleanupMap);
      const sizeByPath = new Map(effective.map((t) => [t.path, t.allocatedSize]));
      const paths = effective.map((t) => t.path);

      const res = await api.cleanup({
        rootPath: activeRoot,
        paths,
        mode,
        confirmPermanent: mode === 'permanent',
      });

      const succeededList = Array.isArray(res.succeeded) ? res.succeeded : [];
      const failedList = Array.isArray(res.failed) ? res.failed : [];

      const localEstimatedFreed = succeededList.reduce(
        (acc, p) => acc + (sizeByPath.get(p) || 0),
        0
      );
      const effectiveFreed = res.freedBytes > 0 ? res.freedBytes : localEstimatedFreed;

      // 从清理篮移除已成功处理的项目及其被折叠的子项勾选，保留失败项供检视
      const succeededDirs = succeededList.map((p) => (p === '/' ? '/' : p + '/'));
      const succeededSet = new Set(succeededList);
      setCleanupMap((prev) => {
        const next = new Map(prev);
        for (const k of Array.from(next.keys())) {
          if (succeededSet.has(k) || succeededDirs.some((pre) => k.startsWith(pre))) {
            next.delete(k);
          }
        }
        return next;
      });

      let safeSubPath = currentSubPath;
      if (
        succeededSet.has(safeSubPath) ||
        succeededDirs.some((pre) => safeSubPath.startsWith(pre))
      ) {
        safeSubPath = activeRoot;
      }

      // 若后端恰好在后台重扫中尚未落库，仅刷新磁盘剩余空间而不触发未扫描 404 提示
      const volsRes = await api.getVolumes().catch(() => null);
      if (volsRes) setVolumes(volsRes);
      if (scanProgress?.status !== 'running' && succeededList.length > 0) {
        await loadReadyRootData(activeRoot, safeSubPath);
      }

      if (failedList.length > 0) {
        pushToast(
          'error',
          `已清理 ${succeededList.length} 项 (${formatBytes(effectiveFreed)})，${failedList.length} 项失败：${failedList[0].error}`
        );
      } else {
        const verb = mode === 'permanent' ? '已永久删除' : '已安全移入废纸篓';
        pushToast(
          'success',
          `${verb} ${succeededList.length} 个项目，释放统计 ${formatBytes(effectiveFreed)}`
        );
      }
    } catch (err) {
      pushToast('error', (err as Error).message);
    } finally {
      setCleanupBusy(false);
    }
  };

  const handleReveal = async (path: string) => {
    try {
      await api.revealInFinder(path);
    } catch (err) {
      pushToast('error', (err as Error).message);
    }
  };

  const handleOpenTerminal = async (path: string) => {
    try {
      await api.openInTerminal(path);
    } catch (err) {
      pushToast('error', (err as Error).message);
    }
  };

  const jumpToPathParentInLens = async (targetPath: string, isDir = false) => {
    setActiveTab('lens');
    if (isDir) {
      await navigateDirectory(targetPath);
    } else {
      const idx = targetPath.lastIndexOf('/');
      const parent = idx > 0 ? targetPath.slice(0, idx) : '/';
      await navigateDirectory(parent);
    }
  };

  const cleanupPotentialBytes = useMemo(() => {
    if (!insights) return 0;
    return insights.cleanupCandidates.reduce((s, c) => s + c.allocatedSize, 0);
  }, [insights]);

  const inspectorTarget: NodeView | null = useMemo(() => {
    if (!treeData) return null;
    return selectedNode || hoveredNode || treeData.current;
  }, [hoveredNode, selectedNode, treeData]);

  const isScanning = scanProgress?.status === 'running';

  return (
    <div className="app-shell">
      <TopBar
        volumes={volumes}
        activeRoot={activeRoot}
        activeTab={activeTab}
        theme={theme}
        isScanning={Boolean(isScanning)}
        hasSessionData={Boolean(treeData)}
        cleanupPotentialBytes={cleanupPotentialBytes}
        readOnly={readOnly}
        onSelectVolume={(mp) => triggerScan(mp, false)}
        onOpenCustomPath={() => setCustomBrowseOpen(true)}
        onRescan={() => activeRoot && triggerScan(activeRoot, true)}
        onChangeTab={setActiveTab}
        onOpenSearch={() => setSearchOpen(true)}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      />

      {/* 尚未启动任何磁盘扫描时的磁盘工作台选择界面 */}
      {!treeData && !isScanning && (
        <main className="launchpad-main">
          <div className="launchpad-hero">
            <h1>选择要透视的磁盘或目录</h1>
            <p>支持外置移动硬盘、NVMe 阵列、内置 APFS 容器以及任意自定义子目录极速扫描</p>
          </div>

          <div className="launchpad-grid">
            {volumes
              .filter((v) => v.kind !== 'virtual')
              .map((vol) => {
                const high = vol.usedPercent >= 85;
                return (
                  <button
                    key={vol.id}
                    type="button"
                    className={`launchpad-vol-card ${
                      vol.kind === 'external' ? 'featured-external' : ''
                    }`}
                    onClick={() => triggerScan(vol.mountPoint, false)}
                  >
                    <div className="lp-card-head">
                      <div className="lp-icon-box">
                        {vol.kind === 'external' ? (
                          <HardDrive size={22} />
                        ) : vol.kind === 'builtin' ? (
                          <Laptop size={22} />
                        ) : vol.kind === 'home' ? (
                          <Home size={22} />
                        ) : (
                          <Cloud size={22} />
                        )}
                      </div>
                      <div className="lp-badges">
                        <span className={`vol-kind-tag kind-${vol.kind}`}>
                          {VOLUME_KIND_LABELS[vol.kind]}
                        </span>
                        <span className="lp-fs">{vol.fsType.toUpperCase()}</span>
                      </div>
                    </div>

                    <div className="lp-vol-name">{vol.name}</div>
                    <div className="lp-mount-path">{vol.mountPoint}</div>

                    <div className="lp-meter-track">
                      <div
                        className={`lp-meter-fill ${high ? 'high' : ''}`}
                        style={{ width: `${Math.min(100, Math.max(2, vol.usedPercent))}%` }}
                      />
                    </div>

                    <div className="lp-capacity-row">
                      <span>
                        已用 <strong>{formatBytes(vol.usedBytes)}</strong> /{' '}
                        {formatBytes(vol.totalBytes)}
                      </span>
                      <span className={high ? 'lp-warn-text' : 'lp-free-text'}>
                        剩 {formatBytes(vol.freeBytes)}
                      </span>
                    </div>

                    <div className="lp-start-cta">
                      <Play size={13} fill="currentColor" />
                      <span>{vol.hasCache ? '打开已缓存空间透镜' : '开始构建空间透镜'}</span>
                    </div>
                  </button>
                );
              })}

            <button
              type="button"
              className="launchpad-vol-card custom-card"
              onClick={() => setCustomBrowseOpen(true)}
            >
              <div className="lp-card-head">
                <div className="lp-icon-box">
                  <FolderOpen size={22} />
                </div>
              </div>
              <div className="lp-vol-name">指定任意子文件夹</div>
              <div className="lp-mount-path">局部快速透视特定项目目录或外置盘子分区</div>
              <div className="lp-start-cta">
                <FolderOpen size={14} />
                <span>浏览并选择目录…</span>
              </div>
            </button>
          </div>
        </main>
      )}

      {/* 空间透镜三栏协同工作台 */}
      {treeData && activeTab === 'lens' && (
        <div className="lens-workspace">
          <div className="lens-subheader">
            <div className="breadcrumb-bar">
              <button
                type="button"
                className="up-level-btn"
                disabled={!canGoUp}
                onClick={goUpDirectory}
                title="返回上级目录 (Backspace)"
              >
                <CornerLeftUp size={14} />
                <span>上级</span>
              </button>

              <div className="crumbs-scroll">
                {treeData.breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === treeData.breadcrumbs.length - 1;
                  return (
                    <React.Fragment key={crumb.path}>
                      {idx > 0 && <ChevronRight size={13} className="crumb-sep" />}
                      <button
                        type="button"
                        className={`crumb-pill ${isLast ? 'current' : ''}`}
                        onClick={() => !isLast && navigateDirectory(crumb.path)}
                      >
                        <span className="crumb-name">{crumb.name}</span>
                        <span className="crumb-size">{formatBytes(crumb.allocatedSize)}</span>
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>
            </div>

            <div className="visual-mode-switcher" role="group" aria-label="可视化图表模式">
              <button
                type="button"
                className={`vmode-btn ${visualMode === 'bubble' ? 'active' : ''}`}
                onClick={() => setVisualMode('bubble')}
              >
                <CircleDot size={14} />
                <span>气泡透镜</span>
              </button>
              <button
                type="button"
                className={`vmode-btn ${visualMode === 'sunburst' ? 'active' : ''}`}
                onClick={() => setVisualMode('sunburst')}
              >
                <PieChart size={14} />
                <span>旭日环图</span>
              </button>
              <button
                type="button"
                className={`vmode-btn ${visualMode === 'treemap' ? 'active' : ''}`}
                onClick={() => setVisualMode('treemap')}
              >
                <LayoutGrid size={14} />
                <span>矩形树图</span>
              </button>
            </div>
          </div>

          <div className="lens-three-columns">
            <DirectorySidebar
              currentDir={treeData.current}
              items={treeData.items}
              hoveredPath={hoveredNode?.path || null}
              selectedPath={selectedNode?.path || null}
              checkedPaths={checkedPathsSet}
              readOnly={readOnly}
              onHoverNode={setHoveredNode}
              onSelectNode={setSelectedNode}
              onDrillDown={(node) => navigateDirectory(node.path)}
              onToggleCheck={toggleNodeCheck}
              onRevealFinder={handleReveal}
            />

            <section className="lens-center-stage">
              {visualMode === 'bubble' && (
                <BubbleLensCanvas
                  currentDir={treeData.current}
                  items={treeData.items}
                  theme={theme}
                  hoveredPath={hoveredNode?.path || null}
                  selectedPath={selectedNode?.path || null}
                  checkedPaths={checkedPathsSet}
                  canGoUp={canGoUp}
                  onHoverNode={setHoveredNode}
                  onSelectNode={setSelectedNode}
                  onDrillDown={(node) => navigateDirectory(node.path)}
                  onGoUp={goUpDirectory}
                  onToggleCheck={toggleNodeCheck}
                />
              )}

              {visualMode === 'sunburst' && (
                <SunburstView
                  currentDir={treeData.current}
                  items={treeData.items}
                  hoveredPath={hoveredNode?.path || null}
                  checkedPaths={checkedPathsSet}
                  canGoUp={canGoUp}
                  onHoverNode={setHoveredNode}
                  onSelectNode={setSelectedNode}
                  onDrillDown={(node) => navigateDirectory(node.path)}
                  onGoUp={goUpDirectory}
                  onToggleCheck={toggleNodeCheck}
                />
              )}

              {visualMode === 'treemap' && (
                <TreemapView
                  items={treeData.items}
                  hoveredPath={hoveredNode?.path || null}
                  selectedPath={selectedNode?.path || null}
                  checkedPaths={checkedPathsSet}
                  onHoverNode={setHoveredNode}
                  onSelectNode={setSelectedNode}
                  onDrillDown={(node) => navigateDirectory(node.path)}
                  onToggleCheck={toggleNodeCheck}
                />
              )}
            </section>

            {inspectorTarget && (
              <InspectorPanel
                target={inspectorTarget}
                isChecked={checkedPathsSet.has(inspectorTarget.path)}
                readOnly={readOnly}
                onToggleCheck={toggleNodeCheck}
                onRevealFinder={handleReveal}
                onOpenTerminal={handleOpenTerminal}
                onDrillDown={(node) => navigateDirectory(node.path)}
              />
            )}
          </div>
        </div>
      )}

      {/* 三大空间洞察专题页 */}
      {insights && activeTab === 'large' && (
        <LargeFilesView
          insights={insights}
          checkedPaths={checkedPathsSet}
          readOnly={readOnly}
          onToggleTarget={toggleCleanupTarget}
          onBatchAddTargets={batchAddCleanupTargets}
          onBatchRemovePaths={batchRemoveCleanupPaths}
          onRevealFinder={handleReveal}
          onJumpToParentLens={(p) => jumpToPathParentInLens(p, false)}
        />
      )}

      {insights && activeTab === 'cleanup' && (
        <CleanupHunterView
          insights={insights}
          checkedPaths={checkedPathsSet}
          readOnly={readOnly}
          onToggleTarget={toggleCleanupTarget}
          onBatchAddTargets={batchAddCleanupTargets}
          onBatchRemovePaths={batchRemoveCleanupPaths}
          onRevealFinder={handleReveal}
          onOpenInLens={(dirPath) => jumpToPathParentInLens(dirPath, true)}
        />
      )}

      {insights && activeTab === 'spectrum' && (
        <SpectrumView
          insights={insights}
          checkedPaths={checkedPathsSet}
          readOnly={readOnly}
          onToggleTarget={toggleCleanupTarget}
          onJumpToNode={(node) => jumpToPathParentInLens(node.path, node.isDir)}
          onRevealFinder={handleReveal}
        />
      )}

      {/* 底部悬浮安全清理舱 */}
      {!readOnly && (
        <CleanupDock
          targetsMap={cleanupMap}
          busy={cleanupBusy}
          onRemoveItem={(path) => {
            setCleanupMap((prev) => {
              const next = new Map(prev);
              next.delete(path);
              return next;
            });
          }}
          onClearAll={() => setCleanupMap(new Map())}
          onExecuteCleanup={handleExecuteCleanup}
        />
      )}

      {/* 实时扫描遥测浮层 */}
      {isScanning && scanProgress && (
        <ScanProgressOverlay
          progress={scanProgress}
          onCancel={() => api.cancelScan()}
        />
      )}

      {/* ⌘K 全局极速检索面板 */}
      {searchOpen && activeRoot && (
        <SearchModal
          rootPath={activeRoot}
          onClose={() => setSearchOpen(false)}
          onSelectResult={(node) => jumpToPathParentInLens(node.path, node.isDir)}
        />
      )}

      {/* 自定义目录浏览选择器 */}
      {customBrowseOpen && (
        <CustomPathModal
          initialPath={activeRoot || '/Volumes'}
          onClose={() => setCustomBrowseOpen(false)}
          onConfirmScan={(chosen) => triggerScan(chosen, false)}
        />
      )}

      {/* 顶部轻量通知胶囊 */}
      {toast && (
        <div className={`toast-capsule toast-${toast.kind}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
};
