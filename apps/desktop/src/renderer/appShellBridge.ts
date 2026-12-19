import type { ConversationFileLocation, ConversationOpenTarget, ConversationResourceOpenTarget } from '@astra/shared';

export interface MainAppShellSettingsChange {
  appLanguage: 'zh-CN' | 'en-US';
  appearance: 'light' | 'dark' | 'system';
  webviewDebugEnabled: boolean;
  multiWindowEnabled: boolean;
  backgroundModeEnabled: boolean;
  desktopNotificationsEnabled: boolean;
  openAtLoginEnabled: boolean;
}

export interface SourceOpenRequest {
  projectRoot?: string;
  sourceRef: string;
  lineStart?: number;
}

export interface SourceOpenResult {
  opened: boolean;
  filePath: string | null;
  lineStart?: number | null;
}

export interface ExternalHttpsOpenResult {
  opened: boolean;
  url?: string;
  error?: string;
}

export interface RequestingWindowActivationResult {
  activated: boolean;
  error?: string;
}

/** 手动安装包下载完成后独立提示，不显示为等待重启。 */
export type AutomaticUpdateIndicatorPhase = 'idle' | 'available' | 'manual' | 'downloaded' | 'preparing' | 'retrying' | 'ready' | 'installing' | 'failed';

/** 更新日志弹窗可触发的更新动作与原生窗口保持一致。 */
export type AutomaticUpdateAction = 'download' | 'restart' | 'check';

/** 当前待更新版本的官方更新日志；读取失败时 markdown 为空并保留发布页兜底链接。 */
export interface AutomaticUpdateReleaseNotes {
  version: string;
  markdown: string | null;
  releaseUrl: string | null;
}

export interface AutomaticUpdateIndicatorState {
  phase: AutomaticUpdateIndicatorPhase;
  currentVersion: string;
  latestVersion: string | null;
  detail: string;
  updatedAt: string;
  progress?: number;
  /** 下载阶段由主进程采样，供更新弹窗展示实时速率。 */
  bytesPerSecond?: number;
  retryAt?: string;
  releaseNotes?: string;
  /** 保留更新失败阶段和真实说明，避免将安装条件错误显示为下载失败。 */
  failure?: { step: 'check' | 'prepare' | 'download' | 'install'; title: string; technicalDetail?: string; canRetry: boolean };
}

export interface ProjectRevealResult {
  revealed: boolean;
  path?: string;
  error?: string;
}

export interface AppShellBridgeWindow {
  astra?: {
    notifyAppShellSettingsChanged?: (settings: MainAppShellSettingsChange) => Promise<{ applied: boolean }>;
    notifyTaskTableLayoutDirty?: (dirty: boolean) => void;
    resolveTaskTableLayoutCloseRequest?: (proceed: boolean) => void;
    onTaskTableLayoutCloseRequested?: (listener: () => void) => () => void;
    getRequestingWindowForeground?: () => Promise<{ foreground: boolean }>;
    onRequestingWindowForegroundChanged?: (listener: (foreground: boolean) => void) => () => void;
    openSource?: (source: SourceOpenRequest) => Promise<SourceOpenResult>;
    openExternalHttpsUrl?: (url: string) => Promise<ExternalHttpsOpenResult>;
    openThirdPartyTaskExternal?: (url: string) => Promise<ExternalHttpsOpenResult>;
    activateRequestingWindow?: () => Promise<RequestingWindowActivationResult>;
    getAutomaticUpdateIndicator?: () => Promise<AutomaticUpdateIndicatorState | null>;
    openAutomaticUpdateIndicator?: () => Promise<{ opened: boolean }>;
    getAutomaticUpdateReleaseNotes?: (version: string) => Promise<AutomaticUpdateReleaseNotes>;
    performAutomaticUpdateAction?: (action: AutomaticUpdateAction) => Promise<{ accepted: boolean }>;
    /** 空值表示当前进程的更新入口已停用。 */
    onAutomaticUpdateIndicatorChanged?: (listener: (state: AutomaticUpdateIndicatorState | null) => void) => () => void;
    listConversationResourceOpenTargets?: (request: { projectId: string; conversationId: string; resourceId: string }) => Promise<{ resourceId: string; targets: ConversationResourceOpenTarget[] }>;
    openConversationResource?: (request: { projectId: string; conversationId: string; resourceId: string; target: ConversationOpenTarget; location?: ConversationFileLocation }) => Promise<{
      opened: boolean;
      resourceId: string;
      target: ConversationOpenTarget;
      mode?: 'astra_source' | 'astra_browser' | 'external' | 'file' | 'clipboard';
      error?: string;
    }>;
    openTurnChangeFile?: (request: { projectId: string; conversationId: string; turnId: string; changeSetId: string; fileId: string; target: ConversationOpenTarget; location?: ConversationFileLocation }) => Promise<{
      opened: boolean;
      resourceId: string;
      target: ConversationOpenTarget;
      mode?: 'astra_source' | 'astra_browser' | 'external' | 'file' | 'clipboard';
      error?: string;
    }>;
    revealProjectInFinder?: (projectPath: string) => Promise<ProjectRevealResult>;
  };
}

