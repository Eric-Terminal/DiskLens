import type {
  BrowseDirsResponse,
  Category,
  CleanupResult,
  InsightsResponse,
  NodeView,
  ScanProgress,
  SessionInfo,
  TreeQueryResponse,
  Volume,
} from '../types/api';

let sessionToken = '';

export function setSessionToken(token: string) {
  sessionToken = token;
}

async function requestJSON<T>(url: string, init?: RequestInit, retried = false): Promise<T> {
  const headers = new Headers(init?.headers);
  if (sessionToken) {
    headers.set('X-DiskLens-Token', sessionToken);
  }
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(url, { ...init, headers });
  } catch {
    throw new Error('无法连接本地 DiskLens 服务 (127.0.0.1:9480)，请确认后台服务进程正在运行');
  }

  // 若后端进程刚刚重启过或浏览器携带了过期会话令牌，自动透明重新握手获取最新令牌并无感重发一次请求
  if (res.status === 401 && !retried && url !== '/api/session') {
    const sessRes = await fetch('/api/session');
    if (sessRes.ok) {
      const sessData = (await sessRes.json().catch(() => null)) as SessionInfo | null;
      if (sessData?.token) {
        sessionToken = sessData.token;
        return requestJSON<T>(url, init, true);
      }
    }
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `请求失败 (HTTP ${res.status})`);
  }
  return data as T;
}

export const api = {
  getSession(): Promise<SessionInfo> {
    return requestJSON<SessionInfo>('/api/session');
  },

  async getVolumes(): Promise<Volume[]> {
    const res = await requestJSON<{ volumes: Volume[] }>('/api/volumes');
    return res.volumes;
  },

  browseDirs(path?: string): Promise<BrowseDirsResponse> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : '';
    return requestJSON<BrowseDirsResponse>(`/api/browse${qs}`);
  },

  startScan(path: string, force = false): Promise<{ cached: boolean; progress: ScanProgress }> {
    return requestJSON<{ cached: boolean; progress: ScanProgress }>('/api/scans', {
      method: 'POST',
      body: JSON.stringify({ path, force }),
    });
  },

  cancelScan(): Promise<{ cancelled: boolean }> {
    return requestJSON<{ cancelled: boolean }>('/api/scans/cancel', {
      method: 'POST',
    });
  },

  getTree(root: string, path = '', depth = 2): Promise<TreeQueryResponse> {
    const params = new URLSearchParams({
      root,
      depth: String(depth),
    });
    if (path) {
      params.set('path', path);
    }
    return requestJSON<TreeQueryResponse>(`/api/tree?${params.toString()}`);
  },

  getInsights(root: string): Promise<InsightsResponse> {
    return requestJSON<InsightsResponse>(`/api/insights?root=${encodeURIComponent(root)}`);
  },

  async search(params: {
    root: string;
    q?: string;
    category?: Category | '';
    minSize?: number;
    olderDays?: number;
    type?: '' | 'dir' | 'file';
  }): Promise<NodeView[]> {
    const sp = new URLSearchParams({ root: params.root });
    if (params.q) sp.set('q', params.q);
    if (params.category) sp.set('category', params.category);
    if (params.minSize && params.minSize > 0) sp.set('minSize', String(params.minSize));
    if (params.olderDays && params.olderDays > 0) sp.set('olderDays', String(params.olderDays));
    if (params.type) sp.set('type', params.type);
    const res = await requestJSON<{ items: NodeView[] }>(`/api/search?${sp.toString()}`);
    return res.items;
  },

  revealInFinder(path: string): Promise<{ ok: boolean }> {
    return requestJSON<{ ok: boolean }>('/api/actions/reveal', {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  },

  openDefaultApp(path: string): Promise<{ ok: boolean }> {
    return requestJSON<{ ok: boolean }>('/api/actions/open', {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  },

  openInTerminal(path: string): Promise<{ ok: boolean }> {
    return requestJSON<{ ok: boolean }>('/api/actions/terminal', {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  },

  cleanup(payload: {
    rootPath: string;
    paths: string[];
    mode: 'trash' | 'permanent';
    confirmPermanent?: boolean;
  }): Promise<CleanupResult> {
    return requestJSON<CleanupResult>('/api/actions/cleanup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  subscribeScanEvents(onProgress: (p: ScanProgress) => void): () => void {
    const es = new EventSource('/api/scans/events');
    const handler = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(ev.data) as ScanProgress;
        onProgress(parsed);
      } catch {
        // 忽略格式异常的心跳或残帧
      }
    };
    es.addEventListener('progress', handler);
    return () => {
      es.removeEventListener('progress', handler);
      es.close();
    };
  },
};
