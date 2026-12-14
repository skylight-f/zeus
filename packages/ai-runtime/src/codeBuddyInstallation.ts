import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { findExecutable } from './commandExecution.js';

/** 腾讯官方 CodeBuddy CLI 安装脚本使用的发布源。 */
const releaseOrigin = 'https://acc-1258344699.cos.accelerate.myqcloud.com/@tencent-ai/codebuddy-code/releases';

/** 官方独立 CLI 下载的最大字节数，限制暂存空间。 */
const maximumArchiveBytes = 512 * 1024 * 1024;

/** 官方 checksums.txt 的最大字节数，避免异常响应占用内存。 */
const maximumChecksumBytes = 1024 * 1024;

/** Astra 仅使用自己的 CodeBuddy 路径，避免与用户通过 PATH 安装的版本冲突。 */
function managedCommand(dataRoot: string): string {
  return join(dataRoot, 'codebuddy', 'bin', process.platform === 'win32' ? 'codebuddy.exe' : 'codebuddy');
}

/** 按绝对路径读取已安装的受管 CLI，检查是否可执行。 */
export function readManagedCodeBuddy(dataRoot: string): string | null {
  return findExecutable(managedCommand(dataRoot));
}

/** 下载时报告实际字节数，未知总量用 null。 */
export type CodeBuddyInstallProgress = { stage: 'preparing' | 'verifying' | 'installing' } | { stage: 'downloading'; receivedBytes: number; totalBytes: number | null };

/** 按当前平台选择官方归档的目标名，仅支持桌面端发布的 macOS 与 Windows。 */
function releaseTarget(): { os: 'darwin' | 'windows'; arch: 'arm64' | 'x86_64'; suffix: string } | null {
  if (!['darwin', 'win32'].includes(process.platform) || !['arm64', 'x64'].includes(process.arch)) return null;
  const os = process.platform === 'darwin' ? 'darwin' : 'windows';
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  /** 官方 Windows 仅发布 x86_64 归档，Apple Silicon 与 Intel 分别提供原生包。 */
  const targetArch = os === 'windows' ? 'x86_64' : arch;
  return { os, arch, suffix: `${os === 'darwin' ? 'Darwin' : 'Windows'}_${targetArch}` };
}

/** 获取官方资产并校验 SHA-256，同一磁盘上原子发布到 Astra 的安装目录。 */
export async function installManagedCodeBuddy(dataRoot: string, cancellation: AbortSignal, report: (progress: CodeBuddyInstallProgress) => void): Promise<void> {
  if (readManagedCodeBuddy(dataRoot)) return;
  const target = releaseTarget();
  if (!target) throw new Error('CodeBuddy 托管安装支持 macOS 和 Windows 的 x64 与 ARM64。');
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(5 * 60_000)]);
  const origin = new URL(`${releaseOrigin}/`);
  const version = (await fetchReleaseText(new URL('latest', origin), signal)).trim();
  if (!/^[\w.+-]{1,64}$/u.test(version)) throw new Error('CodeBuddy 官方版本号无法识别，请重试。');
  const archiveName = `codebuddy-code_${target.suffix}.${target.os === 'darwin' ? 'tar.gz' : 'zip'}`;
  const downloadRoot = new URL(`download/${encodeURIComponent(version)}/`, origin);
  const checksumText = await fetchReleaseText(new URL('checksums.txt', downloadRoot), signal, maximumChecksumBytes);
  const checksumLine = checksumText
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.endsWith(`  ${archiveName}`));
  const checksum = checksumLine?.split(/\s+/u)[0];
  if (!checksum || !/^[a-f0-9]{64}$/iu.test(checksum)) throw new Error('CodeBuddy 官方校验清单缺少当前平台的校验值。');

  const command = managedCommand(dataRoot);
  const directory = dirname(command);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(directory, '.install-'));
  try {
    const archive = join(staging, archiveName);
    report({ stage: 'downloading', receivedBytes: 0, totalBytes: null });
    const response = await fetchRelease(new URL(encodeURIComponent(archiveName), downloadRoot), signal);
    /** 自动解压的响应字节与压缩总量不兼容，无法据此计算百分比。 */
    const encoding = response.headers.get('content-encoding')?.toLowerCase();
    const contentLength = Number(response.headers.get('content-length'));
    const totalBytes = (!encoding || encoding === 'identity') && Number.isSafeInteger(contentLength) && contentLength > 0 && contentLength <= maximumArchiveBytes ? contentLength : null;
    const digest = createHash('sha256');
    /** 将原始下载字节同步计入校验，无需把整个程序读入内存。 */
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
    if (digest.digest('hex').toLowerCase() !== checksum.toLowerCase()) throw new Error('CodeBuddy 下载校验失败，请重试。');

    report({ stage: 'installing' });
    const executable = join(staging, process.platform === 'win32' ? 'codebuddy.exe' : 'codebuddy');
    await extractCliBinary(archive, executable, signal, target.os);
    signal.throwIfAborted();
    await chmod(executable, 0o700);
    await rename(executable, command);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** 下载固定的官方 HTTPS 文本，禁止跳转到其他来源。 */
async function fetchReleaseText(url: URL, signal: AbortSignal, maximumBytes = 8 * 1024): Promise<string> {
  const response = await fetchRelease(url, signal);
  const chunks: Buffer[] = [];
  for await (const chunk of responseBytes(response, maximumBytes)) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

/** 下载固定的官方 HTTPS 地址，禁止跳转到其他来源。 */
async function fetchRelease(url: URL, signal: AbortSignal): Promise<Response> {
  const response = await fetch(url, { redirect: 'error', signal }).catch((cause: unknown) => {
    if (signal.aborted) throw new Error('准备 CodeBuddy CLI 超时或已取消。', { cause });
    throw new Error('无法连接 CodeBuddy 官方发布服务。', { cause });
  });
  if (response.ok) return response;
  await response.body?.cancel();
  throw new Error(`CodeBuddy 官方发布服务返回 HTTP ${response.status}。`);
}

/** 按实际读取的字节限制下载大小，包括没有 Content-Length 的响应。 */
async function* responseBytes(response: Response, maximumBytes: number): AsyncGenerator<Uint8Array> {
  if (!response.body) throw new Error('CodeBuddy 下载响应为空。');
  const reader = response.body.getReader();
  let remaining = maximumBytes;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      remaining -= chunk.value.byteLength;
      if (remaining < 0) throw new Error('CodeBuddy 下载内容超过大小上限。');
      yield chunk.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** 从官方归档只提取 CLI 入口到指定文件，不把 vendor 目录写入 Astra 数据目录。 */
async function extractCliBinary(archive: string, target: string, signal: AbortSignal, os: 'darwin' | 'windows'): Promise<void> {
  /** Windows 系统自带 bsdtar 支持 zip；macOS 使用系统 tar 读取 tar.gz。 */
  const tar = os === 'windows' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
  const args = os === 'windows' ? ['-xf', archive, '-C', dirname(target), 'codebuddy.exe'] : ['-xOzf', archive, 'codebuddy'];
  const child = spawn(tar, args, { stdio: ['ignore', 'pipe', 'ignore'], signal });
  const completed = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('无法从 CodeBuddy 发布包解出 CLI。'));
    });
  });
  if (os === 'windows') {
    /** 提取到目录时无需读取标准输出，仍消费管道避免缓冲区阻塞。 */
    child.stdout.resume();
    await completed;
    return;
  }
  try {
    await Promise.all([pipeline(child.stdout, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal }), completed]);
  } catch (error) {
    child.kill();
    throw error;
  }
}
