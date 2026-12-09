export type VolumeKind = 'external' | 'builtin' | 'home' | 'network' | 'virtual';

export interface Volume {
  id: string;
  name: string;
  mountPoint: string;
  device: string;
  fsType: string;
  kind: VolumeKind;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
  totalInodes: number;
  usedInodes: number;
  isReadOnly: boolean;
  isNetwork: boolean;
  hasCache: boolean;
}

export type Category =
  | 'video'
  | 'ai_model'
  | 'dev_artifact'
  | 'archive'
  | 'image'
  | 'audio'
  | 'document'
  | 'other';

export type CleanupRuleKind =
  | 'trash'
  | 'node_deps'
  | 'build_target'
  | 'xcode_cache'
  | 'python_env'
  | 'app_cache';

export interface NodeView {
  name: string;
  path: string;
  isDir: boolean;
  isSynthetic?: boolean;
  category: Category;
  cleanupKind?: CleanupRuleKind;
  allocatedSize: number;
  logicalSize: number;
  fileCount: number;
  dirCount: number;
  modTime: number;
  permDenied?: boolean;
  shareRatio: number;
  categorySizes?: Partial<Record<Category, number>>;
  children?: NodeView[];
}

export interface BreadcrumbItem {
  name: string;
  path: string;
  allocatedSize: number;
}

export interface TreeQueryResponse {
  rootPath: string;
  scannedAt: string;
  current: NodeView;
  breadcrumbs: BreadcrumbItem[];
  items: NodeView[];
}

export interface LargeFileItem {
  name: string;
  path: string;
  category: Category;
  allocatedSize: number;
  logicalSize: number;
  modTime: number;
}

export interface CleanupCandidate {
  name: string;
  path: string;
  kind: CleanupRuleKind;
  reason: string;
  allocatedSize: number;
  fileCount: number;
  modTime: number;
}

export interface CategoryStat {
  category: Category;
  label: string;
  allocatedSize: number;
  fileCount: number;
  ratio: number;
}

export interface InsightsResponse {
  rootPath: string;
  totalAllocated: number;
  totalLogical: number;
  totalFiles: number;
  totalDirs: number;
  durationMs: number;
  categories: CategoryStat[];
  largeFiles: LargeFileItem[];
  cleanupCandidates: CleanupCandidate[];
}

export type ScanStatus = 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';

export interface ScanProgress {
  scanId: string;
  rootPath: string;
  status: ScanStatus;
  filesScanned: number;
  dirsScanned: number;
  bytesScanned: number;
  errorsCount: number;
  filesPerSec: number;
  elapsedMs: number;
  currentPath: string;
  errorMessage?: string;
}

export interface SessionInfo {
  token: string;
  version: string;
  readOnly: boolean;
  initialPath: string;
  cachedRoots: string[];
  activeScan: ScanProgress | null;
}

export interface CleanupTarget {
  path: string;
  name: string;
  isDir: boolean;
  allocatedSize: number;
  cleanupKind?: CleanupRuleKind;
}

export interface CleanupResult {
  mode: 'trash' | 'permanent';
  succeeded: string[];
  failed: Array<{ path: string; error: string }>;
  freedBytes: number;
}

export interface BrowseDirsResponse {
  current: string;
  parent: string;
  dirs: Array<{ name: string; path: string }>;
}
