import { distributionAppName, astraDistribution } from './desktopDistribution.js';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants, createReadStream, existsSync, realpathSync } from 'node:fs';
import { access, chmod, lstat, mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { addAbortSignal, Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { ensurePrivatePathSync, publishFileSync } from '@astra/storage/platform-security';
import { userFacingErrorCause, type UserFacingErrorCause } from '@astra/shared';
import { createLegacyFlatAstraDataLayout, createAstraDataLayout } from '@astra/local-server/astra-data-layout';
import { isTrustedReleaseResponseUrl, readReleaseUpdateStatus, releaseArtifactDownloadUrls } from '@astra/local-server/release-core';
import { installWindowsRelease, openWindowsRecoveryInstaller, verifyWindowsReleaseSignature } from './windowsReleaseInstaller.js';
import { executionHostProtocolVersion } from './executionHostProtocol.js';
import { releaseInstallerProtocolVersion, releaseInstallerResultPath, writeReleaseInstallerBootstrap } from './releaseInstallerProtocol.js';

const execFile = promisify(execFileCallback);
const maximumUpdateBytes = 2 * 1024 * 1024 * 1024;
const installerReadyTimeoutMs = 10_000;
const installerPollIntervalMs = 100;

/** 更新请求可注入原生请求实现，隔离验证无需修改全局网络。 */
type ReleaseNetworkRequest = (options: Electron.ClientRequestConstructorOptions) => Electron.ClientRequest | Promise<Electron.ClientRequest>;

export interface DesktopReleaseUpdateStatus {
  status: 'up_to_date' | 'available' | 'unavailable';
  currentVersion: string;
  latestVersion: string;
  channel: 'stable' | 'preview';
  releasePageUrl: string;
  releaseNotes?: string;
  artifact: {
    arch: 'arm64' | 'x64';
    /** 安装器类型严格匹配本机平台。 */
    kind: 'dmg' | 'exe';
    /** 原有 macOS 清单允许缺省平台。 */
    platform?: 'darwin' | 'win32';
    fileName: string;
    sha256: string;
    sizeBytes: number | null;
    downloadUrl: string;
  } | null;
  executionHostProtocolVersion: number;
  automaticInstallEnabled: boolean;
  recommendedAction: 'none' | 'open_download_page' | 'download_and_install';
  label: string;
  reason: string;
  /** 保留本地服务返回的脱敏错误链，原生更新窗口据此解释原因。 */
  error?: UserFacingErrorCause;
  checkedAt: string;
  executionHost?: unknown;
}

export interface DesktopReleaseUpdateOperation {
  accepted: boolean;
  update: DesktopReleaseUpdateStatus;
  reason: string;
  /** 下载完成与用户同意退出是不同事实，取消重启后仍保留已准备的更新。 */
  restartAccepted?: boolean;
}

/** 直接更新只报告真实收到的字节；校验期间不伪造下载进度。 */
export interface ReleaseDownloadProgress {
  phase: 'downloading' | 'reconnecting' | 'verifying';
  downloadedBytes?: number;
  totalBytes?: number;
  /** 仅凭相邻采样间隔计算，避免把等待响应头的时间算进下载速度。 */
  bytesPerSecond?: number;
}

/** 需要手动安装的明确条件，不将这些条件显示为下载失败。 */
export type ReleaseManualInstallReason = 'release' | 'protocol' | 'location' | 'signature';

export interface CreateReleaseUpdateServiceOptions {
  userDataPath: string;
  currentAppPath: string;
  currentExecutablePath: string;
  currentAppVersion: string;
  localServerConfig: () => { baseUrl: string; apiToken: string };
  isPackaged: boolean;
  testMode: boolean;
  allowUntrustedTestUpdate: boolean;
  /** 隔离验收的清单地址仍经过共享来源校验，正式应用使用官方地址。 */
  releaseUpdateManifestUrl?: string;
  /** macOS 打开已校验的 DMG；Windows 无法原位升级时定位安装包，退出后仍可从文件管理器启动。 */
  openDownloadedArtifact: (path: string) => Promise<void>;
  /** Windows 退出失败时必须等待 cancel 的持久撤销回执，再接受后续退出。 */
  onInstallReady: (activate: () => void | Promise<void>, cancel?: () => Promise<void>) => Promise<boolean>;
}

interface PreparedUpdate {
  update: DesktopReleaseUpdateStatus;
  artifactPath: string;
}

interface PreparedInstallerHandoff {
  updateVersion: string;
  artifactSha256: string;
  bootstrapPath: string;
  transactionId: string;
  activationStarted: boolean;
  /** 只清理由本服务创建且尚未启动安装器的暂存应用。 */
  stagedAppPath: string;
}

export interface ReleaseUpdateService {
  check(): Promise<DesktopReleaseUpdateStatus>;
  /** 安装阶段取回并复验已下载的文件，不重新读取远端或接管安装管理记录。 */
  downloadedArtifactPath(update: DesktopReleaseUpdateStatus): Promise<string>;
  /** 查询直接安装条件，正式包始终保留签名、公证和可写位置约束。 */
  manualInstallReason(update: DesktopReleaseUpdateStatus): Promise<ReleaseManualInstallReason | null>;
  download(onProgress?: (progress: ReleaseDownloadProgress) => void): Promise<DesktopReleaseUpdateOperation>;
  /** 打开前复验当前发布清单和缓存，不执行应用替换或退出。 */
  openDownloaded(): Promise<DesktopReleaseUpdateOperation>;
  install(): Promise<DesktopReleaseUpdateOperation>;
  /** 打开已验证的上版 Windows 安装器供用户显式恢复。 */
  openRecoveryInstaller(): Promise<void>;
}

/**
 * 执行宿主可能仍从旧 App 备份运行；只有宿主完成最终关闭后，Main 才能清理这些受控备份。
 */
export async function cleanupStaleReleaseBackups(currentAppPath: string): Promise<string[]> {
  const appName = basename(currentAppPath, '.app');
  if (!appName || basename(currentAppPath) !== `${appName}.app`) throw new Error('Astra App 路径无效，不能清理升级备份。');
  const parent = dirname(currentAppPath);
  const prefix = `.${appName}.backup-`;
  const suffix = '.app';
  const removed: string[] = [];
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !entry.name.startsWith(prefix) || !entry.name.endsWith(suffix)) continue;
    const transactionId = entry.name.slice(prefix.length, -suffix.length);
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(transactionId)) continue;
    const backupPath = join(parent, entry.name);
    const backupStat = await lstat(backupPath);
    if (!backupStat.isDirectory() || backupStat.isSymbolicLink()) continue;
    await rm(backupPath, { recursive: true, force: false });
    removed.push(backupPath);
  }
  return removed;
}

