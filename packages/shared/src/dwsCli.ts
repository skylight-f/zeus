/** DWS CLI 受管安装的公开进度，阶段集合与 ManagedCliProgress 一致。 */
export type DwsCliInstallProgress = { stage: 'preparing' | 'verifying' | 'installing' } | { stage: 'downloading'; receivedBytes: number; totalBytes: number | null };

/** DWS CLI 检测与安装状态。ready 仅表示命令可用，登录授权仍由用户完成。 */
export interface DwsCliStatus {
  status: 'missing' | 'installing' | 'ready' | 'error';
  installation?: DwsCliInstallProgress;
  message?: string;
}