/** Renderer 保存设置后通知 Electron Main，使菜单、多窗口、后台驻留、系统通知和登录项策略立即生效。 */
export async function notifyMainAppShellSettingsChanged(input: { astra: AppShellBridgeWindow['astra']; settings: MainAppShellSettingsChange }): Promise<{ applied: boolean }> {
  if (!input.astra?.notifyAppShellSettingsChanged) return { applied: false };
  return input.astra.notifyAppShellSettingsChanged(input.settings);
}

/** 从 Renderer 请求 Electron Main 打开源码文件；非 Electron 环境返回 no-op，供浏览器预览安全降级。 */
export async function openSourceInMain(input: { astra: AppShellBridgeWindow['astra']; source: SourceOpenRequest }): Promise<SourceOpenResult> {
  if (!input.astra?.openSource)
    return {
      opened: false,
      filePath: null,
      lineStart: input.source.lineStart ?? null,
    };
  return input.astra.openSource(input.source);
}

/** Renderer 先拒绝非 HTTPS/含凭据 URL；Main 进程仍会独立复验后才打开系统浏览器。 */
export async function openExternalHttpsUrlInMain(input: { astra: AppShellBridgeWindow['astra']; url: unknown }): Promise<ExternalHttpsOpenResult> {
  const url = normalizeRendererExternalHttpsUrl(input.url);
  if (!url) return { opened: false, error: 'external_url_not_allowed' };
  if (!input.astra?.openExternalHttpsUrl) return { opened: false, error: 'external_open_unavailable' };
  return input.astra.openExternalHttpsUrl(url);
}

/** 计划页原单在 Renderer 只提交地址，由 Main 校验后用系统默认浏览器打开。 */
export async function openThirdPartyTaskExternalInMain(input: { astra: AppShellBridgeWindow['astra']; url: unknown }): Promise<ExternalHttpsOpenResult> {
  if (!input.astra?.openThirdPartyTaskExternal) return { opened: false, error: 'external_open_unavailable' };
  return input.astra.openThirdPartyTaskExternal(typeof input.url === 'string' ? input.url : '');
}

/** 外部登录完成后只激活发起请求的受信 Astra 窗口；非 Electron 预览环境安全降级。 */
export async function activateRequestingAstraWindowInMain(input: { astra: AppShellBridgeWindow['astra'] }): Promise<RequestingWindowActivationResult> {
  if (!input.astra?.activateRequestingWindow) return { activated: false, error: 'window_activation_unavailable' };
  return input.astra.activateRequestingWindow();
}

export async function loadAutomaticUpdateIndicatorFromMain(input: { astra: AppShellBridgeWindow['astra'] }): Promise<AutomaticUpdateIndicatorState | null> {
  return input.astra?.getAutomaticUpdateIndicator ? input.astra.getAutomaticUpdateIndicator() : null;
}