/** Main 负责下载与安装准备；真正替换 App 的动作交给脱离界面生命周期的辅助进程。 */
export function createReleaseUpdateService(options: CreateReleaseUpdateServiceOptions): ReleaseUpdateService {
  let prepared: PreparedUpdate | null = null;
  let preparedInstallerHandoff: PreparedInstallerHandoff | null = null;
  let operationChain: Promise<DesktopReleaseUpdateOperation> | null = null;
  /** 菜单、设置页与定时检查只合并并发读取，下载和安装仍独立复验。 */
  let checking: Promise<DesktopReleaseUpdateStatus> | undefined;
  /** 恢复与下载、安装互斥，不能借用另一个操作的成功结果。 */
  let recoveryRunning = false;

  function exclusive(operation: () => Promise<DesktopReleaseUpdateOperation>): Promise<DesktopReleaseUpdateOperation> {
    if (recoveryRunning) return Promise.reject(new Error('恢复安装正在进行，请等待当前操作完成。'));
    if (operationChain) return operationChain;
    operationChain = operation().finally(() => {
      operationChain = null;
    });
    return operationChain;
  }

  return {
    check: () => {
      checking ??= readDesktopReleaseUpdateStatus(options).finally(() => {
        checking = undefined;
      });
      return checking;
    },
    downloadedArtifactPath: async (update) => {
      assertDownloadAllowed(update, options);
      if (!prepared || prepared.update.latestVersion !== update.latestVersion || prepared.update.artifact?.sha256 !== update.artifact!.sha256) throw new Error('未找到当前版本已下载的更新包，请重新下载。');
      if (!(await verifyExistingArtifact(prepared.artifactPath, update.artifact!.sha256, update.artifact!.sizeBytes))) throw new Error('已下载的更新包已变化或不完整，请重新下载。');
      return prepared.artifactPath;
    },
    openRecoveryInstaller: async () => {
      if (operationChain || recoveryRunning) throw new Error('下载或安装操作正在进行，不能同时开始恢复。');
      recoveryRunning = true;
      try {
        await openWindowsRecoveryInstaller(options);
      } finally {
        recoveryRunning = false;
      }
    },
    manualInstallReason: (update) => manualInstallReason(update, options),
    download: (onProgress) =>
      exclusive(async () => {
        const update = await readDesktopReleaseUpdateStatus(options);
        assertDownloadAllowed(update, options);
        await discardOutdatedHandoff(update);
        const artifact = update.artifact!;
        const dataLayout = existsSync(join(options.userDataPath, 'data')) ? createAstraDataLayout(options.userDataPath) : createLegacyFlatAstraDataLayout(options.userDataPath);
        const downloadDirectory = join(dataLayout.releaseUpdates, 'downloads', update.latestVersion);
        await mkdir(downloadDirectory, { recursive: true, mode: 0o700 });
        if (process.platform === 'win32') ensurePrivatePathSync(downloadDirectory, 'directory');
        else await chmod(downloadDirectory, 0o700);
        const artifactPath = join(downloadDirectory, artifact.fileName);
        await downloadVerifiedArtifact({
          version: update.latestVersion,
          fileName: artifact.fileName,
          url: artifact.downloadUrl,
          targetPath: artifactPath,
          expectedSha256: artifact.sha256,
          expectedSizeBytes: artifact.sizeBytes,
          testMode: options.testMode && options.allowUntrustedTestUpdate,
          onProgress,
        });
        // Windows 只有通过既有签名策略的包才能进入“等待重启”，未签名包仍要求明确交互安装。
        if (process.platform === 'win32' && !(options.testMode && options.allowUntrustedTestUpdate))
          await verifyWindowsReleaseSignature(artifactPath, options.currentExecutablePath, { allowUnsignedInstaller: !update.automaticInstallEnabled });
        prepared = { update, artifactPath };
        return {
          accepted: true,
          update,
          reason: '更新包已下载并通过 SHA-256 校验，等待你选择安装操作。',
        };
      }),
    openDownloaded: () =>
      exclusive(async () => {
        /** 发布变化后只提示重新准备，不能打开之前下载的旧包。 */
        const update = await readDesktopReleaseUpdateStatus(options);
        assertDownloadAllowed(update, options);
        if (!prepared || prepared.update.latestVersion !== update.latestVersion || prepared.update.artifact?.sha256 !== update.artifact!.sha256) {
          return { accepted: false, update, reason: '已下载更新与当前发布清单不一致，请重新下载。' };
        }
        if (!(await verifyExistingArtifact(prepared.artifactPath, update.artifact!.sha256, update.artifact!.sizeBytes))) throw new Error('已预取的更新包已变化或不完整，请重新下载。');
        // 旧窗口或调用方仍可能发送“打开安装包”；支持原位升级时同样先接管安装再退出。
        if (process.platform === 'win32' && !(await manualInstallReason(update, options))) return requestWindowsInstall(update, prepared.artifactPath);
        // Windows 自动安装开关直接来自清单 signed；手动打开仍拒绝坏签名和签名信任降级。
        if (process.platform === 'win32' && !(options.testMode && options.allowUntrustedTestUpdate))
          await verifyWindowsReleaseSignature(prepared.artifactPath, options.currentExecutablePath, { allowUnsignedInstaller: !update.automaticInstallEnabled });
        await options.openDownloadedArtifact(prepared.artifactPath);
        return { accepted: true, update, reason: process.platform === 'win32' ? '已请求在文件管理器中显示安装包；退出 Astra 后仍可运行安装器。' : '已请求系统打开安装包，请按提示完成手动安装。' };
      }),
    install: () =>
      exclusive(async () => {
        const update = await readDesktopReleaseUpdateStatus(options);
        assertInstallAllowed(update, options);
        await discardOutdatedHandoff(update);
        if (preparedInstallerHandoff) {
          if (preparedInstallerHandoff.updateVersion !== update.latestVersion || preparedInstallerHandoff.artifactSha256 !== update.artifact!.sha256) {
            throw new Error('已有另一版本的更新等待重启，请先重新启动 Astra 再检查新版本。');
          }
          const accepted = await requestInstallerHandoff(preparedInstallerHandoff);
          return {
            accepted: true,
            restartAccepted: accepted,
            update,
            reason: accepted ? '安装辅助进程已就绪；Astra 将完整关闭并在成功后自动重新打开。' : '更新已经准备完成，等待你确认停止活动工作并重启。',
          };
        }
        if (!prepared || prepared.update.latestVersion !== update.latestVersion || prepared.update.artifact?.sha256 !== update.artifact?.sha256) {
          return { accepted: false, update, reason: '已下载更新与当前发布清单不一致，请重新下载。' };
        }
        if (await manualInstallReason(update, options)) throw new Error('当前安装条件已变化，请重新检查更新并打开安装包手动安装。');
        // 安装前重新核对缓存，避免下载后被替换的包进入挂载与复制流程。
        if (!(await verifyExistingArtifact(prepared.artifactPath, update.artifact!.sha256, update.artifact!.sizeBytes))) throw new Error('已预取的更新包已变化或不完整，请重新下载。');
        if (process.platform === 'win32') {
          return requestWindowsInstall(update, prepared.artifactPath);
        }
        const transactionId = randomUUID();
        const staged = await stageUpdateApp({
          dmgPath: prepared.artifactPath,
          transactionId,
          targetAppPath: options.currentAppPath,
          expectedVersion: update.latestVersion,
          testMode: options.testMode && options.allowUntrustedTestUpdate,
        });
        const executableRelativePath = relative(options.currentAppPath, options.currentExecutablePath);
        const backupAppPath = join(dirname(options.currentAppPath), `.${basename(options.currentAppPath, '.app')}.backup-${transactionId}.app`);
        const bootstrapPath = await writeReleaseInstallerBootstrap(options.userDataPath, {
          protocolVersion: releaseInstallerProtocolVersion,
          transactionId,
          mainPid: process.pid,
          targetAppPath: options.currentAppPath,
          stagedAppPath: staged.appPath,
          backupAppPath,
          executableRelativePath,
          userDataPath: options.userDataPath,
          previousAppVersion: options.currentAppVersion,
          expectedAppVersion: staged.appVersion,
          testMode: options.testMode && options.allowUntrustedTestUpdate,
          createdAt: new Date().toISOString(),
        });
        preparedInstallerHandoff = {
          updateVersion: update.latestVersion,
          artifactSha256: update.artifact!.sha256,
          bootstrapPath,
          transactionId,
          activationStarted: false,
          stagedAppPath: staged.appPath,
        };
        const accepted = await requestInstallerHandoff(preparedInstallerHandoff);
        return {
          accepted: true,
          restartAccepted: accepted,
          update,
          reason: accepted ? '安装辅助进程已就绪；Astra 将完整关闭并在成功后自动重新打开。' : '更新已经准备完成，等待你确认停止活动工作并重启。',
        };
      }),
  };

  /** Windows 的安装与旧“打开安装包”入口共用就绪、取消和安全退出交接。 */
  async function requestWindowsInstall(update: DesktopReleaseUpdateStatus, artifactPath: string): Promise<DesktopReleaseUpdateOperation> {
    /** 只有安装器已持有旧进程句柄并确认就绪，Main 才能继续完整退出。 */
    const accepted = await installWindowsRelease(options, artifactPath, update);
    return { accepted: true, restartAccepted: accepted, update, reason: accepted ? '安装器已就绪，Astra 将完整退出后安装更新。' : '更新已保留，等待确认重启。' };
  }

  /** 取消重启后可以选择更新的发布包，但已经启动的安装交接不能被替换。 */
  async function discardOutdatedHandoff(update: DesktopReleaseUpdateStatus): Promise<void> {
    if (!preparedInstallerHandoff || (preparedInstallerHandoff.updateVersion === update.latestVersion && preparedInstallerHandoff.artifactSha256 === update.artifact?.sha256)) return;
    if (preparedInstallerHandoff.activationStarted) throw new Error('安装交接已经开始，请等待完成后再检查更新。');
    await rm(preparedInstallerHandoff.stagedAppPath, { recursive: true, force: true });
    await rm(preparedInstallerHandoff.bootstrapPath, { force: true });
    preparedInstallerHandoff = null;
  }

  async function requestInstallerHandoff(handoff: PreparedInstallerHandoff): Promise<boolean> {
    if (handoff.activationStarted) throw new Error('安装辅助进程的结果尚未确认，不能重复启动安装。');
    const accepted = await options.onInstallReady(async () => {
      if (handoff.activationStarted) throw new Error('安装辅助进程已经启动，不能重复执行。');
      handoff.activationStarted = true;
      try {
        await launchInstallerAndWaitUntilReady(handoff.bootstrapPath, options.userDataPath, handoff.transactionId);
      } catch (error) {
        // 只有明确停止了辅助进程，才能释放交接；未知结果不能重放。
        if (error instanceof Error && 'installerStopped' in error && error.installerStopped === true) {
          await rm(handoff.stagedAppPath, { recursive: true, force: true });
          await rm(handoff.bootstrapPath, { force: true });
          preparedInstallerHandoff = null;
        }
        throw error;
      }
    });
    if (accepted) preparedInstallerHandoff = null;
    return accepted;
  }
}

