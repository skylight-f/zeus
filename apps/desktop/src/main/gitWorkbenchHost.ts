import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { request } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RunningGitServer } from '@astragit/workbench-host';
import type { ProjectGitProjectIdentity } from './projectGitWorkbench.js';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
function requireValid(valid: unknown): asserts valid {
  if (!valid) throw Error('Astra Git 请求无效或工作台已关闭。');
}

export type HostConfig = () => Promise<{ baseUrl: string; apiToken: string }>;

function hostModels(projectId: string, config: HostConfig): NonNullable<Parameters<typeof import('@astragit/workbench-host').startGitServer>[0]['hostModels']> {
  async function call(route: string, signal: AbortSignal, task?: unknown) {
    const { baseUrl, apiToken } = await config();
    const response = await fetch(baseUrl + '/api/projects/' + encodeURIComponent(projectId) + '/git/' + route, {
      method: task ? 'POST' : 'GET',
      signal,
      redirect: 'error',
      headers: { authorization: 'Bearer ' + apiToken, ...(task ? { 'content-type': 'application/json' } : {}) },
      body: task ? JSON.stringify(task) : undefined,
    });
    if (!response.ok) throw Error('请检查 Astra 项目和模型设置。');
    return response;
  }
  return {
    list: async () => (await call('commit-models', AbortSignal.timeout(30000))).json(),
    async generate(task, signal, events) {
      const response = await call('workbench-text', signal, task);
      requireValid(response.body);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      let result: { message: string; model: string } | undefined;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          pending += decoder.decode(value, { stream: true });
          const lines = pending.split('\n');
          pending = lines.pop()!;
          for (const line of lines) {
            const event = JSON.parse(line);
            if (event.error) throw Error(event.error);
            if (event.delta) events.onText(event.delta);
            if (event.message) result = { message: event.message, model: event.model };
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      requireValid(result && !pending);
      return result;
    },
  };
}

async function start(project: ProjectGitProjectIdentity, root: string, key: string, config: HostConfig) {
  const runtime = await import('@astragit/workbench-host');
  const dataDirectory = join(app.getPath('userData'), 'git-workbench', key);
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const service = await runtime.startGitServer({
    dataDirectory,
    projectRoot: root,
    apiToken: randomUUID(),
    hostModels: hostModels(project.id, config),
  });
  try {
    const local = service.projects.create({ localPath: root, name: project.name });
    return { runtime, service, local };
  } catch (error) {
    await service.close();
    throw error;
  }
}
type Runtime = Awaited<ReturnType<typeof start>>;
// 沙箱不允许弹窗。只向系统浏览器交接登录和创建合并请求的 HTTPS 页面。
function remoteMatches(address: string, url: URL, repoPath: string) {
  try {
    const scp = !address.includes('://') && /^(?:[^@:/\s]+@)?([\w.-]+):([^\s]+)$/.exec(address);
    const remote = new URL(scp ? `https://${scp[1]}/${scp[2]}` : address);
    return ['ssh:', 'https:', 'http:'].includes(remote.protocol) && remote.hostname === url.hostname && remote.pathname.replace(/\/+$/, '').replace(/\.git$/i, '') === repoPath;
  } catch {
    return false;
  }
}

async function openGitLink(win: BrowserWindow, input: unknown, runtime: Runtime) {
  requireValid(typeof input === 'string' && input.length <= 8192);
  const url = new URL(input);
  requireValid(url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash);
  {
    const github = url.hostname === 'github.com' && url.search === '?expand=1' && /^(\/[^/]+\/[^/]+)\/compare\/(.+)$/.exec(url.pathname);
    const gitlab = /(^|\.)gitlab([.-]|$)/i.test(url.hostname) && url.searchParams.size === 1 && url.searchParams.has('merge_request[source_branch]') && /^(\/(?:[^/]+\/)+[^/]+)\/-\/merge_requests\/new$/.exec(url.pathname);
    const repoPath = github ? github[1] : gitlab && gitlab[1];
    requireValid(repoPath);
    const branch = github ? decodeURIComponent(github[2]!) : url.searchParams.get('merge_request[source_branch]');
    const query = { path: '/api/projects/' + encodeURIComponent(runtime.local.id) + '/git/workbench', verb: 'GET' };
    const result = await dispatch(runtime.service, query, AbortSignal.timeout(30000), () => undefined);
    requireValid(result.status === 200 && result.data && branch);
    const snapshot: { repositories: { snapshot: { remoteBranches: string[]; remoteDetails?: { name: string; fetchUrl: string; pushUrl: string }[] } }[] } = JSON.parse(result.data.toString());
    requireValid(
      snapshot.repositories.some(({ snapshot: repo }) =>
        repo.remoteDetails?.some((remote) => repo.remoteBranches.includes(remote.name + '/' + branch) && [remote.fetchUrl, remote.pushUrl].some((address) => remoteMatches(address, url, repoPath))),
      ),
    );
  }
  const choice = await dialog.showMessageBox(win, {
    type: 'question',
    message: '在系统浏览器中创建合并请求？',
    detail: url.href,
    buttons: ['取消', '打开'],
    defaultId: 0,
    cancelId: 0,
  });
  if (choice.response === 1) await shell.openExternal(url.href);
}

function nativeActions(win: BrowserWindow, session: Runtime) {
  const { runtime, service, local } = session;
  const patches = runtime.createPatchFileAccess({
    chooseOpen: async () =>
      (
        await dialog.showOpenDialog(win, {
          properties: ['openFile'],
          filters: [
            { name: 'Git patch', extensions: ['patch', 'diff', 'mbox'] },
            { name: 'All files', extensions: ['*'] },
          ],
        })
      ).filePaths[0] ?? null,
    chooseSave: async (name) => (await dialog.showSaveDialog(win, { defaultPath: name })).filePath ?? null,
  });
  const archives = runtime.createArchiveFileAccess({
    chooseSave: async (name) => (await dialog.showSaveDialog(win, { defaultPath: name })).filePath ?? null,
    preview: (value, signal) => service.previewGitArchive(local.id, value.repositoryId, value.input, signal),
    generate: (value, stream, signal) => service.writeGitArchive(local.id, value.repositoryId, value.input, stream, signal),
  });
  const launcher = runtime.createRepositoryFileLauncher({
    resolve: (_, repo, path, intent) => service.resolveGitFileLocation(local.id, repo, path, intent),
    open: async (path) => {
      const choice = await dialog.showMessageBox(win, { type: 'question', message: '用系统默认应用打开文件？', detail: path, buttons: ['取消', '打开'], defaultId: 0, cancelId: 0 });
      return choice.response === 1 ? shell.openPath(path) : '已取消';
    },
    reveal: (path) => shell.showItemInFolder(path),
    openText: async (path) => {
      if (process.platform === 'darwin') await promisify(execFile)('/usr/bin/open', ['-b', 'com.apple.TextEdit', path], { timeout: 10000 });
      else if (process.platform === 'win32') await promisify(execFile)(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'notepad.exe'), [path]);
      else shell.showItemInFolder(path);
    },
  });
  return {
    archives,
    async run(method: string, value: unknown) {
      switch (method) {
        case 'link.open':
          return openGitLink(win, value, session);
        case 'patch.read':
          return patches.read();
        case 'patch.save':
          return patches.save(value);
        case 'archive.cancel':
          return archives.cancel(value);
        case 'archive.save':
        case 'file.action':
          requireValid(value && typeof value === 'object' && 'projectId' in value && value.projectId === local.id);
          return method === 'file.action' ? launcher(value) : archives.save(value);
        default:
          throw Error('不支持的文件操作');
      }
    },
  };
}

