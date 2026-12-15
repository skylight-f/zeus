import type { DwsCliStatus } from '@astra/shared';
import { useEffect, useRef, useState } from 'react';
import type { PersonalScheduleApiClient } from '../features/schedule/personalScheduleApiClient.js';
import { Button } from '../ui/Button.js';
import { ManagedCliProgress } from './ManagedCliProgress.js';

/** 在消息助理和日程界面共用的 DWS CLI 安装控件。 */
type DwsCliClient = Pick<PersonalScheduleApiClient, 'loadDwsCliStatus' | 'installDwsCli' | 'cancelDwsCliInstall'>;

export function DwsCliSetup({ client, zh, onReady }: { client: DwsCliClient | null; zh: boolean; onReady?: () => void }) {
  const [status, setStatus] = useState<DwsCliStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  const notified = useRef(false);

  useEffect(() => {
    if (!client) return;
    let active = true;
    void client
      .loadDwsCliStatus()
      .then((value) => {
        if (active) setStatus(value);
      })
      .catch(() => {
        if (active) setError(zh ? '无法读取 DWS CLI 状态。' : 'Could not read the DWS CLI status.');
      });
    return () => {
      active = false;
    };
  }, [client, zh]);

  /** 安装期间持续读取真实进度，状态离开 installing 后停止。 */
  useEffect(() => {
    if (!client || status?.status !== 'installing') return;
    let active = true;
    let timer: number;
    const poll = async () => {
      const current = ++revision.current;
      try {
        const value = await client.loadDwsCliStatus();
        if (!active || current !== revision.current) return;
        setStatus(value);
      } catch {
        if (active) setError(zh ? '无法读取安装进度，请重试。' : 'Could not read the install progress. Retry.');
      }
      if (active) timer = window.setTimeout(() => void poll(), 1200);
    };
    timer = window.setTimeout(() => void poll(), 1200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [client, status?.status, zh]);

  /** 安装完成后只通知一次，避免重复读取账号。 */
  useEffect(() => {
    if (status?.status === 'ready' && !notified.current) {
      notified.current = true;
      onReady?.();
    }
  }, [onReady, status?.status]);

  if (!client) return null;

  async function install() {
    if (!client || busy) return;
    setBusy(true);
    setError('');
    notified.current = false;
    try {
      setStatus(await client.installDwsCli());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : zh ? '安装失败，请重试。' : 'Install failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!client || busy) return;
    setBusy(true);
    try {
      setStatus(await client.cancelDwsCliInstall());
    } catch {
      setError(zh ? '取消失败，请重试。' : 'Could not cancel. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const installation = status?.status === 'installing' ? status.installation : undefined;
  const bytes = installation?.stage === 'downloading' ? { received: installation.receivedBytes, total: installation.totalBytes } : undefined;

  return (
    <div className="dws-cli-setup">
      {status?.status === 'ready' ? <p role="status">{zh ? 'DWS CLI 已就绪。请运行 dws auth login 授权后重新读取账号。' : 'DWS CLI is ready. Run dws auth login, then reload accounts.'}</p> : null}
      {status?.status === 'installing' && installation ? <ManagedCliProgress program="DWS CLI" zh={zh} stage={installation.stage} progress={bytes?.total ? bytes.received / bytes.total : null} bytes={bytes} /> : null}
      {status?.status === 'missing' || status?.status === 'error' ? (
        <>
          <p>{zh ? 'Astra 可以下载并安装官方 DWS CLI 到本机数据目录，不影响其他工具。' : 'Astra can download the official DWS CLI into its own data directory.'}</p>
          <Button busy={busy} onClick={() => void install()}>
            {status.status === 'error' ? (zh ? '重试安装' : 'Retry install') : zh ? '安装 DWS CLI' : 'Install DWS CLI'}
          </Button>
        </>
      ) : null}
      {status?.status === 'installing' ? (
        <Button variant="secondary" busy={busy} onClick={() => void cancel()}>
          {zh ? '取消安装' : 'Cancel install'}
        </Button>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
