import { preferredGitModel } from '../../git/gitCommitModels.js';
import { officialWorkbench } from './officialWorkbench.js';
import { requestProjectGitWorkbench } from '../../git/projectGitWorkbenchState.js';
import type { ReadOnlyGitClient } from './readOnlyGitBridge.js';

/** 工作台不能选择项目、端口或版本。顶层页面为本次挂载绑定这些信息。 */
export function bindGitSession(port: MessagePort, client: ReadOnlyGitClient, projectId: string, entry: string, nonce: string, ready: () => void, failed: () => void, minimize: () => void) {
  const host = officialWorkbench!;
  const session = crypto.randomUUID();
  let live = true,
    connected = false;
  let last = 0;
  const preferences: Record<string, string> = Object.create(null);
  const prefix = 'astra.workbench.git.' + encodeURIComponent(projectId) + ':';
  for (const key of Object.keys(localStorage)) if (key.startsWith(prefix) && !/^astragit\.(codex|commit-model)\./.test(key.slice(prefix.length))) preferences[key.slice(prefix.length)] = localStorage.getItem(key)!;
  preferences['astragit.git.auto-fetch.v1'] = localStorage.getItem('astra.git.auto-fetch') ?? 'true';
  const connect = host.session(session, 'connect', { projectId, entry });
  void connect.catch(() => {
    if (live) failed();
  });
  const detach = host.stream((owner, id, chunk) => {
    if (live && owner === session) port.postMessage({ id, chunk });
  });
  port.onmessage = ({ data }) => {
    if (!live || !data) return;
    if (!connected) {
      if (data.type === 'ready' && data.nonce === nonce) {
        connected = true;
        void connect.then(
          () => {
            if (live) ready();
          },
          () => undefined,
        );
      }
      return;
    }
    if (data.type === 'model-settings') {
      window.dispatchEvent(new Event('astra:open-model-settings'));
      return;
    }
    if (data.type === 'minimize') {
      minimize();
      return;
    }
    if (data.type === 'preference') {
      if (typeof data.key !== 'string' || data.key.length > 1024) return;
      if (data.key.startsWith('astragit.commit-model.')) {
        if (typeof data.value === 'string' && data.value.length <= 512) localStorage.setItem('astra.git.commit-model.' + projectId, data.value);
        return;
      }
      if (data.value === null) localStorage.removeItem(prefix + data.key);
      else if (typeof data.value === 'string' && data.value.length < 1024 * 1024) localStorage.setItem(prefix + data.key, data.value);
      return;
    }
    if (data.type === 'abort') {
      void connect.then(() => live && host.session(session, 'abort', data.id)).catch(() => undefined);
      return;
    }
    const { id, method, value } = data;
    if (!Number.isSafeInteger(id) || id <= last) return;
    last = id;
    void connect
      .then(async () => {
        if (!live) return;
        const result = await host.session(session, 'call', { id, method, value });
        if (!live) return;
        port.postMessage({ id, result });
        if (method === 'git' && value?.verb !== 'GET' && value?.path?.includes('/git/') && !/preview|line-diff|code-review|commit-message/.test(value.path)) {
          void requestProjectGitWorkbench(client, projectId, true).catch(() => undefined);
        }
      })
      .catch((error) => {
        if (live) port.postMessage({ id, error: String(error) });
      });
  };
  return {
    preferences: connect.then((localId) => {
      const preferred = preferredGitModel(projectId);
      if (preferred && typeof localId === 'string') preferences['astragit.commit-model.' + localId] = preferred;
      return preferences;
    }),
    release() {
      if (!live) return;
      live = false;
      detach();
      port.close();
      void connect.then(() => host.session(session, 'close')).catch(() => undefined);
    },
  };
}
