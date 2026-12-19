import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { createDesktopApi, type DesktopTransport } from './desktopApi.cjs';

/** Electron 适配器只传递业务载荷，不把原生 IPC 事件暴露给界面。 */
const transport: DesktopTransport = {
  kind: 'electron-ipc',
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  send: (channel, ...args) => ipcRenderer.send(channel, ...args),
  subscribe: <T,>(channel: string, listener: (value: T) => void) => {
    /** 每次订阅持有独立包装函数，取消时不影响其他监听者。 */
    const handler = (_event: Electron.IpcRendererEvent, value: T) => listener(value);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  getPathForFile: (file) => webUtils.getPathForFile(file),
};

const desktopApi = createDesktopApi(transport);
contextBridge.exposeInMainWorld('astra', desktopApi);
// Existing desktop integrations can continue to use the original bridge name.
contextBridge.exposeInMainWorld('astra', desktopApi);

// 只对顶层桌面页面提供官方工作台的固定操作。
if (process.isMainFrame)
  contextBridge.exposeInMainWorld('officialWorkbench', {
    session: (id: string, action: string, value?: unknown) => ipcRenderer.invoke('astra:git-workbench', id, action, value),
    stream: (callback: (owner: string, id: number, chunk: Uint8Array) => void) => {
      const listener = (_: Electron.IpcRendererEvent, owner: string, id: number, chunk: Uint8Array) => callback(owner, id, chunk);
      ipcRenderer.on('astra:git-workbench-data', listener);
      return () => ipcRenderer.removeListener('astra:git-workbench-data', listener);
    },
    request: (action: string, sequence?: number, id?: string) => ipcRenderer.invoke('astra:workbench', action, sequence, id),
    observe: (callback: (value: unknown) => void) => {
      const listener = (_: Electron.IpcRendererEvent, value: unknown) => callback(value);
      ipcRenderer.on('astra:workbench-changed', listener);
      return () => ipcRenderer.removeListener('astra:workbench-changed', listener);
    },
  });
