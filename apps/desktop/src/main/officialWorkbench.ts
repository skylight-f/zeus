import workbench from './workbenchRelease.json' with { type: 'json' };
import { readProjectNavigation } from '@astra/shared';
import { app, BrowserWindow, ipcMain, protocol } from 'electron';
import { createHash, randomUUID, verify } from 'node:crypto';
import { constants, existsSync, openSync, closeSync, fstatSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { registerGitWorkbenchHost } from './gitWorkbenchHost.js';
import type { ProjectGitProjectIdentity } from './projectGitWorkbench.js';
import { distributionVersion } from './desktopDistribution.js';

// 预览信任根只能随宿主更新。目录签名不赋予发行者权限。
const initialMarket = 'MCowBQYDK2VwAyEAuVDAwePy9pB6lO/T/d8xMoN6jljiGbNUrflqG9D0kTU=';
const initialPublisher = 'MCowBQYDK2VwAyEAXdbAtpUWWQbLFN+JOKtrX8w+0ANB0eXBL5UpyH7XXQQ=';
// 旧公钥只用于本机已安装版本的离线复验，不能给新的安装授权。
const previousMarket = 'MCowBQYDK2VwAyEAIUrIPsCqqP/Re3DZYl74j97jXxzLT4a0c5REPfpY+Nc=';
const previousPublisher = 'MCowBQYDK2VwAyEAAl+WDmB+eIHI7n4SX4ko5TShTznEiRAAT9BrzLQ7bwU=';
const transitionMarket = 'MCowBQYDK2VwAyEAI2/BDC5zC4ydSPJBlzn47U5gcAQRqieX9wtAOy9nMY0=';
const transitionPublisher = 'MCowBQYDK2VwAyEALotx25z3hSbSsYd8J9vBGAgflsL5P8sanFzb1zlYLvA=';
const firstV2Market = 'MCowBQYDK2VwAyEAx971Cq9LArf1NGklaIlfFvRdhIpxk8TZmpzZLp+BvjU=';
const firstV2Publisher = 'MCowBQYDK2VwAyEAkyXNCZ6CiET+mQj1jaIEcZKgujjH4ZkR5sq5mLIMlvw=';
const market = 'MCowBQYDK2VwAyEAtzVnC6zqhCOJzw2gIMTmp97+IJfA3bv2Ojhd257byQ4=';
const linksMarket = 'MCowBQYDK2VwAyEA5TtTHsEAWlnTzQ4HLUalAP0E6peWEiQOfNZZ5L4Pm3A=';
const publisher = 'MCowBQYDK2VwAyEA89YY1LPus61Ps40YxVXiLyhiU3Jng+LzKNJhsJLGlck=';
const linksPublisher = 'MCowBQYDK2VwAyEAS16L8rKo+ywIxHZDP22DO389VhEeKI/yRpo+SLt5i/Q=';
const capabilities = ['git.read', 'git.write', 'git.remote', 'git.message', 'git.review', 'git.tools', 'editor.open'];
const indexUrl = 'https://api.github.com/repos/skylight-f/AstraPlugins/contents/catalog/workbench-v2-auto.json?ref=main';
const types = { 'index.html': 'text/html', 'plugin.css': 'text/css', 'plugin.js': 'text/javascript' };
type Asset = keyof typeof types;
type Envelope = { payload: string; signature: string };
type Release = {
  id: string;
  version: string;
  repository: string;
  surface: string;
  sourceCommit: string;
  apiVersion: number;
  entry: string;
  hostRange: string;
  capabilities: string[];
  artifact: { path: string; bytes: number; sha256: string; contentSha256: string };
};
type Index = { host?: { digest: string }; channel: string; sequence: number; expires: number; revoked: { id: string; version: string; sha256: string }[]; release: Envelope };
type Installation = { index: Envelope; data: string; enabled: boolean };
const limit = 16 * 1024 * 1024;
function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Astra Git 签名、内容或兼容性检查失败');
}
function signedBy({ payload, signature }: Envelope, key: string) {
  return verify(null, Buffer.from(payload), { key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' }, Buffer.from(signature, 'base64'));
}
function inspect(index: Envelope, online: boolean) {
  const initial = !online && signedBy(index, initialMarket);
  const previous = !online && signedBy(index, previousMarket);
  const legacy = initial || previous;
  // 已安装的 0.2.0 预览可离线复验，后续预览沿用 0.1.x。
  const transition = !online && signedBy(index, transitionMarket);
  const firstV2 = !online && signedBy(index, firstV2Market);
  const links = !online && signedBy(index, linksMarket);
  const originalHost = !online && signedBy(index, market);
  const automated = signedBy(index, workbench.market);
  check(legacy || transition || firstV2 || links || originalHost || automated);
  const catalog: Index = JSON.parse(Buffer.from(index.payload, 'base64').toString());
  check(catalog.channel === 'preview' && Number.isSafeInteger(catalog.sequence) && (!online || (catalog.expires > Date.now() && catalog.sequence <= Date.now() + 300000)));
  if (automated && online && catalog.host?.digest !== workbench.digest) throw Error('请先更新 Astra，再更新 Astra Git 插件。');
  check(signedBy(catalog.release, initial ? initialPublisher : previous ? previousPublisher : transition ? transitionPublisher : firstV2 ? firstV2Publisher : links ? linksPublisher : originalHost ? publisher : workbench.publisher));
  const r: Release = JSON.parse(Buffer.from(catalog.release.payload, 'base64').toString());
  if (legacy) check(r.version === (initial ? '0.1.0' : '0.1.1'));
  else if (transition) check(r.version === '0.2.0');
  else if (firstV2) check(r.version === '0.1.2');
  else if (links) check(r.version === '0.1.3');
  else if (originalHost) check(r.version === '0.1.4');
  else check(/^0\.1\.\d+$/.test(r.version));
  const [major, minor, patch] = distributionVersion.split('.').map(Number);
  const minimum = legacy ? 108 : transition || firstV2 ? 109 : links ? 110 : 111;
  check(r.hostRange === `>=0.1.${minimum} <0.2.0` && major === 0 && minor === 1 && patch >= minimum);
  check(
    r.repository === 'skylight-f/AstraGit' &&
      /^[a-f0-9]{40}$/.test(r.sourceCommit) &&
      r.id === 'astra-git' &&
      r.surface === 'project.git' &&
      r.entry === 'dist/index.html' &&
      r.apiVersion === (legacy ? 1 : 2) &&
      JSON.stringify(r.capabilities) === JSON.stringify(legacy ? ['git.read'] : capabilities),
  );
  check(/^\d+\.\d+\.\d+$/.test(r.version) && r.artifact.path === '/v1/plugins/astra-git/' + r.version + '/astra-git-' + r.version + '.astraplugin' && r.artifact.bytes > 0 && r.artifact.bytes <= limit);
  check(!catalog.revoked.some((item) => (item.id === r.id && item.version === r.version) || item.sha256 === r.artifact.sha256));
  return { apiVersion: r.apiVersion, capabilities: r.capabilities, version: r.version, bytes: r.artifact.bytes, sequence: catalog.sequence, artifact: r.artifact };
}
const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
function validate(record: Installation) {
  check(typeof record.enabled === 'boolean' && typeof record.data === 'string');
  const info = inspect(record.index, false);
  const bytes = Buffer.from(record.data, 'base64');
  check(bytes.length === info.bytes && digest(bytes) === info.artifact.sha256);
  const { manifest, files } = JSON.parse(bytes.toString());
  check(
    manifest.name === 'astra-git' &&
      manifest.version === info.version &&
      manifest.workbench.surface === 'project.git' &&
      manifest.workbench.entry === 'dist/index.html' &&
      manifest.workbench.apiVersion === info.apiVersion &&
      JSON.stringify(manifest.workbench.capabilities) === JSON.stringify(info.capabilities),
  );
  check(Object.keys(files).length === 3 && Object.keys(types).every((name) => typeof files[name] === 'string') && digest(JSON.stringify(files)) === info.artifact.contentSha256);
  const navigation = readProjectNavigation(manifest.name, manifest.workbench.surface, manifest.workbench.navigation);
  return { info, navigation, files: files as Record<Asset, string>, record };
}
async function requestAsset(url: URL, signal: AbortSignal, redirects: number): Promise<Response> {
  check(['api.github.com', 'raw.githubusercontent.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.host) && url.protocol === 'https:' && !url.username && !url.password);
  const response = await fetch(url, { redirect: 'manual', credentials: 'omit', headers: { 'User-Agent': 'Astra-Desktop/' + distributionVersion, Accept: url.host === 'api.github.com' ? 'application/vnd.github.raw+json' : '*/*' }, signal });
  const location = response.headers.get('location');
  if (location && response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    check(redirects > 0);
    return requestAsset(new URL(location, url), signal, redirects - 1);
  }
  return response;
}
async function download(url: string, max: number) {
  const response = await requestAsset(new URL(url), AbortSignal.timeout(30000), 3);
  if (!response.ok || !response.body) {
    const limited = response.headers.get('x-ratelimit-remaining') === '0';
    await response.body?.cancel();
    throw Error(limited ? 'GitHub 请求次数已达上限' : 'GitHub HTTP ' + response.status);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw Error('下载超过大小限制');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// 源码工作台使用宿主 React 与编辑器。只有随宿主审核并固定完整摘要的官方模块能运行。
const sourceHash = 'aa721f29077912adf81d810875c3957030163c99398649daf45ed63d9611e49d';
function inspectSource(index: Envelope, online: boolean) {
  check(signedBy(index, workbench.market));
  const catalog: Index = JSON.parse(Buffer.from(index.payload, 'base64').toString());
  check(catalog.channel === 'preview' && Number.isSafeInteger(catalog.sequence) && (!online || (catalog.expires > Date.now() && catalog.sequence <= Date.now() + 300000)));
  check(signedBy(catalog.release, workbench.publisher));
  const r: Release = JSON.parse(Buffer.from(catalog.release.payload, 'base64').toString());
  check(r.id === 'astra-source' && r.repository === 'skylight-f/Astra' && r.surface === 'project.source' && r.apiVersion === 1 && /^0\.1\.\d+$/.test(r.version));
  check(JSON.stringify(r.capabilities) === '["source.read","source.write"]');
  if (r.artifact.sha256 !== sourceHash) throw Error('请先更新 Astra，再安装此版本的源码工作台。');
  check(Number.isSafeInteger(r.artifact.bytes) && r.artifact.bytes > 0 && r.artifact.bytes <= limit);
  check(!catalog.revoked.some((item) => (item.id === r.id && item.version === r.version) || item.sha256 === sourceHash));
  return { version: r.version, sequence: catalog.sequence, bytes: r.artifact.bytes, commit: r.sourceCommit };
}

function validateSource(record: Installation) {
  check(typeof record.enabled === 'boolean' && typeof record.data === 'string');
  const info = inspectSource(record.index, false);
  const bytes = Buffer.from(record.data, 'base64');
  check(bytes.length === info.bytes && digest(bytes) === sourceHash);
  const { manifest, files } = JSON.parse(bytes.toString());
  check(manifest.name === 'astra-source' && manifest.version === info.version && manifest.sourceCommit === info.commit && manifest.workbench.surface === 'project.source');
  const navigation = readProjectNavigation('astra-source', 'project.source', manifest.workbench.navigation);
  check(navigation?.placement === 'left');
  return { record, info, navigation, script: String(files['source.js']), css: String(files['source.css']) };
}

function readInstalled(path: string): Installation | null | undefined {
  if (!existsSync(path)) return undefined;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    check(stat.isFile() && stat.size < limit * 2);
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

function persist(path: string, record: Installation | null) {
  const pending = path + '.' + randomUUID();
  try {
    writeFileSync(pending, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
    renameSync(pending, path);
  } finally {
    rmSync(pending, { force: true });
  }
}

export function registerOfficialWorkbench(trusted: (window: BrowserWindow) => boolean, lookup: (id: string) => Promise<ProjectGitProjectIdentity>, config: import('./gitWorkbenchHost.js').HostConfig, canChangeSource: () => boolean) {
  const path = join(app.getPath('userData'), 'official-git.json');
  let active: ReturnType<typeof validate> | undefined;
  let broken = false,
    removed = false,
    busy = false;
  let entry: string | undefined;
  // 安装状态与签名包在同一个原子快照中，离线启动也重新验签。
  try {
    const saved = readInstalled(path);
    if (saved === null) removed = true;
    else if (saved !== undefined) active = validate(saved);
  } catch {
    broken = true;
  }
  const sourcePath = join(app.getPath('userData'), 'official-source.json');
  let source: ReturnType<typeof validateSource> | undefined,
    sourceBroken = false;
  try {
    const saved = readInstalled(sourcePath);
    if (saved) source = validateSource(saved);
  } catch {
    sourceBroken = true;
  }
  const sourceUrl = () => 'astra-source-module://' + randomUUID() + '/source.js';
  let sourceEntry = source?.record.enabled ? sourceUrl() : undefined;
  protocol.handle('astra-source-module', (request) => {
    if (!source || !sourceEntry || request.method !== 'GET' || request.url !== sourceEntry) return new Response(null, { status: 404 });
    return new Response(source.script, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  });
  function activate() {
    entry = active?.record.enabled === true ? 'astra-workbench://' + randomUUID() + '/index.html' : undefined;
  }
  activate();
  const git = registerGitWorkbenchHost(trusted, lookup, () => (active?.info.apiVersion === 2 ? entry : undefined), config);
  function state() {
    const navigation = entry && active?.navigation ? [active.navigation] : [];
    if (sourceEntry && source) navigation.push(source.navigation);
    return {
      source: { entry: sourceEntry, version: source?.info.version, broken: sourceBroken, css: sourceEntry ? source?.css : undefined },
      navigation,
      apiVersion: active?.info.apiVersion,
      version: active?.info.version,
      entry,
      broken,
      removed,
    };
  }
  function save(record: Installation | null) {
    if (!git.canChange()) throw Error('Git 正在处理操作，请完成后再试。');
    const next = record ? validate(record) : undefined;
    persist(path, record);
    git.release();
    active = next;
    removed = !record;
    broken = false;
    activate();
    notify();
  }
  function notify() {
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed() && trusted(win)) win.webContents.send('astra:workbench-changed', state());
  }
  protocol.handle('astra-workbench', (request) => {
    if (active && entry && request.method === 'GET') {
      for (const name of Object.keys(types) as Asset[]) {
        if (request.url !== new URL(name, entry).href) continue;
        return new Response(active.files[name], {
          headers: {
            'Content-Type': types[name] + '; charset=utf-8',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': 'null',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; worker-src blob:; img-src data: blob:; font-src data:",
          },
        });
      }
    }
    return new Response(null, { status: 404 });
  });
  // 每个窗口只能安装本窗口最近浏览过的签名版本。
  const candidates = new WeakMap<BrowserWindow, Envelope>();
  const sourceCandidates = new WeakMap<BrowserWindow, Envelope>();
  async function changeSource(win: BrowserWindow, action: unknown, sequence: unknown) {
    let record: Installation | null;
    if (action === 'discover') {
      const bytes = await download('https://api.github.com/repos/skylight-f/AstraPlugins/contents/catalog/source-v1.json?ref=main', 65536).catch(() =>
        download('https://raw.githubusercontent.com/skylight-f/AstraPlugins/main/catalog/source-v1.json', 65536),
      );
      const index = JSON.parse(bytes.toString());
      const info = inspectSource(index, true);
      check(info.sequence >= (source?.info.sequence ?? 0));
      sourceCandidates.set(win, index);
      return info;
    }
    if (action === 'install') {
      const index = sourceCandidates.get(win);
      check(index);
      const info = inspectSource(index, true);
      check(sequence === info.sequence && info.sequence > (source?.info.sequence ?? 0));
      const data = await download('https://github.com/skylight-f/AstraPlugins/releases/download/astra-source-v' + info.version + '/astra-source-' + info.version + '.astraplugin', info.bytes);
      record = { index, data: data.toString('base64'), enabled: source?.record.enabled ?? true };
    } else if (action === 'remove') {
      check(source || sourceBroken);
      record = null;
    } else {
      check(source && (action === 'enable' || action === 'disable'));
      record = { ...source.record, enabled: action === 'enable' };
    }
    if (!canChangeSource()) throw Error('请先保存或放弃未保存的源码修改。');
    const next = record ? validateSource(record) : undefined;
    persist(sourcePath, record);
    source = next;
    sourceBroken = false;
    sourceEntry = record?.enabled ? sourceUrl() : undefined;
    sourceCandidates.delete(win);
    notify();
    return state();
  }
  ipcMain.handle('astra:workbench', async (event, action: unknown, sequence: unknown, id: unknown = 'astra-git') => {
    const win = BrowserWindow.fromWebContents(event.sender);
    check(win && trusted(win) && event.senderFrame === event.sender.mainFrame);
    if (action === 'state') return state();
    if (busy) throw Error('工作台正在处理其他请求');
    busy = true;
    try {
      if (id === 'astra-source') return await changeSource(win, action, sequence);
      check(id === 'astra-git');
      if (action === 'discover') {
        const bytes = await download(indexUrl, 65536).catch(async (error: unknown) => {
          try {
            return await download('https://raw.githubusercontent.com/skylight-f/AstraPlugins/main/catalog/workbench-v2-auto.json', 65536);
          } catch {
            throw error;
          }
        });
        const index = JSON.parse(bytes.toString());
        const info = inspect(index, true);
        check(info.sequence >= (active?.info.sequence ?? 0));
        candidates.set(win, index);
        return info;
      }
      if (action === 'install') {
        const candidate = candidates.get(win);
        check(candidate);
        const info = inspect(candidate, true);
        check(info.sequence === sequence && info.sequence > (active?.info.sequence ?? 0));
        const data = await download('https://github.com/skylight-f/AstraPlugins/releases/download/astra-git-v' + info.version + '/astra-git-' + info.version + '.astraplugin', info.bytes);
        save({ index: candidate, data: data.toString('base64'), enabled: active?.record.enabled ?? true });
      } else if (action === 'remove') {
        check(active || broken);
        save(null);
      } else {
        check(active && (action === 'enable' || action === 'disable'));
        save({ ...active.record, enabled: action === 'enable' });
      }
      return state();
    } finally {
      busy = false;
    }
  });
}