/** Windows 的签名策略决定静默或交互安装；只有无法原位升级的位置才需要外部手动安装。 */
async function manualInstallReason(update: DesktopReleaseUpdateStatus, options: CreateReleaseUpdateServiceOptions): Promise<ReleaseManualInstallReason | null> {
  if (process.platform !== 'win32' && update.executionHostProtocolVersion !== executionHostProtocolVersion) return 'protocol';
  if (process.platform === 'win32') {
    try {
      await access(dirname(options.currentExecutablePath), fsConstants.W_OK);
    } catch (error) {
      // 安装目录不可写时交给用户手动安装；其他磁盘错误保留原始失败。
      if (isNodeError(error, 'EACCES') || isNodeError(error, 'EPERM') || isNodeError(error, 'EROFS')) return 'location';
      throw error;
    }
    return null;
  }
  if (!update.automaticInstallEnabled && !(options.testMode && options.allowUntrustedTestUpdate)) return 'release';
  const appPath = resolve(options.currentAppPath);
  const appStat = await lstat(appPath);
  if (!options.isPackaged || !appStat.isDirectory() || appStat.isSymbolicLink() || appPath.startsWith('/Volumes/') || appPath.includes('/AppTranslocation/')) return 'location';
  try {
    await access(dirname(appPath), fsConstants.W_OK);
  } catch (error) {
    if (isNodeError(error, 'EACCES') || isNodeError(error, 'EPERM') || isNodeError(error, 'EROFS')) return 'location';
    throw error;
  }
  if (!(options.testMode && options.allowUntrustedTestUpdate) && !(await readSigningTeam(appPath))) return 'signature';
  return null;
}

