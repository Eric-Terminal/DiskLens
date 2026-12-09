import React, { useEffect, useState } from 'react';
import {
  CornerLeftUp,
  File,
  Folder,
  FolderOpen,
  Loader2,
  Search,
  Square,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { NodeView, ScanProgress } from '../types/api';
import { CATEGORY_META, formatBytes, formatNumber } from '../utils/format';

interface ScanProgressOverlayProps {
  progress: ScanProgress;
  onCancel: () => void;
}

export const ScanProgressOverlay: React.FC<ScanProgressOverlayProps> = ({
  progress,
  onCancel,
}) => {
  return (
    <div className="scan-overlay-backdrop">
      <div className="scan-lens-card">
        <div className="scan-pulse-rings">
          <div className="pulse-ring r1" />
          <div className="pulse-ring r2" />
          <div className="pulse-core">
            <Loader2 size={26} className="spin" />
          </div>
        </div>

        <h2 className="scan-heading">正在透视磁盘空间结构</h2>
        <p className="scan-root-label">{progress.rootPath}</p>

        <div className="scan-telemetry-grid">
          <div className="telemetry-cell">
            <span className="tel-label">已发现物理占用</span>
            <span className="tel-value accent">{formatBytes(progress.bytesScanned)}</span>
          </div>
          <div className="telemetry-cell">
            <span className="tel-label">已扫描文件</span>
            <span className="tel-value">{formatNumber(progress.filesScanned)}</span>
          </div>
          <div className="telemetry-cell">
            <span className="tel-label">已扫描目录</span>
            <span className="tel-value">{formatNumber(progress.dirsScanned)}</span>
          </div>
          <div className="telemetry-cell">
            <span className="tel-label">并发扫描速率</span>
            <span className="tel-value">{formatNumber(progress.filesPerSec)} 项/秒</span>
          </div>
        </div>

        <div className="scan-live-path" title={progress.currentPath}>
          {progress.currentPath}
        </div>

        <button type="button" className="cancel-scan-btn" onClick={onCancel}>
          <Square size={13} />
          <span>停止当前扫描</span>
        </button>
      </div>
    </div>
  );
};

interface SearchModalProps {
  rootPath: string;
  onClose: () => void;
  onSelectResult: (node: NodeView) => void;
}

export const SearchModal: React.FC<SearchModalProps> = ({
  rootPath,
  onClose,
  onSelectResult,
}) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<NodeView[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setLoading(true);
      api
        .search({ root: rootPath, q: query })
        .then(setResults)
        .catch(() => setResults([]))
        .finally(() => setLoading(false));
    }, 120);
    return () => clearTimeout(timer);
  }, [rootPath, query]);

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal-sheet search-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="search-input-header">
          <Search size={17} className="search-lead-icon" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入文件名或目录名检索当前磁盘（留空展示最大项目）…"
            className="modal-search-input"
          />
          <button type="button" className="modal-close-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="search-results-body">
          {loading ? (
            <div className="modal-empty-msg">正在检索内存索引树…</div>
          ) : results.length === 0 ? (
            <div className="modal-empty-msg">未找到匹配的文件或目录</div>
          ) : (
            results.map((item) => {
              const pal = CATEGORY_META[item.category] || CATEGORY_META.other;
              return (
                <button
                  key={item.path}
                  type="button"
                  className="search-result-row"
                  onClick={() => {
                    onSelectResult(item);
                    onClose();
                  }}
                >
                  <span style={{ color: pal.solid }}>
                    {item.isDir ? <Folder size={16} /> : <File size={16} />}
                  </span>
                  <div className="sr-texts">
                    <div className="sr-name">{item.name}</div>
                    <div className="sr-path">{item.path}</div>
                  </div>
                  <span className="sr-size">{formatBytes(item.allocatedSize)}</span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

interface CustomPathModalProps {
  initialPath: string;
  onClose: () => void;
  onConfirmScan: (targetPath: string) => void;
}

export const CustomPathModal: React.FC<CustomPathModalProps> = ({
  initialPath,
  onClose,
  onConfirmScan,
}) => {
  const [inputPath, setInputPath] = useState(initialPath || '/Volumes');
  const [currentBrowse, setCurrentBrowse] = useState('');
  const [parentPath, setParentPath] = useState('');
  const [subDirs, setSubDirs] = useState<Array<{ name: string; path: string }>>([]);
  const [errMsg, setErrMsg] = useState('');

  const loadDir = (target: string) => {
    setErrMsg('');
    api
      .browseDirs(target)
      .then((res) => {
        setCurrentBrowse(res.current);
        setInputPath(res.current);
        setParentPath(res.parent);
        setSubDirs(res.dirs);
      })
      .catch((err: Error) => {
        setErrMsg(err.message);
      });
  };

  useEffect(() => {
    loadDir(initialPath || '/Volumes');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal-sheet browse-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title-bar">
          <h3>选择要扫描的目录</h3>
          <button type="button" className="modal-close-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <form
          className="browse-path-bar"
          onSubmit={(e) => {
            e.preventDefault();
            loadDir(inputPath);
          }}
        >
          <input
            type="text"
            value={inputPath}
            onChange={(e) => setInputPath(e.target.value)}
            placeholder="/Volumes/..."
            className="browse-path-input"
          />
          <button type="submit" className="browse-go-btn">
            跳转预览
          </button>
        </form>

        {errMsg && <div className="modal-error-banner">{errMsg}</div>}

        <div className="browse-list-area">
          {parentPath && (
            <button
              type="button"
              className="browse-dir-item up-item"
              onClick={() => loadDir(parentPath)}
            >
              <CornerLeftUp size={15} />
              <span>返回上级 ({parentPath})</span>
            </button>
          )}
          {subDirs.map((d) => (
            <button
              key={d.path}
              type="button"
              className="browse-dir-item"
              onClick={() => loadDir(d.path)}
            >
              <Folder size={15} className="browse-folder-icon" />
              <span>{d.name}</span>
            </button>
          ))}
        </div>

        <div className="modal-footer-bar">
          <div className="selected-browse-hint" title={currentBrowse || inputPath}>
            目标：{currentBrowse || inputPath}
          </div>
          <div className="modal-footer-btns">
            <button type="button" className="modal-btn-cancel" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="modal-btn-primary"
              onClick={() => {
                const chosen = (inputPath || currentBrowse).trim();
                if (chosen) {
                  onConfirmScan(chosen);
                  onClose();
                }
              }}
            >
              <FolderOpen size={15} />
              <span>开始扫描此目录</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
