import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { accessSync, constants, type Dirent } from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { DwsCliInstallProgress } from '@astra/shared';

/** 钉钉官方 DWS CLI 的发布仓库。 */
const repository = 'DingTalk-Real-AI/dingtalk-workspace-cli';

/** 归档与校验和的最大字节数，限制暂存空间。 */
const maximumArchiveBytes = 512 * 1024 * 1024;
const maximumChecksumBytes = 1024 * 1024;
const maximumVersionBytes = 64 * 1024;

/** 只允许访问官方发布域及重定向后的对象存储域。 */
const sourceHosts = {
  github: new Set(['api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'github-releases.githubusercontent.com']),
  gitee: new Set(['gitee.com', 'foruda.gitee.com']),
} as const;

type ReleaseSource = keyof typeof sourceHosts;

/** Astra 仅使用自己的 DWS 路径，避免与用户通过 PATH 安装的版本冲突。 */
function managedCommand(dataRoot: string): string {
  return join(dataRoot, 'dws', 'bin', process.platform === 'win32' ? 'dws.exe' : 'dws');
}

/** 按绝对路径读取已安装的受管 CLI，检查是否可执行。 */
export function readManagedDwsCli(dataRoot: string): string | null {
  const command = managedCommand(dataRoot);
  try {
    accessSync(command, constants.X_OK);
    return command;
  } catch {
    return null;
  }
}

/** 按当前平台选择官方归档的目标名。 */
function releaseTarget(): { os: 'darwin' | 'windows' | 'linux'; arch: 'amd64' | 'arm64'; extension: string } | null {
  if (!['darwin', 'win32', 'linux'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch)) return null;
  const os = process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'windows' : 'linux';
  return { os, arch: process.arch === 'x64' ? 'amd64' : 'arm64', extension: os === 'windows' ? 'zip' : 'tar.gz' };
}

/** 官方发布资产地址；Gitee 作为 GitHub 不可达时的后备镜像。 */
function assetUrl(source: ReleaseSource, version: string, asset: string): string {
  const base = source === 'github' ? `https://github.com/${repository}/releases/download` : `https://gitee.com/${repository}/releases/download`;
  return `${base}/${encodeURIComponent(version)}/${encodeURIComponent(asset)}`;
}

function versionUrl(source: ReleaseSource): string {
  return source === 'github' ? `https://api.github.com/repos/${repository}/releases/latest` : `https://gitee.com/api/v5/repos/${repository}/releases/latest`;
}

/** 固定 HTTPS 来源，禁止跳转到白名单之外的主机。 */
async function guardedFetch(url: string, signal: AbortSignal, hosts: ReadonlySet<string>): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch (cause) {
    if (signal.aborted) throw new Error('准备 DWS CLI 超时或已取消。', { cause });
    throw new Error('无法连接 DWS CLI 发布服务，请检查网络后重试。', { cause });
  }
  let parsed: URL;
  try {
    parsed = new URL(response.url || url);
  } catch {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('DWS CLI 发布地址无法识别。');
  }
  if (parsed.protocol !== 'https:' || !hosts.has(parsed.hostname)) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('DWS CLI 下载地址不在允许来源内。');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`DWS CLI 发布服务返回 HTTP ${response.status}。`);
  }
  return response;
}