/** 清单与安装包通过 Main 的 Node 网络出口读取，沿用 Core 代理规则，不共享浏览器登录态。 */
export async function readDesktopReleaseUpdateStatus(
  options: Pick<CreateReleaseUpdateServiceOptions, 'currentAppVersion' | 'localServerConfig' | 'testMode' | 'allowUntrustedTestUpdate' | 'releaseUpdateManifestUrl'>,
): Promise<DesktopReleaseUpdateStatus> {
  /** 本机宿主状态沿用认证连接，不经过外部更新服务。 */
  const config = options.localServerConfig();
  /** 保留实际宿主协议与工作状态，不能用当前 Main 版本推断旧宿主身份。 */
  const response = await fetch(`${config.baseUrl}/api/execution-host/status`, {
    headers: { authorization: `Bearer ${config.apiToken}` },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`Astra execution host status failed with HTTP ${response.status}.`);
  /** 来自本机 API 的状态仍需检查协议字段。 */
  const executionHost: unknown = await response.json();
  if (!isRecord(executionHost) || typeof executionHost.protocolVersion !== 'number' || !Number.isInteger(executionHost.protocolVersion)) throw new Error('Astra execution host status response is invalid.');
  /** 共享解析器继续验证官方来源、平台、摘要及安装门禁。 */
  const update = await readReleaseUpdateStatus({
    distribution: astraDistribution,
    currentVersion: options.currentAppVersion,
    manifestUrl: options.releaseUpdateManifestUrl,
    platformArch: process.arch === 'x64' ? 'x64' : 'arm64',
    platform: process.platform === 'win32' ? 'win32' : 'darwin',
    executionHostProtocolVersion: executionHost.protocolVersion,
    allowUntrustedTest: options.testMode && options.allowUntrustedTestUpdate,
    request: fetchDesktopReleaseManifest,
  });
  return { ...update, executionHost };
}

/** 默认使用宿主网络；显式提供 Chromium 请求时将原生跳转事件转换为标准响应。 */
export async function fetchDesktopReleaseManifest(url: string, init: RequestInit, request?: ReleaseNetworkRequest): Promise<Response> {
  // Node fetch 的手动重定向保留 Location，逐跳交给共享校验器，避免 Chromium 代理认证丢失。
  if (!request) return fetch(url, { ...init, redirect: 'manual', credentials: 'omit', cache: 'no-store' });
  init.signal?.throwIfAborted();
  /** 请求创建后仍由下面的取消检查拦截已过期操作，不发送请求正文。 */
  const pending = await request({ url, redirect: 'manual' });
  return new Promise((resolveResponse, rejectResponse) => {
    /** 每次仅读取一个地址；共享规则决定是否允许下一跳。 */
    const abort = () => {
      rejectResponse(init.signal?.reason);
      pending.abort();
    };
    for (const [name, value] of new Headers(init.headers)) pending.setHeader(name, value);
    init.signal?.addEventListener('abort', abort, { once: true });
    pending.once('close', () => {
      init.signal?.removeEventListener('abort', abort);
      // 无响应即关闭时结束等待，避免共享检查一直占用。
      rejectResponse(new Error('更新清单连接提前关闭。'));
    });
    pending.once('error', rejectResponse);
    pending.on('redirect', (status, _method, target) => {
      resolveResponse(new Response(null, { status, headers: { location: target } }));
      pending.abort();
    });
    pending.once('response', (response) => {
      try {
        /** 保留真实 HTTP 状态及正文，网络错误、HTTP 错误和无效 JSON 由共享规则区分。 */
        const body = response as unknown as Readable;
        body.once('close', () => pending.abort());
        if (init.signal) addAbortSignal(init.signal, body);
        const noBody = [204, 205, 304].includes(response.statusCode);
        resolveResponse(new Response(noBody ? null : (Readable.toWeb(body) as ReadableStream), { status: response.statusCode }));
        if (noBody) pending.abort();
      } catch (error) {
        rejectResponse(error);
        pending.abort();
      }
    });
    if (init.signal?.aborted) abort();
    else pending.end();
  });
}

/** 下载只要求可信产物和匹配架构，签名、公证及协议约束留在自动安装入口。 */
function assertDownloadAllowed(update: DesktopReleaseUpdateStatus, options: CreateReleaseUpdateServiceOptions): void {
  if (!options.isPackaged) throw new Error('Astra 只允许打包应用下载更新。');
  if (update.currentVersion !== options.currentAppVersion) throw new Error('更新状态中的当前版本与正在运行的 App 不一致。');
  if (update.status !== 'available' || !update.artifact) throw new Error('当前没有可安装的更新。');
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/u.test(update.latestVersion) || update.latestVersion.length > 128) throw new Error('更新版本号无效。');
  if (update.artifact.arch !== process.arch) throw new Error('更新安装包与当前应用架构不一致。');
  if ((update.artifact.platform ?? 'darwin') !== process.platform || update.artifact.kind !== (process.platform === 'win32' ? 'exe' : 'dmg')) throw new Error('更新安装包平台与当前应用不一致。');
  if (basename(update.artifact.fileName) !== update.artifact.fileName || !update.artifact.fileName.endsWith(process.platform === 'win32' ? '.exe' : '.dmg')) throw new Error('更新包文件名必须是无目录且匹配平台的安装包文件名。');
  trustedReleaseDownloadUrl(update.artifact.downloadUrl, options.testMode && options.allowUntrustedTestUpdate, update.latestVersion, update.artifact.fileName);
}