export async function openAutomaticUpdateIndicatorInMain(input: { astra: AppShellBridgeWindow['astra'] }): Promise<{ opened: boolean }> {
  return input.astra?.openAutomaticUpdateIndicator ? input.astra.openAutomaticUpdateIndicator() : { opened: false };
}

export async function loadAutomaticUpdateReleaseNotesFromMain(input: { astra: AppShellBridgeWindow['astra']; version: string }): Promise<AutomaticUpdateReleaseNotes> {
  if (!input.astra?.getAutomaticUpdateReleaseNotes) return { version: input.version, markdown: null, releaseUrl: null };
  return input.astra.getAutomaticUpdateReleaseNotes(input.version);
}

export async function performAutomaticUpdateActionInMain(input: { astra: AppShellBridgeWindow['astra']; action: AutomaticUpdateAction }): Promise<{ accepted: boolean }> {
  if (!input.astra?.performAutomaticUpdateAction) return { accepted: false };
  return input.astra.performAutomaticUpdateAction(input.action);
}

export async function listConversationResourceOpenTargetsInMain(input: {
  astra: AppShellBridgeWindow['astra'];
  projectId: string;
  conversationId: string;
  resourceId: string;
}): Promise<{ resourceId: string; targets: ConversationResourceOpenTarget[] }> {
  if (!input.astra?.listConversationResourceOpenTargets) return { resourceId: input.resourceId, targets: [] };
  return input.astra.listConversationResourceOpenTargets({
    projectId: input.projectId,
    conversationId: input.conversationId,
    resourceId: input.resourceId,
  });
}

export async function openConversationResourceInMain(input: { astra: AppShellBridgeWindow['astra']; projectId: string; conversationId: string; resourceId: string; target: ConversationOpenTarget; location?: ConversationFileLocation }) {
  if (!input.astra?.openConversationResource) {
    return { opened: false, resourceId: input.resourceId, target: input.target, error: 'conversation_resource_open_unavailable' } as const;
  }
  return input.astra.openConversationResource({
    projectId: input.projectId,
    conversationId: input.conversationId,
    resourceId: input.resourceId,
    target: input.target,
    ...(input.location ? { location: input.location } : {}),
  });
}

export async function openTurnChangeFileInMain(input: {
  astra: AppShellBridgeWindow['astra'];
  projectId: string;
  conversationId: string;
  turnId: string;
  changeSetId: string;
  fileId: string;
  target: ConversationOpenTarget;
  location?: ConversationFileLocation;
}) {
  if (!input.astra?.openTurnChangeFile) {
    return { opened: false, resourceId: `turn_change_file_open_${input.fileId}`, target: input.target, error: 'turn_change_file_open_unavailable' } as const;
  }
  return input.astra.openTurnChangeFile({
    projectId: input.projectId,
    conversationId: input.conversationId,
    turnId: input.turnId,
    changeSetId: input.changeSetId,
    fileId: input.fileId,
    target: input.target,
    ...(input.location ? { location: input.location } : {}),
  });
}

/** 项目菜单只接受绝对本地路径；Main 进程会再次校验目录存在且请求来自受信窗口。 */
export async function revealProjectInFinderInMain(input: { astra: AppShellBridgeWindow['astra']; projectPath: unknown }): Promise<ProjectRevealResult> {
  const projectPath = normalizeRendererProjectPath(input.projectPath);
  if (!projectPath) return { revealed: false, error: 'project_path_not_allowed' };
  if (!input.astra?.revealProjectInFinder) return { revealed: false, error: 'project_reveal_unavailable' };
  return input.astra.revealProjectInFinder(projectPath);
}

function normalizeRendererExternalHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function normalizeRendererProjectPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const path = value.trim();
  return path && path.startsWith('/') && !path.includes('\0') ? path : null;
}
