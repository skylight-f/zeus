import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import type { ReadOnlyValidationDescriptor } from '@astra/shared';

const allowedChannels = new Set([
  'astra:get-local-server-config',
  // 存储分析三路只读查询不会创建采集或恢复控制。
  'astra:data-storage:usage',
  'astra:data-storage:cleanup-plan',
  'astra:data-storage:compaction-status',
  'astra:execution-host-maintenance:get-status',
  'astra:conversation-store-migration:get-status',
  'astra:browser:get-snapshot',
  'astra:browser:get-settings',
  'astra:computer:get-settings',
  // 只读预览查询不会创建采集或恢复控制。
  'astra:computer:get-preview',
  'astra:task-git-delivery:get-current-context',
  'astra:automatic-update-indicator:get',
  'astra:requesting-window-foreground',
  'astra:activate-requesting-window',
  'astra:renderer-bootstrap-failed',
  'astra:renderer-bootstrap-ready',
  'astra:renderer-runtime-failed',
  'astra:renderer-runtime-log',
  'astra:startup-failure:restart',
  'astra:startup-failure:exit',
  'astra:task-table-layout-dirty-changed',
  'astra:unsaved-change-state',
  'astra:sensitive-request-draft-changed',
  'astra:session-context-activity-changed',
  'astra:app-close-layer-activity-changed',
  'astra:window-drag-start',
  'astra:window-drag-move',
  'astra:window-drag-end',
]);

const installedTargets = new WeakSet<object>();

/**
 * 在任何 Main/BrowserHost IPC 注册前包装 singleton；默认拒绝，只有窗口投影和连接配置查询放行。
 * 因此后续新增 channel 不会静默穿过正式副本 fence。
 */
export function installReadOnlyValidationIpcFence(ipcMain: IpcMain, descriptor: ReadOnlyValidationDescriptor): void {
  if (installedTargets.has(ipcMain)) return;
  installedTargets.add(ipcMain);
  const originalHandle = ipcMain.handle.bind(ipcMain);
  const originalHandleOnce = ipcMain.handleOnce.bind(ipcMain);
  const originalOn = ipcMain.on.bind(ipcMain);
  const originalAddListener = ipcMain.addListener.bind(ipcMain);
  const originalOnce = ipcMain.once.bind(ipcMain);
  const originalPrependListener = ipcMain.prependListener.bind(ipcMain);
  const originalPrependOnceListener = ipcMain.prependOnceListener.bind(ipcMain);
  ipcMain.handle = ((channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) =>
    originalHandle(channel, (event, ...args) => {
      assertAllowed(channel, descriptor);
      return listener(event, ...args);
    })) as IpcMain['handle'];
  ipcMain.handleOnce = ((channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) =>
    originalHandleOnce(channel, (event, ...args) => {
      assertAllowed(channel, descriptor);
      return listener(event, ...args);
    })) as IpcMain['handleOnce'];

  const wrapEventListener =
    (channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void) =>
    (event: IpcMainEvent, ...args: unknown[]) => {
      if (!allowedChannels.has(channel)) return;
      listener(event, ...args);
    };
  ipcMain.on = ((channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void) => originalOn(channel, wrapEventListener(channel, listener))) as IpcMain['on'];
  ipcMain.addListener = ((channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void) => originalAddListener(channel, wrapEventListener(channel, listener))) as IpcMain['addListener'];
  ipcMain.once = ((channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void) => originalOnce(channel, wrapEventListener(channel, listener))) as IpcMain['once'];
  ipcMain.prependListener = ((channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void) => originalPrependListener(channel, wrapEventListener(channel, listener))) as IpcMain['prependListener'];
  ipcMain.prependOnceListener = ((channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void) => originalPrependOnceListener(channel, wrapEventListener(channel, listener))) as IpcMain['prependOnceListener'];
}

function assertAllowed(channel: string, descriptor: ReadOnlyValidationDescriptor): void {
  if (allowedChannels.has(channel)) return;
  throw Object.assign(new Error(`只读验证模式已阻止 Main IPC：${channel}`), {
    code: 'ASTRA_READ_ONLY_VALIDATION_CAPABILITY_BLOCKED',
    statusCode: 503,
    runId: descriptor.runId,
    manifestHash: descriptor.manifestHash,
    recoveryRequired: false as const,
  });
}

export function readOnlyValidationAllowedIpcChannels(): readonly string[] {
  return [...allowedChannels].sort();
}