/** macOS 自动替换保留签名、公证与协议门禁；Windows 在独立安装器准备时核验签名并选择安装方式。 */
function assertInstallAllowed(update: DesktopReleaseUpdateStatus, options: CreateReleaseUpdateServiceOptions): void {
  assertDownloadAllowed(update, options);
  if (process.platform !== 'win32' && update.executionHostProtocolVersion !== executionHostProtocolVersion) throw new Error('更新包与当前执行宿主协议不兼容，必须等待任务排空后手动升级。');
  if (process.platform !== 'win32' && !update.automaticInstallEnabled && !(options.testMode && options.allowUntrustedTestUpdate)) {
    throw new Error('更新包未同时通过签名、公证和协议兼容门禁。');
  }
}

/** 更新包和清单走同一网络出口。每跳校验来源，下载正文不继承首包的短超时。 */
async function openReleaseDownload(source: URL, testMode: boolean, externalSignal?: AbortSignal): Promise<Readable> {
  const connection = new AbortController();
  const timer = setTimeout(() => connection.abort(new Error('更新下载连接超时。')), 15_000);
  const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(10 * 60_000), ...(externalSignal ? [externalSignal] : [])]);
  let url = source;
  try {
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      const response = await fetch(url, { signal, redirect: 'manual', credentials: 'omit', cache: 'no-store', headers: { 'accept-encoding': 'identity' } }).catch((cause: unknown) => {
        externalSignal?.throwIfAborted();
        throw new Error('更新下载连接中断。', { cause: { code: 'ASTRA_UPDATE_DOWNLOAD_INTERRUPTED', cause } });
      });
      if (response.status === 200 && response.body) {
        return Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>, { signal });
      }
      await response.body?.cancel();
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        const transient = response.status === 408 || response.status === 429 || response.status >= 500;
        throw new Error(`更新下载失败：HTTP ${response.status}`, transient ? { cause: { code: 'ASTRA_UPDATE_DOWNLOAD_INTERRUPTED' } } : undefined);
      }
      const location = response.headers.get('location');
      const next = location ? URL.parse(location, url) : null;
      const loopback = testMode && next?.protocol === 'http:' && next.hostname === '127.0.0.1' && next.port && !next.username && !next.password;
      if (!next || (!loopback && !isTrustedReleaseResponseUrl(next, astraDistribution))) throw new Error('更新下载重定向离开了官方来源。');
      url = next;
    }
    throw new Error('更新下载重定向超过允许次数。');
  } finally {
    clearTimeout(timer);
  }
}

