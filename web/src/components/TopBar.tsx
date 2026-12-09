import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Cloud,
  Disc,
  FolderOpen,
  HardDrive,
  Home,
  Laptop,
  Moon,
  RefreshCw,
  Search,
  Sun,
} from 'lucide-react';
import type { Volume, VolumeKind } from '../types/api';
import { formatBytes, VOLUME_KIND_LABELS } from '../utils/format';

export type MainTab = 'lens' | 'large' | 'cleanup' | 'spectrum';

interface TopBarProps {
  volumes: Volume[];
  activeRoot: string;
  activeTab: MainTab;
  theme: 'dark' | 'light';
  isScanning: boolean;
  hasSessionData: boolean;
  cleanupPotentialBytes: number;
  readOnly: boolean;
  onSelectVolume: (mountPoint: string) => void;
  onOpenCustomPath: () => void;
  onRescan: () => void;
  onChangeTab: (tab: MainTab) => void;
  onOpenSearch: () => void;
  onToggleTheme: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  volumes,
  activeRoot,
  activeTab,
  theme,
  isScanning,
  hasSessionData,
  cleanupPotentialBytes,
  readOnly,
  onSelectVolume,
  onOpenCustomPath,
  onRescan,
  onChangeTab,
  onOpenSearch,
  onToggleTheme,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [showVirtual, setShowVirtual] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDocClick);
    return () => document.removeEventListener('pointerdown', onDocClick);
  }, []);

  const currentVol = volumes.find((v) => v.mountPoint === activeRoot);
  const primaryVolumes = volumes.filter((v) => v.kind !== 'virtual');
  const virtualVolumes = volumes.filter((v) => v.kind === 'virtual');

  const displayTitle = currentVol
    ? currentVol.name
    : activeRoot
      ? activeRoot.split('/').filter(Boolean).pop() || activeRoot
      : '选择磁盘或目录';

  return (
    <header className="topbar-glass">
      <div className="topbar-left">
        <div className="brand-mark">
          <span className="brand-orb" />
          <span className="brand-text">DiskLens</span>
          {readOnly && <span className="readonly-pill">只读</span>}
        </div>

        <div ref={dropdownRef} className="volume-picker-wrap">
          <button
            type="button"
            className={`volume-trigger-btn ${menuOpen ? 'active' : ''}`}
            onClick={() => setMenuOpen((v) => !v)}
          >
            {renderVolumeIcon(currentVol?.kind)}
            <div className="vol-trigger-meta">
              <span className="vol-trigger-name">{displayTitle}</span>
              {currentVol && (
                <span
                  className={`vol-trigger-cap ${
                    currentVol.usedPercent >= 85 ? 'danger' : ''
                  }`}
                >
                  剩 {formatBytes(currentVol.freeBytes)} ({currentVol.usedPercent.toFixed(0)}%)
                </span>
              )}
            </div>
            <ChevronDown size={14} className="vol-chevron" />
          </button>

          {menuOpen && (
            <div className="volume-popover-menu">
              <div className="popover-section-label">存储卷与位置</div>
              <div className="volume-cards-list">
                {primaryVolumes.map((vol) => {
                  const isActive = vol.mountPoint === activeRoot;
                  const highUsage = vol.usedPercent >= 85;
                  return (
                    <button
                      key={vol.id}
                      type="button"
                      className={`vol-menu-card ${isActive ? 'selected' : ''}`}
                      onClick={() => {
                        setMenuOpen(false);
                        onSelectVolume(vol.mountPoint);
                      }}
                    >
                      <div className="vol-card-top">
                        <div className="vol-card-title-row">
                          {renderVolumeIcon(vol.kind)}
                          <span className="vol-card-name">{vol.name}</span>
                          <span className={`vol-kind-tag kind-${vol.kind}`}>
                            {VOLUME_KIND_LABELS[vol.kind]}
                          </span>
                          {vol.hasCache && <span className="vol-cached-dot" title="已缓存扫描树" />}
                        </div>
                        <span className="vol-fs-badge">{vol.fsType.toUpperCase()}</span>
                      </div>

                      <div className="vol-bar-track">
                        <div
                          className={`vol-bar-fill ${highUsage ? 'high' : ''}`}
                          style={{ width: `${Math.min(100, Math.max(2, vol.usedPercent))}%` }}
                        />
                      </div>

                      <div className="vol-card-foot">
                        <span>
                          已用 {formatBytes(vol.usedBytes)} / {formatBytes(vol.totalBytes)}
                        </span>
                        <span className={highUsage ? 'free-warn' : ''}>
                          可用 {formatBytes(vol.freeBytes)}
                        </span>
                      </div>
                    </button>
                  );
                })}

                {virtualVolumes.length > 0 && (
                  <div className="virtual-mounts-block">
                    <button
                      type="button"
                      className="virtual-toggle-btn"
                      onClick={() => setShowVirtual((s) => !s)}
                    >
                      <span>系统挂载映像与模拟器卷 ({virtualVolumes.length})</span>
                      <ChevronDown
                        size={13}
                        style={{ transform: showVirtual ? 'rotate(180deg)' : 'none' }}
                      />
                    </button>
                    {showVirtual &&
                      virtualVolumes.map((vol) => (
                        <button
                          key={vol.id}
                          type="button"
                          className={`vol-menu-card compact ${
                            vol.mountPoint === activeRoot ? 'selected' : ''
                          }`}
                          onClick={() => {
                            setMenuOpen(false);
                            onSelectVolume(vol.mountPoint);
                          }}
                        >
                          <div className="vol-card-title-row">
                            <Disc size={14} />
                            <span className="vol-card-name">{vol.name}</span>
                          </div>
                          <div className="vol-card-foot">
                            <span>{formatBytes(vol.usedBytes)}</span>
                            <span>{vol.fsType}</span>
                          </div>
                        </button>
                      ))}
                  </div>
                )}
              </div>

              <div className="popover-footer-actions">
                <button
                  type="button"
                  className="custom-folder-btn"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenCustomPath();
                  }}
                >
                  <FolderOpen size={14} />
                  <span>浏览扫描自定义子目录…</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          className="icon-action-btn"
          onClick={onRescan}
          disabled={!activeRoot || isScanning}
          title="重新扫描当前路径"
        >
          <RefreshCw size={15} className={isScanning ? 'spin' : ''} />
          <span className="btn-inline-label">重扫</span>
        </button>
      </div>

      <nav className="topbar-tabs" aria-label="功能视图">
        <button
          type="button"
          className={`seg-tab ${activeTab === 'lens' ? 'active' : ''}`}
          onClick={() => onChangeTab('lens')}
        >
          空间透镜
        </button>
        <button
          type="button"
          className={`seg-tab ${activeTab === 'large' ? 'active' : ''}`}
          onClick={() => onChangeTab('large')}
          disabled={!hasSessionData}
        >
          大文件与冷数据
        </button>
        <button
          type="button"
          className={`seg-tab ${activeTab === 'cleanup' ? 'active' : ''}`}
          onClick={() => onChangeTab('cleanup')}
          disabled={!hasSessionData}
        >
          <span>缓存与废纸篓</span>
          {cleanupPotentialBytes > 0 && (
            <span className="tab-metric-pill">{formatBytes(cleanupPotentialBytes, 0)}</span>
          )}
        </button>
        <button
          type="button"
          className={`seg-tab ${activeTab === 'spectrum' ? 'active' : ''}`}
          onClick={() => onChangeTab('spectrum')}
          disabled={!hasSessionData}
        >
          类型光谱
        </button>
      </nav>

      <div className="topbar-right">
        <button
          type="button"
          className="search-trigger-pill"
          onClick={onOpenSearch}
          disabled={!hasSessionData}
          title="全局检索文件与文件夹 (⌘K)"
        >
          <Search size={14} />
          <span>搜索文件…</span>
          <kbd>⌘K</kbd>
        </button>

        <button
          type="button"
          className="icon-only-btn"
          onClick={onToggleTheme}
          title={theme === 'dark' ? '切换至明亮外观' : '切换至深空外观'}
        >
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </div>
    </header>
  );
};

function renderVolumeIcon(kind?: VolumeKind) {
  switch (kind) {
    case 'external':
      return <HardDrive size={15} className="vol-icon external" />;
    case 'builtin':
      return <Laptop size={15} className="vol-icon builtin" />;
    case 'home':
      return <Home size={15} className="vol-icon home" />;
    case 'network':
      return <Cloud size={15} className="vol-icon network" />;
    default:
      return <HardDrive size={15} className="vol-icon" />;
  }
}