type Query = { path: string; verb: string; body?: string; key?: string };
function authorize(input: unknown, projectId: string): Query {
  requireValid(input && typeof input === 'object');
  const { path, verb, body, key } = input as Query;
  requireValid(typeof path === 'string' && path.length <= 65536 && /^\/api\//.test(path) && !/[#\\\s]/.test(path));
  const resource = path.split('?')[0]!;
  requireValid(
    !decodeURIComponent(resource)
      .split('/')
      .some((part) => part === '.' || part === '..' || part.includes('\\') || part.includes('\0')),
  );
  requireValid(['GET', 'POST', 'PATCH', 'DELETE', 'PUT'].includes(verb) && (body === undefined || (typeof body === 'string' && Buffer.byteLength(body) <= 32 * 1024 * 1024)));
  const base = '/api/projects/' + encodeURIComponent(projectId);
  requireValid(
    resource.startsWith(base + '/git/') ||
      (resource === base + '/touch' && verb === 'POST') ||
      (resource === '/api/projects' && verb === 'GET') ||
      (resource === '/api/repository-setup' && verb === 'GET') ||
      /^\/api\/(?:git\/(?:operations|patch|confirmations(?:\/[\w-]+\/(?:confirm|reject))?))$/.test(resource),
  );
  requireValid(!key || (typeof key === 'string' && key.length < 256));
  return { path, verb, body, key };
}

// 回环地址、鉴权及请求头由宿主生成。仅传输工作台业务数据，流式评审按块回传。
function dispatch(service: RunningGitServer, query: Query, signal: AbortSignal, chunk: (bytes: Buffer) => void) {
  return new Promise<{ status: number; data?: Buffer; retryAfter?: string }>((resolve, reject) => {
    const { path, verb, body, key } = query;
    const req = request(
      service.baseUrl + path,
      {
        agent: false,
        signal,
        method: verb,
        headers: {
          'x-astragit-api-token': service.apiToken,
          ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
          ...(key ? { 'idempotency-key': key } : {}),
        },
      },
      (response) => {
        const status = response.statusCode ?? 500;
        const streaming = status === 200 && /\/(commit-message|code-review)$/.test(path);
        let size = 0;
        const chunks: Buffer[] = [];
        response.on('data', (bytes: Buffer) => {
          size += bytes.length;
          if (size > 64 * 1024 * 1024) {
            response.destroy(Error('Git 响应过大'));
            return;
          }
          if (streaming) chunk(bytes);
          else chunks.push(bytes);
        });
        response.once('error', reject);
        response.once('end', () => resolve({ status, retryAfter: response.headers['retry-after'], data: streaming ? undefined : Buffer.concat(chunks) }));
      },
    );
    req.once('error', reject);
    req.end(body);
  });
}

export function registerGitWorkbenchHost(trusted: (win: BrowserWindow) => boolean, lookup: (id: string) => Promise<ProjectGitProjectIdentity>, entry: () => string | undefined, config: HostConfig) {
  const servers = new Map<string, Promise<Runtime>>();
  type Session = { win: BrowserWindow; projectId: string; root: string; runtime: Runtime; actions: ReturnType<typeof nativeActions>; pending: Map<number, AbortController>; dispose: () => void };
  const sessions = new Map<string, Session>();
  // 最后一个窗口切走后释放该项目的数据库与监听端口，短期切换复用原服务。
  const idle = new Map<Runtime, NodeJS.Timeout>();
  function retain(runtime: Runtime) {
    clearTimeout(idle.get(runtime));
    idle.delete(runtime);
  }
  function retire(runtime: Runtime, projectId: string, root: string) {
    if (Array.from(sessions.values()).some((item) => item.runtime === runtime)) return;
    retain(runtime);
    const key = hash(projectId + '\0' + root);
    idle.set(
      runtime,
      setTimeout(() => {
        idle.delete(runtime);
        servers.delete(key);
        void runtime.service.close().catch(() => undefined);
      }, 30000).unref(),
    );
  }
  let writes = 0;
  function close(id: string) {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    session.dispose();
    for (const controller of session.pending.values()) controller.abort();
    void session.actions.archives.close();
    retire(session.runtime, session.projectId, session.root);
  }
  ipcMain.handle('astra:git-workbench', async (event, id: string, action: string, value: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    requireValid(win && trusted(win) && event.senderFrame === event.sender.mainFrame && typeof id === 'string' && id.length === 36);
    const current = sessions.get(id);
    if (action === 'connect') {
      requireValid(!current && value && typeof value === 'object' && 'entry' in value && typeof value.entry === 'string' && value.entry === entry() && 'projectId' in value && typeof value.projectId === 'string');
      const project = await lookup(value.projectId);
      const root = await realpath(project.localPath);
      const key = hash(project.id + '\0' + root);
      let starting = servers.get(key);
      if (!starting) {
        starting = start(project, root, key, config);
        servers.set(key, starting);
        void starting.catch(() => servers.delete(key));
      }
      const runtime = await starting;
      requireValid(!win.isDestroyed() && value.entry === entry() && !sessions.has(id));
      retain(runtime);
      const contents = event.sender;
      const dispose = () => close(id);
      // did-start-loading 会因子框架（例如工作台 iframe 或文件预览）加载触发，只撤销主框架跨文档导航。
      const disposeOnNavigation = (_event: Electron.Event, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
        if (isMainFrame && !isInPlace) dispose();
      };
      win.once('closed', dispose);
      contents.on('did-start-navigation', disposeOnNavigation);
      contents.once('render-process-gone', dispose);
      sessions.set(id, {
        win,
        projectId: project.id,
        root,
        runtime,
        actions: nativeActions(win, runtime),
        pending: new Map(),
        dispose: () => {
          win.off('closed', dispose);
          if (!contents.isDestroyed()) {
            contents.off('did-start-navigation', disposeOnNavigation);
            contents.off('render-process-gone', dispose);
          }
        },
      });
      return runtime.local.id;
    }
    requireValid(current?.win === win && entry());
    if (action === 'close') {
      close(id);
      return;
    }
    if (action === 'abort' && typeof value === 'number') {
      current.pending.get(value)?.abort();
      return;
    }
    requireValid(action === 'call' && value && typeof value === 'object');
    const { id: serial, method, value: payload } = value as { id: number; method: string; value: unknown };
    requireValid(Number.isSafeInteger(serial) && typeof method === 'string' && !current.pending.has(serial) && current.pending.size < 48);
    const controller = new AbortController();
    current.pending.set(serial, controller);
    const write = method !== 'git' || (payload as Query | null)?.verb !== 'GET';
    if (write) writes++;
    try {
      const { runtime, root, projectId } = current;
      if (write) requireValid((await realpath((await lookup(projectId)).localPath)) === root);
      controller.signal.throwIfAborted();
      if (method !== 'git') return await current.actions.run(method, payload);
      const query = authorize(payload, runtime.local.id);
      const reply = await dispatch(runtime.service, query, controller.signal, (bytes) => {
        if (sessions.get(id) === current) win.webContents.send('astra:git-workbench-data', id, serial, bytes);
      });
      return reply;
    } finally {
      if (write) writes--;
      current.pending.delete(serial);
    }
  });
  function release() {
    for (const id of sessions.keys()) close(id);
    for (const timer of idle.values()) clearTimeout(timer);
    idle.clear();
    for (const pending of servers.values()) void pending.then((runtime) => runtime.service.close()).catch(() => undefined);
    servers.clear();
  }
  app.once('will-quit', release);
  return { release, canChange: () => writes === 0 };
}