/** 同一次下载的两个来源使用同一版本、目标路径和完整性要求。 */
interface ReleaseArtifactDownloadInput {
  version: string;
  /** 下载身份使用发布文件名，Homebrew 的目标缓存名可带 URL 哈希前缀。 */
  fileName: string;
  url: string;
  targetPath: string;
  expectedSha256: string;
  expectedSizeBytes: number | null;
  testMode: boolean;
  /** Homebrew 手动重连或持续低速时可结束当前来源。 */
  signal?: AbortSignal;
  onProgress?: (progress: ReleaseDownloadProgress) => void;
}

/** 传输中断时优先切换同版本来源；单来源发行版只重连一次，不重试校验失败。 */
export async function downloadVerifiedArtifact(input: ReleaseArtifactDownloadInput, openDownload = openReleaseDownload): Promise<void> {
  /** 即使命中缓存，也必须先确认本次发布的下载来源可信。 */
  const source = trustedReleaseDownloadUrl(input.url, input.testMode, input.version, input.fileName);
  input.onProgress?.({ phase: 'verifying' });
  if (await verifyExistingArtifact(input.targetPath, input.expectedSha256, input.expectedSizeBytes)) return;
  /** 隔离文件和回环服务不访问公网备用源。 */
  const sources = source.protocol === 'https:' ? releaseArtifactDownloadUrls(input.version, input.fileName, astraDistribution) : [source.href];
  const attempts = source.protocol === 'https:' ? 2 : 1;
  for (let index = 0; index < attempts; index += 1) {
    input.signal?.throwIfAborted();
    try {
      await downloadArtifactFromSource({ ...input, url: sources[index] ?? sources[0]! }, openDownload);
      return;
    } catch (error) {
      input.signal?.throwIfAborted();
      if (index + 1 === attempts || userFacingErrorCause(error).cause?.code !== 'ASTRA_UPDATE_DOWNLOAD_INTERRUPTED') throw error;
      input.onProgress?.({ phase: 'reconnecting' });
      if (sources.length === 1) await delay(1000, undefined, { signal: input.signal });
    }
  }
}