/** 按实际读取的字节限制下载大小，包括没有 Content-Length 的响应。 */
async function* responseBytes(response: Response, maximumBytes: number): AsyncGenerator<Uint8Array> {
  if (!response.body) throw new Error('DWS CLI 下载响应为空。');
  const reader = response.body.getReader();
  let remaining = maximumBytes;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      remaining -= chunk.value.byteLength;
      if (remaining < 0) throw new Error('DWS CLI 下载内容超过大小上限。');
      yield chunk.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function fetchText(url: string, signal: AbortSignal, hosts: ReadonlySet<string>, maximumBytes: number): Promise<string> {
  const response = await guardedFetch(url, signal, hosts);
  const chunks: Buffer[] = [];
  for await (const chunk of responseBytes(response, maximumBytes)) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

/** 从官方发布接口读取版本号，先 GitHub 后 Gitee。 */
async function fetchLatestVersion(signal: AbortSignal): Promise<string> {
  for (const source of ['github', 'gitee'] as const) {
    if (signal.aborted) break;
    try {
      const text = await fetchText(versionUrl(source), signal, sourceHosts[source], maximumVersionBytes);
      const tag = (JSON.parse(text) as { tag_name?: unknown }).tag_name;
      if (typeof tag === 'string' && /^[vV]?[\w.+-]{1,64}$/u.test(tag.trim())) return tag.trim();
    } catch (cause) {
      if (signal.aborted) throw cause;
    }
  }
  throw new Error('无法获取 DWS CLI 版本号，请检查网络后重试。');
}

/** 下载归档并流式校验 SHA-256，进度按实际读取字节报告。 */
async function downloadArchive(url: string, target: string, checksum: string, signal: AbortSignal, report: (progress: DwsCliInstallProgress) => void, hosts: ReadonlySet<string>): Promise<void> {
  const response = await guardedFetch(url, signal, hosts);
  /** 自动解压的响应字节与压缩总量不兼容，无法据此计算百分比。 */
  const encoding = response.headers.get('content-encoding')?.toLowerCase();
  const contentLength = Number(response.headers.get('content-length'));
  const totalBytes = (!encoding || encoding === 'identity') && Number.isSafeInteger(contentLength) && contentLength > 0 && contentLength <= maximumArchiveBytes ? contentLength : null;
  report({ stage: 'downloading', receivedBytes: 0, totalBytes });
  const digest = createHash('sha256');
  async function* payload() {
    let receivedBytes = 0;
    for await (const chunk of responseBytes(response, maximumArchiveBytes)) {
      digest.update(chunk);
      yield chunk;
      receivedBytes += chunk.byteLength;
      report({ stage: 'downloading', receivedBytes, totalBytes: totalBytes !== null && receivedBytes <= totalBytes ? totalBytes : null });
    }
  }
  await pipeline(payload(), createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal });
  report({ stage: 'verifying' });
  if (digest.digest('hex').toLowerCase() !== checksum.toLowerCase()) throw new Error('DWS CLI 下载校验失败，请重试。');
}

/** 在受限深度内查找归档解出的 CLI 二进制，兼容顶层目录和直接放置两种布局。 */
async function findBinary(directory: string, name: string, depth = 0): Promise<string | null> {
  if (depth > 4) return null;
  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries.slice(0, 2000)) {
    const path = join(directory, entry.name);
    if (entry.isFile() && entry.name === name) return path;
  }
  for (const entry of entries.slice(0, 2000)) {
    if (entry.isDirectory()) {
      const found = await findBinary(join(directory, entry.name), name, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/** 用系统 tar 解压到临时目录，只发布校验通过后的单个二进制。 */
async function extractBinary(archive: string, command: string, signal: AbortSignal, os: 'darwin' | 'windows' | 'linux', staging: string): Promise<void> {
  const output = join(staging, `extract-${process.pid}-${Math.random().toString(36).slice(2)}`);
  await mkdir(output, { recursive: true });
  /** Windows 自带 bsdtar 支持 zip；其他平台使用系统 tar 读取 tar.gz。 */
  const tar = os === 'windows' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
  const args = os === 'windows' ? ['-xf', archive, '-C', output] : ['-xzf', archive, '-C', output];
  const child = spawn(tar, args, { stdio: ['ignore', 'ignore', 'pipe'], signal });
  let diagnostics = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    diagnostics += chunk.toString('utf8').slice(0, 1024);
  });
  const completed = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`无法从 DWS CLI 发布包解出可执行文件。${diagnostics.slice(0, 200)}`))));
  });
  await completed;
  const found = await findBinary(output, process.platform === 'win32' ? 'dws.exe' : 'dws');
  if (!found) throw new Error('DWS CLI 发布包中没有找到可执行文件。');
  await chmod(found, 0o700);
  signal.throwIfAborted();
  await rename(found, command);
}

/** 从官方归档获取并校验 SHA-256，同一磁盘上原子发布到 Astra 的安装目录。 */
export async function installManagedDws(dataRoot: string, cancellation: AbortSignal, report: (progress: DwsCliInstallProgress) => void): Promise<void> {
  if (readManagedDwsCli(dataRoot)) return;
  const target = releaseTarget();
  if (!target) throw new Error('DWS CLI 托管安装支持 macOS、Windows 与 Linux 的 x64 和 ARM64。');
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(5 * 60_000)]);
  const version = await fetchLatestVersion(signal);
  const archiveName = `dws-${target.os}-${target.arch}.${target.extension}`;
  const command = managedCommand(dataRoot);
  await mkdir(dirname(command), { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(dirname(command), '.install-'));
  try {
    let lastError: unknown;
    for (const source of ['github', 'gitee'] as const) {
      if (signal.aborted) throw new Error('安装已取消。');
      const archive = join(staging, `${source}-${archiveName}`);
      try {
        const checksumText = await fetchText(assetUrl(source, version, 'checksums.txt'), signal, sourceHosts[source], maximumChecksumBytes);
        const checksum = checksumText
          .split(/\r?\n/u)
          .map((line) => line.trim().split(/\s+/u))
          .find((parts) => parts.length >= 2 && parts[1]?.replace(/^\*/u, '') === archiveName)?.[0];
        if (!checksum || !/^[a-f0-9]{64}$/iu.test(checksum)) throw new Error('DWS CLI 官方校验清单缺少当前平台的校验值。');
        await downloadArchive(assetUrl(source, version, archiveName), archive, checksum, signal, report, sourceHosts[source]);
        report({ stage: 'installing' });
        await extractBinary(archive, command, signal, target.os, staging);
        return;
      } catch (cause) {
        if (signal.aborted) throw cause;
        lastError = cause;
        await rm(archive, { force: true }).catch(() => undefined);
      }
    }
    throw lastError instanceof Error ? lastError : new Error('下载 DWS CLI 失败，请检查网络后重试。');
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
