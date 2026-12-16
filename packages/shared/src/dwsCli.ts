/** DWS CLI 受管安装的公开进度，阶段集合与 ManagedCliProgress 一致。 */
export type DwsCliInstallProgress = { stage: 'preparing' | 'verifying' | 'installing' } | { stage: 'downloading'; receivedBytes: number; totalBytes: number | null };

/** DWS CLI 检测与安装状态。ready 仅表示命令可用，登录授权由独立的 auth 状态接口管理。 */
export interface DwsCliStatus {
  status: 'missing' | 'installing' | 'ready' | 'error';
  installation?: DwsCliInstallProgress;
  message?: string;
}

/** DWS CLI 登录授权状态；running 表示 CLI 已启动并等待用户在浏览器中完成授权。 */
export type DwsCliAuthStatus = { status: 'idle' } | { status: 'running'; authorizationUrl?: string } | { status: 'succeeded'; message?: string } | { status: 'error'; message: string };
