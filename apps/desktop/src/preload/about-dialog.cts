import { contextBridge, ipcRenderer } from 'electron';

/** 关于窗口只允许本地文档关闭自身，不暴露其他宿主能力。 */
if (process.isMainFrame && location.protocol === 'data:') {
  contextBridge.exposeInMainWorld('astraAbout', {
    /** 页面的确定按钮回传关闭请求，由 Main 核对窗口身份后关闭。 */
    close: () => ipcRenderer.send('astra:about:close'),
  });
}