/** 单个来源的未完成文件不会成为缓存，切换来源前先关闭并删除暂存文件。 */
export async function downloadArtifactFromSource(input: ReleaseArtifactDownloadInput, openDownload = openReleaseDownload): Promise<void> {
  /** 两个来源都经过相同的身份校验，备用源不能绕过正式边界。 */
  const source = trustedReleaseDownloadUrl(input.url, input.testMode, input.version, input.fileName);
  const temporaryPath = `${input.targetPath}.${randomUUID()}.partial`;
  const output = await open(temporaryPath, 'wx', 0o600);
  const hash = createHash('sha256');
  let receivedBytes = 0;
  /** 限制界面更新频率，下载仍按每个数据块完整写入。 */
  let lastProgressAt = 0;
  let lastSpeedSampleAt = 0;
  let lastSpeedSampleBytes = 0;
  let bytesPerSecond: number | undefined;
  /** 未写完的暂存文件在关闭句柄后删除，避免 Windows 拒绝删除打开中的文件。 */
  let downloadComplete = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (source.protocol === 'file:') {
      const bytes = await readFile(fileURLToPath(source));
      receivedBytes = bytes.length;
      hash.update(bytes);
      await output.writeFile(bytes);
    } else {
      input.onProgress?.({ phase: 'downloading', ...(input.expectedSizeBytes === null ? {} : { totalBytes: input.expectedSizeBytes }) });
      /** 两个平台共用受信任的重定向和下载流。 */
      const response = await openDownload(source, input.testMode, input.signal);
      // 收到响应头后连接仍可能停滞，持续传输的慢速连接不受空闲期限影响。
      idleTimer = setTimeout(() => response.destroy(new Error('更新下载长时间没有进展。', { cause: { code: 'ASTRA_UPDATE_DOWNLOAD_INTERRUPTED' } })), 35_000);
      // 速度只统计响应正文到达后的字节，不把连接和等待响应头的时间算入。
      lastSpeedSampleAt = Date.now();
      lastSpeedSampleBytes = 0;
      for await (const chunk of response) {
        idleTimer.refresh();
        const bytes = Buffer.from(chunk);
        receivedBytes += bytes.length;
        if (receivedBytes > maximumUpdateBytes || (input.expectedSizeBytes !== null && receivedBytes > input.expectedSizeBytes)) throw new Error('更新包超过允许大小。');
        hash.update(bytes);
        await output.writeFile(bytes);
        const now = Date.now();
        if (now - lastProgressAt >= 500) {
          const elapsedSeconds = (now - lastSpeedSampleAt) / 1000;
          const sampledBytes = receivedBytes - lastSpeedSampleBytes;
          if (elapsedSeconds > 0 && sampledBytes >= 0) {
            const instantRate = sampledBytes / elapsedSeconds;
            // 平滑短暂抖动，同时让速度变化在下一个进度帧可见。
            bytesPerSecond = bytesPerSecond === undefined ? instantRate : bytesPerSecond * 0.65 + instantRate * 0.35;
          }
          lastSpeedSampleAt = now;
          lastSpeedSampleBytes = receivedBytes;
          lastProgressAt = now;
          input.onProgress?.({
            phase: 'downloading',
            downloadedBytes: receivedBytes,
            ...(input.expectedSizeBytes === null ? {} : { totalBytes: input.expectedSizeBytes }),
            ...(bytesPerSecond === undefined ? {} : { bytesPerSecond }),
          });
        }
      }
    }
    clearTimeout(idleTimer);
    await output.sync();
    downloadComplete = true;
  } catch (error) {
    if (
      error instanceof TypeError ||
      (error instanceof Error &&
        (['TimeoutError', 'AbortError'].includes(error.name) || error.message.startsWith('net::ERR_') || ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ERR_STREAM_PREMATURE_CLOSE'].includes(String((error as NodeJS.ErrnoException).code ?? ''))))
    ) {
      throw new Error('更新下载中断，请重试。', { cause: { code: 'ASTRA_UPDATE_DOWNLOAD_INTERRUPTED', cause: error } });
    }
    throw error;
  } finally {
    clearTimeout(idleTimer);
    await output.close();
    if (!downloadComplete) await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
  const actualSha256 = hash.digest('hex');
  input.onProgress?.({ phase: 'verifying' });
  if (actualSha256 !== input.expectedSha256 || (input.expectedSizeBytes !== null && receivedBytes !== input.expectedSizeBytes)) {
    await rm(temporaryPath, { force: true });
    throw new Error('更新包摘要或大小与发布清单不一致。');
  }
  if (process.platform === 'win32') {
    ensurePrivatePathSync(temporaryPath, 'file');
    publishFileSync(temporaryPath, input.targetPath, { replace: true });
  } else {
    await rm(input.targetPath, { force: true }).catch(() => undefined);
    await rename(temporaryPath, input.targetPath);
    await chmod(input.targetPath, 0o600);
  }
}

/** 逐块验证缓存，避免整个安装包常驻内存。 */
async function verifyExistingArtifact(path: string, expectedSha256: string, expectedSizeBytes: number | null): Promise<boolean> {
  try {
    const artifactStat = await lstat(path);
    if (!artifactStat.isFile() || artifactStat.isSymbolicLink() || artifactStat.size > maximumUpdateBytes || (expectedSizeBytes !== null && artifactStat.size !== expectedSizeBytes)) return false;
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(path)) hash.update(bytes);
    return hash.digest('hex') === expectedSha256;
  } catch {
    return false;
  }
}

async function stageUpdateApp(input: { dmgPath: string; transactionId: string; targetAppPath: string; expectedVersion: string; testMode: boolean }): Promise<{ appPath: string; appVersion: string }> {
  const targetStat = await lstat(input.targetAppPath);
  if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) throw new Error('当前 Astra App 不是可安全替换的普通目录。');
  const targetParent = dirname(input.targetAppPath);
  await access(targetParent, fsConstants.W_OK);
  const stagedAppPath = join(targetParent, `.${basename(input.targetAppPath, '.app')}.update-${input.transactionId}.app`);
  const mount = await mountDmg(input.dmgPath);
  try {
    const appName = input.testMode ? basename(input.targetAppPath) : `${distributionAppName}.app`;
    const sourceAppPath = join(mount, appName);
    const sourceStat = await lstat(sourceAppPath);
    if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) throw new Error(`更新 DMG 缺少 ${appName}。`);
    await execFile('/usr/bin/ditto', [sourceAppPath, stagedAppPath], { maxBuffer: 8 * 1024 * 1024 });
    await verifyReleaseApp(stagedAppPath, input.expectedVersion, input.testMode, input.targetAppPath);
    const appVersion = await readAppVersion(stagedAppPath);
    return { appPath: stagedAppPath, appVersion };
  } catch (error) {
    await rm(stagedAppPath, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  } finally {
    await execFile('/usr/bin/hdiutil', ['detach', mount, '-force'], { maxBuffer: 8 * 1024 * 1024 }).catch(() => undefined);
  }
}

async function mountDmg(dmgPath: string): Promise<string> {
  const { stdout } = await execFile('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', dmgPath], { maxBuffer: 8 * 1024 * 1024 });
  let mount: string | undefined;
  for (const line of stdout.split(/\r?\n/u)) {
    const candidate = line.split('\t').at(-1)?.trim() ?? '';
    if (candidate.startsWith('/Volumes/')) mount = candidate;
  }
  if (!mount) throw new Error('无法从更新 DMG 识别挂载点。');
  return mount;
}

