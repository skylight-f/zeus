import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { findExecutable } from './commandExecution.js';

/** 豆包 CLI 官方 npm 包的最新版本元数据。 */
const registryLatestUrl = 'https://registry.npmjs.org/@bytedance/doubao-cli/latest';
/** 官方 npm 包只包含安装脚本与平台清单，限制大小避免异常响应占用空间。 */
const maximumPackageBytes = 16 * 1024 * 1024;
/** 平台归档解压后约 150 MB，限制下载上限。 */
const maximumArchiveBytes = 512 * 1024 * 1024;

/** Astra 仅使用自己的豆包 CLI 路径，避免与用户通过 PATH 安装的版本冲突。 */
function managedDirectory(dataRoot: string): string {
  return join(dataRoot, 'doubao');
}

function managedCommand(dataRoot: string): string {
  return join(managedDirectory(dataRoot), 'current', process.platform === 'win32' ? 'doubao.exe' : 'doubao');
}

/** 按绝对路径读取已安装的 CLI，检查其存在且可执行。 */
export function readManagedDoubao(dataRoot: string): string | null {
  return findExecutable(managedCommand(dataRoot));
}

/** 下载时报告实际字节数，未知总量用 null。 */
export type DoubaoInstallProgress = { stage: 'preparing' | 'verifying' | 'installing' } | { stage: 'downloading'; receivedBytes: number; totalBytes: number | null };

interface DoubaoArtifact {
  version: string;
  archiveUrl: string;
  sha256: string;
  root: string;
}

/** 当前平台是否由豆包官方发布清单提供原生二进制。 */
export function doubaoPlatformSupported(): boolean {
  const target = `${process.platform}-${process.arch}`;
  return target === 'darwin-arm64' || target === 'win32-x64' || target === 'linux-x64';
}

/** 从官方 npm 包读取对应平台的原生归档与校验值。 */
async function readArtifact(signal: AbortSignal, report: (progress: DoubaoInstallProgress) => void): Promise<DoubaoArtifact> {
  report({ stage: 'preparing' });
  const metadataResponse = await fetchRelease(new URL(registryLatestUrl), signal);
  const metadata = (await metadataResponse.json()) as { version?: unknown; dist?: { tarball?: unknown } };
  const version = typeof metadata.version === 'string' ? metadata.version : '';
  const tarballValue = metadata.dist?.tarball;
  if (!/^[\w.+-]{1,64}$/u.test(version) || typeof tarballValue !== 'string') throw new Error('豆包 CLI 官方包元数据无法识别，请重试。');
  const tarballUrl = URL.parse(tarballValue);
  if (!tarballUrl || tarballUrl.protocol !== 'https:' || tarballUrl.username || tarballUrl.password) throw new Error('豆包 CLI 官方包下载地址无效。');

  const packageResponse = await fetchRelease(tarballUrl, signal);
  const packageChunks: Buffer[] = [];
  for await (const chunk of responseBytes(packageResponse, maximumPackageBytes)) packageChunks.push(Buffer.from(chunk));
  const packageDirectory = await mkdtemp(join(tmpdir(), 'astra-doubao-'));
  const packageFile = join(packageDirectory, 'package.tgz');
  try {
    await writeFile(packageFile, Buffer.concat(packageChunks), { mode: 0o600 });
    const manifestText = await new Promise<string>((resolve, reject) => {
      execFile(
        process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar',
        ['-xOzf', packageFile, 'package/artifacts.json'],
        { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, signal },
        (error, stdout) => {
          if (error) reject(error);
          else resolve(stdout);
        },
      );
    });
    const manifest = JSON.parse(manifestText) as { version?: unknown; platforms?: Record<string, { url?: unknown; sha256?: unknown; root?: unknown }> };
    const target = `${process.platform}-${process.arch}`;
    const artifact = manifest.platforms?.[target];
    if (
      manifest.version !== version ||
      !artifact ||
      typeof artifact.url !== 'string' ||
      typeof artifact.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/iu.test(artifact.sha256) ||
      typeof artifact.root !== 'string' ||
      !/^[\w.-]{1,128}$/u.test(artifact.root)
    ) {
      throw new Error('豆包 CLI 官方清单缺少当前平台的归档或校验值。');
    }
    const archiveUrl = URL.parse(artifact.url);
    if (!archiveUrl || archiveUrl.protocol !== 'https:' || archiveUrl.username || archiveUrl.password) throw new Error('豆包 CLI 平台归档下载地址无效。');
    return { version, archiveUrl: archiveUrl.href, sha256: artifact.sha256, root: artifact.root };
  } finally {
    await rm(packageDirectory, { recursive: true, force: true });
  }
}

