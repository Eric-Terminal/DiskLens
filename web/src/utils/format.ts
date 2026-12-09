import type { Category, CleanupRuleKind, CleanupTarget, VolumeKind } from '../types/api';

// 采用 1024 二进制基数格式化容量，与 df -h 及开发者对物理块分配的直觉保持一致
export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  const val = bytes / Math.pow(k, i);
  if (i === 0) return `${Math.round(val)} B`;
  const fixed = val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(decimals);
  return `${fixed} ${units[i]}`;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat('zh-CN').format(Math.round(n));
}

export function formatRelativeTime(unixSec: number): string {
  if (!unixSec) return '未知时间';
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000 - unixSec));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} 天前`;
  if (days < 365) return `${Math.floor(days / 30)} 个月前`;
  const years = (days / 365).toFixed(1);
  return `${years} 年前`;
}

export function formatExactDate(unixSec: number): string {
  if (!unixSec) return '—';
  return new Date(unixSec * 1000).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface CategoryPalette {
  label: string;
  solid: string;
  glow: string;
  gradStart: string;
  gradEnd: string;
}

export const CATEGORY_META: Record<Category, CategoryPalette> = {
  video: {
    label: '视频媒体',
    solid: '#a855f7',
    glow: 'rgba(168, 85, 247, 0.36)',
    gradStart: '#c084fc',
    gradEnd: '#7e22ce',
  },
  ai_model: {
    label: 'AI 模型与数据集',
    solid: '#6366f1',
    glow: 'rgba(99, 102, 241, 0.36)',
    gradStart: '#818cf8',
    gradEnd: '#4338ca',
  },
  dev_artifact: {
    label: '开发构建与依赖',
    solid: '#14b8a6',
    glow: 'rgba(20, 184, 166, 0.36)',
    gradStart: '#2dd4bf',
    gradEnd: '#0f766e',
  },
  archive: {
    label: '压缩包与磁盘镜像',
    solid: '#f59e0b',
    glow: 'rgba(245, 158, 11, 0.36)',
    gradStart: '#fbbf24',
    gradEnd: '#b45309',
  },
  image: {
    label: '图像与设计源文件',
    solid: '#ec4899',
    glow: 'rgba(236, 72, 153, 0.36)',
    gradStart: '#f472b6',
    gradEnd: '#be185d',
  },
  audio: {
    label: '音频与音乐工程',
    solid: '#f43f5e',
    glow: 'rgba(244, 63, 94, 0.34)',
    gradStart: '#fb7185',
    gradEnd: '#be123c',
  },
  document: {
    label: '文档、数据库与源码',
    solid: '#3b82f6',
    glow: 'rgba(59, 130, 246, 0.36)',
    gradStart: '#60a5fa',
    gradEnd: '#1d4ed8',
  },
  other: {
    label: '系统与其他文件',
    solid: '#64748b',
    glow: 'rgba(100, 116, 139, 0.32)',
    gradStart: '#94a3b8',
    gradEnd: '#334155',
  },
};

export const CLEANUP_RULE_LABELS: Record<CleanupRuleKind, string> = {
  trash: '废纸篓残留',
  node_deps: 'Node 依赖缓存',
  build_target: '编译构建产物',
  xcode_cache: 'Xcode 缓存归档',
  python_env: 'Python 环境缓存',
  app_cache: '应用运行缓存',
};

export const VOLUME_KIND_LABELS: Record<VolumeKind, string> = {
  external: '外置存储',
  builtin: '内置磁盘',
  home: '快捷目录',
  network: '网络与云卷',
  virtual: '系统映像',
};

// 计算清理篮中折除父子包含关系后的真实可释放字节总和（O(N log N) 路径分段键排序 + 单遍线性折叠，支持数万项一键全选零延迟）
export function computeEffectiveCleanupTargets(map: Map<string, CleanupTarget>): {
  effective: CleanupTarget[];
  totalBytes: number;
} {
  if (map.size === 0) {
    return { effective: [], totalBytes: 0 };
  }
  const keyed = Array.from(map.values()).map((item) => ({
    item,
    sortKey: item.path.replaceAll('/', '\0'),
  }));
  keyed.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));

  const effective: CleanupTarget[] = [];
  let lastKeptDirPrefix = '';
  let totalBytes = 0;

  for (const { item } of keyed) {
    if (
      lastKeptDirPrefix !== '' &&
      (lastKeptDirPrefix === '/' || item.path.startsWith(lastKeptDirPrefix))
    ) {
      continue;
    }
    effective.push(item);
    totalBytes += item.allocatedSize;
    if (item.isDir) {
      lastKeptDirPrefix = item.path === '/' ? '/' : item.path + '/';
    }
  }

  return { effective, totalBytes };
}
