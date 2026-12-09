import { lstatSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

export const astraDataRootIdentityFileName = '.astra-root-identity.json';
export const legacyAstraDataRootIdentityFileName = '.zeus-root-identity.json';

export function astraDataRootIdentityPath(rootPath: string): string {
  return existingDataPath(normalizeRoot(rootPath), astraDataRootIdentityFileName, legacyAstraDataRootIdentityFileName);
}

export function usesLegacyAstraDataNames(rootPath: string): boolean {
  const root = normalizeRoot(rootPath);
  return [join(root, legacyAstraDataRootIdentityFileName), join(root, 'data', 'zeus.db'), join(root, 'zeus.db'), join(root, 'data', 'zeus.config.json'), join(root, 'zeus.config.json')].some(
    (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined,
  );
}

/** An existing profile stays at its original paths so stored absolute resource links remain valid. */
function existingDataPath(directory: string, current: string, legacy: string, flatDirectory?: string): string {
  const currentPath = join(directory, current);
  const legacyPath = join(directory, legacy);
  const hasLegacy = lstatSync(legacyPath, { throwIfNoEntry: false }) || (flatDirectory && lstatSync(join(flatDirectory, legacy), { throwIfNoEntry: false }));
  return !lstatSync(currentPath, { throwIfNoEntry: false }) && hasLegacy ? legacyPath : currentPath;
}

export type AstraDataOwner = 'astra' | 'electron' | 'browser' | 'provider';
export type AstraDataLifecycle = 'core' | 'managed' | 'backup' | 'cache' | 'runtime';
export type AstraDataLayoutKind = 'layered' | 'legacy-flat';

export interface AstraDataPathDescriptor {
  key: AstraDataPathKey;
  path: string;
  owner: AstraDataOwner;
  lifecycle: AstraDataLifecycle;
  reconstructible: boolean;
  userClearable: boolean;
  clearEffect: string | null;
}

export type AstraDataPathKey =
  | 'rootIdentity'
  | 'database'
  | 'localConfig'
  /** Astra 级全局规则真源目录（AGENTS.md 唯一权威副本）。 */
  | 'agentRules'
  | 'localLogs'
  | 'taskAttachments'
  | 'conversationAttachments'
  | 'conversationToolResults'
  | 'browserComments'
  | 'browserDownloads'
  | 'computerArtifacts'
  | 'computerState'
  | 'turnChangeSets'
  | 'runtimeSessions'
  | 'commandScripts'
  | 'commandRuns'
  | 'pluginBundles'
  | 'pluginData'
  | 'pluginRuntime'
  | 'codexHome'
  | 'codexToolRuntimeHome'
  | 'piConfig'
  | 'piSessions'
  | 'codexLegacyImports'
  | 'codexConfigImportBackups'
  | 'retiredNativeRuntimeBackups'
  | 'databaseMigrationBackup'
  | 'executionHost'
  | 'browserExtensionRuntime'
  | 'releaseUpdates'
  | 'electronNetworkCache'
  | 'browserProfile';

export interface AstraDataLayout {
  kind: AstraDataLayoutKind;
  root: string;
  dataDirectory: string;
  artifactsDirectory: string;
  providersDirectory: string;
  backupsDirectory: string;
  runtimeDirectory: string;
  profileDirectory: string;
  electronUserData: string;
  migrationState: string;
  migrationQuarantine: string;
  rootIdentity: string;
  database: string;
  localConfig: string;
  /** 全局规则真源目录；Codex 与 Pi 都只通过投影或加载器消费这里的内容。 */
  agentRules: string;
  localLogs: string;
  taskAttachments: string;
  conversationAttachments: string;
  conversationToolResults: string;
  conversationAttachmentGrantSecret: string;
  browserComments: string;
  browserDownloads: string;
  browserState: string;
  computerArtifacts: string;
  computerState: string;
  turnChangeSets: string;
  runtimeSessions: string;
  commandScripts: string;
  commandRuns: string;
  pluginBundles: string;
  pluginData: string;
  pluginRuntime: string;
  codexHome: string;
  codexToolRuntimeHome: string;
  piConfig: string;
  piSessions: string;
  codexLegacyImports: string;
  codexConfigImportBackups: string;
  retiredNativeRuntimeBackups: string;
  databaseBackups: string;
  databaseMigrationBackup: string;
  executionHost: string;
  browserExtensionRuntime: string;
  releaseUpdates: string;
  electronNetworkCache: string;
  browserProfile: string;
  entries: readonly AstraDataPathDescriptor[];
}

/**
 * 创建分层目录布局。顶层只表达稳定的数据、产物、Provider、工具运行时、备份、
 * 进程运行态与 Electron 资料边界，业务模块不得自行在根目录新增文件。
 */
export function createAstraDataLayout(rootPath: string): AstraDataLayout {
  const root = normalizeRoot(rootPath);
  const dataDirectory = join(root, 'data');
  const artifactsDirectory = join(root, 'artifacts');
  const providersDirectory = join(root, 'providers');
  const backupsDirectory = join(root, 'backups');
  const runtimeDirectory = join(root, 'runtime');
  const profileDirectory = join(root, 'profile');
  const electronUserData = join(profileDirectory, 'electron');
  const database = existingDataPath(dataDirectory, 'astra.db', 'zeus.db', root);
  return finalizeLayout({
    kind: 'layered',
    root,
    dataDirectory,
    artifactsDirectory,
    providersDirectory,
    backupsDirectory,
    runtimeDirectory,
    profileDirectory,
    electronUserData,
    migrationState: join(runtimeDirectory, 'migrations'),
    migrationQuarantine: join(runtimeDirectory, 'quarantine'),
    rootIdentity: astraDataRootIdentityPath(root),
    database,
    localConfig: existingDataPath(dataDirectory, 'astra.config.json', 'zeus.config.json', root),
    agentRules: join(dataDirectory, 'agent-rules'),
    localLogs: join(dataDirectory, 'logs', 'local-server'),
    taskAttachments: join(artifactsDirectory, 'task-attachments'),
    conversationAttachments: join(artifactsDirectory, 'conversation-attachments'),
    conversationToolResults: join(artifactsDirectory, 'conversation-tool-results'),
    conversationAttachmentGrantSecret: join(dataDirectory, 'conversation-attachment-grant.secret'),
    browserComments: join(artifactsDirectory, 'browser-comments'),
    browserDownloads: join(artifactsDirectory, 'browser-downloads'),
    browserState: join(profileDirectory, 'browser', 'state.json'),
    computerArtifacts: join(artifactsDirectory, 'computer-use'),
    computerState: join(profileDirectory, 'computer-use', 'state.json'),
    turnChangeSets: join(artifactsDirectory, 'turn-change-sets'),
    runtimeSessions: join(artifactsDirectory, 'runtime-sessions'),
    commandScripts: join(artifactsDirectory, 'command-scripts'),
    commandRuns: join(artifactsDirectory, 'command-runs'),
    pluginBundles: join(dataDirectory, 'plugins', 'bundles'),
    pluginData: join(dataDirectory, 'plugins', 'data'),
    pluginRuntime: join(runtimeDirectory, 'plugins'),
    codexHome: join(providersDirectory, 'codex'),
    codexToolRuntimeHome: join(root, 'tool-runtimes', 'codex'),
    piConfig: join(providersDirectory, 'pi', 'config'),
    piSessions: join(providersDirectory, 'pi', 'sessions'),
    codexLegacyImports: join(backupsDirectory, 'imports', 'codex-legacy'),
    codexConfigImportBackups: join(backupsDirectory, 'imports', 'codex'),
    retiredNativeRuntimeBackups: join(backupsDirectory, 'retired-native-runtimes'),
    databaseBackups: join(backupsDirectory, 'database'),
    databaseMigrationBackup: existingDataPath(join(backupsDirectory, 'database'), 'astra.db.pre-native-sqlite.bak', 'zeus.db.pre-native-sqlite.bak'),
    executionHost: join(runtimeDirectory, 'execution-host'),
    browserExtensionRuntime: join(runtimeDirectory, 'browser-extension'),
    releaseUpdates: join(runtimeDirectory, 'updates'),
    electronNetworkCache: join(electronUserData, 'Cache'),
    browserProfile: join(electronUserData, 'Partitions'),
  });
}

/**
 * 旧平铺布局只供升级期间连接尚未退出的旧执行宿主，不得用于初始化新资料目录。
 */
export function createLegacyFlatAstraDataLayout(rootPath: string): AstraDataLayout {
  const root = normalizeRoot(rootPath);
  const database = existingDataPath(root, 'astra.db', 'zeus.db');
  return finalizeLayout({
    kind: 'legacy-flat',
    root,
    dataDirectory: root,
    artifactsDirectory: root,
    providersDirectory: join(root, 'agent-runtimes'),
    backupsDirectory: root,
    runtimeDirectory: root,
    profileDirectory: root,
    electronUserData: root,
    migrationState: join(root, '.layout-migrations'),
    migrationQuarantine: join(root, '.layout-quarantine'),
    rootIdentity: astraDataRootIdentityPath(root),
    database,
    localConfig: existingDataPath(root, 'astra.config.json', 'zeus.config.json'),
    // 旧平铺布局没有规则真源目录，给出迁移搬运用的确定路径即可。
    agentRules: join(root, 'agent-rules'),
    localLogs: `${database}.logs`,
    taskAttachments: join(root, 'task-attachments'),
    conversationAttachments: join(root, 'conversation-attachments'),
    conversationToolResults: join(root, 'conversation-tool-results'),
    conversationAttachmentGrantSecret: join(root, 'conversation-attachment-grant.secret'),
    browserComments: join(root, 'browser-comments'),
    browserDownloads: join(root, 'browser-downloads'),
    browserState: join(root, 'browser-state.json'),
    computerArtifacts: join(root, 'computer-use-artifacts'),
    computerState: join(root, 'computer-use-state.json'),
    turnChangeSets: join(root, 'turn-change-sets'),
    runtimeSessions: join(root, 'sessions'),
    commandScripts: join(root, 'command-scripts'),
    commandRuns: join(root, 'command-runs'),
    pluginBundles: join(root, 'plugins', 'bundles'),
    pluginData: join(root, 'plugins', 'data'),
    pluginRuntime: join(root, 'runtime', 'plugins'),
    codexHome: join(root, 'agent-runtimes', 'codex'),
    codexToolRuntimeHome: join(root, 'tool-runtimes', 'codex'),
    piConfig: join(root, 'agent-runtimes', 'pi', 'config'),
    piSessions: join(root, 'agent-runtimes', 'pi', 'sessions'),
    codexLegacyImports: join(root, 'codex-legacy-import'),
    codexConfigImportBackups: join(root, 'imports', 'codex'),
    retiredNativeRuntimeBackups: join(root, 'retired-native-runtimes'),
    databaseBackups: root,
    databaseMigrationBackup: existingDataPath(root, 'astra.db.pre-native-sqlite.bak', 'zeus.db.pre-native-sqlite.bak'),
    executionHost: join(root, 'execution-host'),
    browserExtensionRuntime: join(root, 'browser-extension-runtime'),
    releaseUpdates: join(root, 'updates'),
    electronNetworkCache: join(root, 'Cache'),
    browserProfile: join(root, 'Partitions'),
  });
}

/** 根据数据库路径恢复所属布局，供未显式传入登记表的底层调用兼容使用。 */
export function createAstraDataLayoutForDatabase(databasePath: string): AstraDataLayout {
  const absolute = resolve(databasePath);
  if (basename(dirname(absolute)) === 'data') return createAstraDataLayout(dirname(dirname(absolute)));
  return createLegacyFlatAstraDataLayout(dirname(absolute));
}

function normalizeRoot(rootPath: string): string {
  if (!isAbsolute(rootPath)) throw new Error('Astra 数据根目录必须是绝对路径。');
  return resolve(rootPath);
}

function finalizeLayout(layout: Omit<AstraDataLayout, 'entries'>): AstraDataLayout {
  const entry = (key: AstraDataPathKey, owner: AstraDataOwner, lifecycle: AstraDataLifecycle, reconstructible: boolean, userClearable: boolean, clearEffect: string | null): AstraDataPathDescriptor => ({
    key,
    path: layout[key],
    owner,
    lifecycle,
    reconstructible,
    userClearable,
    clearEffect,
  });
  return {
    ...layout,
    entries: [
      entry('rootIdentity', 'astra', 'core', false, false, null),
      entry('database', 'astra', 'core', false, false, null),
      entry('localConfig', 'astra', 'core', false, false, null),
      // 全局规则是用户手写资产：不可重建、不可被“清理数据”顺手删除。
      entry('agentRules', 'astra', 'core', false, false, null),
      entry('localLogs', 'astra', 'managed', false, false, null),
      entry('taskAttachments', 'astra', 'managed', false, false, null),
      entry('conversationAttachments', 'astra', 'managed', false, false, null),
      entry('conversationToolResults', 'astra', 'managed', false, false, null),
      entry('browserComments', 'browser', 'managed', false, false, null),
      entry('browserDownloads', 'browser', 'managed', false, false, null),
      entry('computerArtifacts', 'astra', 'managed', false, true, '清除 Computer Use 的临时窗口截图，不改变系统辅助功能授权。'),
      entry('computerState', 'astra', 'managed', false, false, null),
      entry('turnChangeSets', 'astra', 'managed', false, false, null),
      entry('runtimeSessions', 'astra', 'managed', false, false, null),
      entry('commandScripts', 'astra', 'managed', false, false, null),
      entry('commandRuns', 'astra', 'runtime', true, false, null),
      entry('pluginBundles', 'astra', 'managed', false, false, null),
      entry('pluginData', 'astra', 'managed', false, false, null),
      entry('pluginRuntime', 'astra', 'runtime', true, false, null),
      entry('codexHome', 'provider', 'managed', false, false, null),
      entry('codexToolRuntimeHome', 'provider', 'runtime', true, false, null),
      entry('piConfig', 'provider', 'managed', false, false, null),
      entry('piSessions', 'provider', 'managed', false, false, null),
      entry('codexLegacyImports', 'provider', 'backup', false, false, null),
      entry('codexConfigImportBackups', 'astra', 'backup', false, false, null),
      entry('retiredNativeRuntimeBackups', 'astra', 'backup', false, false, null),
      entry('databaseMigrationBackup', 'astra', 'backup', false, false, null),
      entry('executionHost', 'astra', 'runtime', true, false, null),
      entry('browserExtensionRuntime', 'browser', 'runtime', true, false, null),
      entry('releaseUpdates', 'astra', 'runtime', true, false, null),
      entry('electronNetworkCache', 'electron', 'cache', true, true, '会重新下载网页与接口缓存，但不会退出登录或清除站点授权。'),
      entry('browserProfile', 'browser', 'managed', false, false, '清除会退出网站登录并移除站点授权，必须使用独立的高影响操作。'),
    ],
  };
}