/** 获取并校验官方归档，解压到 Astra 数据根内的受管目录。 */
export async function installManagedDoubao(dataRoot: string, cancellation: AbortSignal, report: (progress: DoubaoInstallProgress) => void): Promise<void> {
  if (readManagedDoubao(dataRoot)) return;
  if (!doubaoPlatformSupported()) {
    throw new Error('豆包 CLI 官方当前只支持 macOS ARM64、Windows x64 与 Linux x64。');
  }
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(10 * 60_000)]);
  const artifact = await readArtifact(signal, report);
  const directory = managedDirectory(dataRoot);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(directory, '.install-'));
  try {
    const archive = join(staging, process.platform === 'win32' ? 'doubao.zip' : 'doubao.tar.gz');
    report({ stage: 'downloading', receivedBytes: 0, totalBytes: null });
    const response = await fetchRelease(new URL(artifact.archiveUrl), signal);
    const encoding = response.headers.get('content-encoding')?.toLowerCase();
    const contentLength = Number(response.headers.get('content-length'));
    const totalBytes = (!encoding || encoding === 'identity') && Number.isSafeInteger(contentLength) && contentLength > 0 && contentLength <= maximumArchiveBytes ? contentLength : null;
    const digest = createHash('sha256');
    async function* hashPayload() {
      let receivedBytes = 0;
      for await (const chunk of responseBytes(response, maximumArchiveBytes)) {
        digest.update(chunk);
        yield chunk;
        receivedBytes += chunk.byteLength;
        report({ stage: 'downloading', receivedBytes, totalBytes: totalBytes !== null && receivedBytes <= totalBytes ? totalBytes : null });
      }
    }
    await pipeline(hashPayload(), createWriteStream(archive, { flags: 'wx', mode: 0o600 }), { signal });
    report({ stage: 'verifying' });
    if (digest.digest('hex').toLowerCase() !== artifact.sha256.toLowerCase()) throw new Error('豆包 CLI 下载校验失败，请重试。');

    report({ stage: 'installing' });
    const targetDirectory = join(staging, 'unpacked');
    await mkdir(targetDirectory, { mode: 0o700 });
    await validateArchiveEntries(archive, artifact.root, signal);
    await extractArchive(archive, targetDirectory, signal);
    const extracted = join(targetDirectory, artifact.root);
    const executable = join(extracted, process.platform === 'win32' ? 'doubao.exe' : 'doubao');
    const info = await stat(executable).catch(() => null);
    if (!info?.isFile()) throw new Error('豆包 CLI 归档缺少主程序。');
    if (process.platform !== 'win32') await chmod(executable, 0o700);
    const current = join(directory, 'current');
    await rm(current, { recursive: true, force: true });
    await rename(extracted, current);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function archiveTar(): string {
  return process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
}

/** 仅接受单个顶层目录且无绝对路径或上级引用的官方归档。 */
async function validateArchiveEntries(archive: string, root: string, signal: AbortSignal): Promise<void> {
  const output = await new Promise<string>((resolve, reject) => {
    execFile(archiveTar(), ['-tf', archive], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, signal }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
  for (const line of output.split(/\r?\n/u)) {
    if (!line || line === '.' || line === './') continue;
    const name = line.replace(/^(?:\.\/)+/u, '');
    // eslint-disable-next-line no-control-regex -- 拒绝归档路径中的控制字符。
    if (/[\\:\x00-\x1f]/u.test(name) || name.startsWith('/') || name.split('/').some((part) => part === '..' || part === '.')) throw new Error(`豆包 CLI 归档路径不安全：${name}`);
    if (name !== root && !name.startsWith(`${root}/`)) throw new Error(`豆包 CLI 归档目录与清单不一致：${name}`);
  }
}

async function extractArchive(archive: string, destination: string, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(archiveTar(), ['-xf', archive, '-C', destination], { stdio: ['ignore', 'ignore', 'ignore'], signal });
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error('无法解压豆包 CLI 官方归档。'))));
  });
}

async function fetchRelease(url: URL, signal: AbortSignal): Promise<Response> {
  const response = await fetch(url, { redirect: 'error', signal }).catch((cause: unknown) => {
    if (signal.aborted) throw new Error('准备豆包 CLI 超时或已取消。', { cause });
    throw new Error('无法连接豆包 CLI 官方发布服务。', { cause });
  });
  if (response.ok) return response;
  await response.body?.cancel();
  throw new Error(`豆包 CLI 官方发布服务返回 HTTP ${response.status}。`);
}

async function* responseBytes(response: Response, maximumBytes: number): AsyncGenerator<Uint8Array> {
  if (!response.body) throw new Error('豆包 CLI 下载响应为空。');
  const reader = response.body.getReader();
  let remaining = maximumBytes;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      remaining -= chunk.value.byteLength;
      if (remaining < 0) throw new Error('豆包 CLI 下载内容超过大小上限。');
      yield chunk.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