/** 安装前后复验同一 Astra 身份及签发团队；正式运行不依赖用户安装 Xcode 工具。 */
export async function verifyReleaseApp(appPath: string, expectedVersion: string, testMode: boolean, currentAppPath: string): Promise<void> {
  await execFile('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
  const expectedBundleId = testMode ? 'dev.hypha.astra.test' : 'dev.hypha.astra';
  const fields = await Promise.all(
    ['CFBundleIdentifier', 'CFBundleShortVersionString', 'CFBundleVersion'].map(async (key) => {
      const { stdout } = await execFile('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(appPath, 'Contents', 'Info.plist')], { timeout: 10_000, maxBuffer: 1024 * 1024 });
      return stdout.trim();
    }),
  );
  if (fields[0] !== expectedBundleId || fields[1] !== expectedVersion || fields[2] !== expectedVersion) throw new Error('更新 App 的身份或版本与发布信息不一致。');
  if (testMode) return;
  const teamId = await readSigningTeam(currentAppPath);
  if (!teamId) throw new Error('当前 Astra 缺少可信的正式签发团队，请先手动安装正式签名版本。');
  await execFile('/usr/bin/codesign', ['--verify', '--strict', '-R', `=anchor apple generic and notarized and identifier "${expectedBundleId}" and certificate leaf[subject.OU] = "${teamId}"`, appPath], {
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  await execFile('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', appPath], { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
}

/** 从已安装应用的代码签名读取信任团队，不从下载内容或环境变量建立信任。 */
async function readSigningTeam(appPath: string): Promise<string | null> {
  const { stderr } = await execFile('/usr/bin/codesign', ['-dv', '--verbose=4', appPath], { timeout: 10_000, maxBuffer: 1024 * 1024 });
  return /^TeamIdentifier=([A-Z0-9]{10})$/mu.exec(stderr)?.[1] ?? null;
}

async function readAppVersion(appPath: string): Promise<string> {
  const { stdout } = await execFile('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', join(appPath, 'Contents', 'Info.plist')], { maxBuffer: 1024 * 1024 });
  const version = stdout.trim();
  if (!version) throw new Error('更新 App 缺少版本号。');
  return version;
}

async function launchInstallerAndWaitUntilReady(bootstrapPath: string, userDataPath: string, transactionId: string): Promise<void> {
  const entryPath = join(dirname(fileURLToPath(import.meta.url)), 'releaseInstaller.js');
  const child = spawn(process.execPath, [entryPath], {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      ASTRA_RELEASE_INSTALLER_BOOTSTRAP_PATH: bootstrapPath,
    },
  });
  /** 记录子进程结束，启动失败或超时后先停止它，再允许重新准备。 */
  const exited = new Promise<void>((resolveExit) => {
    child.once('exit', () => resolveExit());
    child.once('error', () => resolveExit());
  });
  try {
    await new Promise<void>((resolveSpawn, rejectSpawn) => {
      child.once('spawn', resolveSpawn);
      child.once('error', rejectSpawn);
    });
    child.unref();
    const resultPath = releaseInstallerResultPath(userDataPath, transactionId);
    const deadline = Date.now() + installerReadyTimeoutMs;
    while (Date.now() < deadline) {
      try {
        const value = JSON.parse(await readFile(resultPath, 'utf8')) as unknown;
        if (isRecord(value) && value.transactionId === transactionId && value.status === 'ready') return;
        if (isRecord(value) && (value.status === 'failed' || value.status === 'rolled_back')) {
          throw new Error(typeof value.message === 'string' ? value.message : '安装辅助进程启动失败。');
        }
      } catch (error) {
        if (!isNodeError(error, 'ENOENT')) throw error;
      }
      await wait(installerPollIntervalMs);
    }
    throw new Error('安装辅助进程未在允许时间内就绪。');
  } catch (error) {
    // Main 尚未退出，安装器仍处于等待阶段，可以停止本次创建的子进程。
    child.kill('SIGKILL');
    const stopped = await Promise.race([exited.then(() => true), wait(3_000).then(() => false)]);
    throw Object.assign(new Error(error instanceof Error ? error.message : String(error), { cause: error }), { installerStopped: stopped });
  }
}

function wait(delayMs: number): Promise<void> {
  return new Promise((resolveWait) => {
    const timer = setTimeout(resolveWait, delayMs);
    timer.unref();
  });
}

function currentTemporaryRoot(): string {
  try {
    return realpathSync(resolve(process.env.TMPDIR?.trim() || '/tmp'));
  } catch {
    return resolve(process.env.TMPDIR?.trim() || '/tmp');
  }
}

function isUnderTemporaryDirectory(path: string): boolean {
  const normalized = resolve(path);
  return [currentTemporaryRoot(), resolve('/tmp')].some((root) => {
    const pathRelative = relative(root, normalized);
    return Boolean(pathRelative) && !pathRelative.startsWith('..') && !pathRelative.includes('/../');
  });
}

/** 下载与打开缓存共用来源校验，回环和本地文件仅供明确启用的隔离验证。 */
function trustedReleaseDownloadUrl(value: string, testMode: boolean, version: string, fileName: string): URL {
  /** 保留解析后的来源供实际下载使用。 */
  const source = new URL(value);
  /** 测试源不得带账号信息，也不能指向临时目录以外的文件。 */
  const isolatedTestSource =
    testMode && !source.username && !source.password && ((source.protocol === 'file:' && isUnderTemporaryDirectory(fileURLToPath(source))) || (source.protocol === 'http:' && source.hostname === '127.0.0.1' && Boolean(source.port)));
  if (!isolatedTestSource && !releaseArtifactDownloadUrls(version, fileName, astraDistribution).includes(source.href)) throw new Error('更新下载地址不是当前版本的官方安装包。');
  return source;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNodeError(value: unknown, code: string): value is NodeJS.ErrnoException {
  return value instanceof Error && (value as NodeJS.ErrnoException).code === code;
}
