import type { DwsCliAuthStatus } from '@astra/shared';
import { useEffect, useRef, useState } from 'react';
import type { PersonalScheduleApiClient } from '../features/schedule/personalScheduleApiClient.js';
import { Button } from '../ui/Button.js';

/** 安装后或没有已授权账号时的授权入口，由 DWS CLI 自动打开系统浏览器完成登录。 */
type DwsCliAuthClient = Pick<PersonalScheduleApiClient, 'loadDwsCliAuthStatus' | 'startDwsCliAuth' | 'cancelDwsCliAuth'>;

export function DwsCliAuth({
  client,
  zh,
  autoStart = false,
  onAuthorized,
}: {
  client: DwsCliAuthClient | null;
  zh: boolean;
  /** 安装完成等场景自动拉起一次浏览器授权，只触发一次。 */
  autoStart?: boolean;
  onAuthorized?: () => void;
}) {
  const [status, setStatus] = useState<DwsCliAuthStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  const notified = useRef(false);
  const observedRunning = useRef(false);
  const autoStarted = useRef(false);

  useEffect(() => {
    if (!client) return;
    let active = true;
    void client
      .loadDwsCliAuthStatus()
      .then((value) => {
        if (active) setStatus(value);
      })
      .catch(() => {
        if (active) setError(zh ? '无法读取授权状态。' : 'Could not read authorization status.');
      });
    return () => {
      active = false;
    };
  }, [client, zh]);

  /** 运行中持续读取真实状态；授权或失败后停止轮询。 */
  useEffect(() => {
    if (!client || status?.status !== 'running') return;
    let active = true;
    let timer: number;
    const poll = async () => {
      const current = ++revision.current;
      try {
        const value = await client.loadDwsCliAuthStatus();
        if (!active || current !== revision.current) return;
        setStatus(value);
      } catch {
        if (active) setError(zh ? '无法读取授权进度，请重试。' : 'Could not read authorization progress. Retry.');
      }
      if (active) timer = window.setTimeout(() => void poll(), 1200);
    };
    timer = window.setTimeout(() => void poll(), 1200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [client, status?.status, zh]);

  useEffect(() => {
    if (status?.status === 'running') observedRunning.current = true;
  }, [status?.status]);

  /** 只在本组件观察到一次授权成功后通知刷新账号，避免复用历史成功状态反复触发。 */
  useEffect(() => {
    if (status?.status === 'succeeded' && observedRunning.current && !notified.current) {
      notified.current = true;
      onAuthorized?.();
    }
  }, [onAuthorized, status?.status]);

  async function start() {
    if (!client || busy) return;
    setBusy(true);
    setError('');
    notified.current = false;
    observedRunning.current = true;
    try {
      const value = await client.startDwsCliAuth();
      setStatus(value);
    } catch (cause) {
      observedRunning.current = false;
      setError(cause instanceof Error && cause.message ? cause.message : zh ? '无法开始授权，请重试。' : 'Could not start authorization. Try again.');
    } finally {
      setBusy(false);
    }
  }

  /** 自动授权只在初始状态为 idle 时触发，已在运行的任务直接跟随进度。 */
  useEffect(() => {
    if (!client || !autoStart || !status || autoStarted.current) return;
    autoStarted.current = true;
    if (status.status !== 'idle') return;
    void start();
  }, [autoStart, client, status?.status]);

  async function cancel() {
    if (!client || busy) return;
    setBusy(true);
    setError('');
    try {
      setStatus(await client.cancelDwsCliAuth());
    } catch {
      setError(zh ? '取消授权失败，请重试。' : 'Could not cancel authorization. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (!client) return null;
  const authorizationUrl = status?.status === 'running' ? status.authorizationUrl : undefined;

  return (
    <div className="dws-cli-setup">
      {status?.status === 'running' ? (
        <>
          <p role="status">{zh ? '已打开浏览器，请在浏览器中完成钉钉授权…' : 'Browser opened. Complete DingTalk authorization there…'}</p>
          {authorizationUrl ? (
            <p>
              <a href={authorizationUrl} target="_blank" rel="noreferrer">
                {zh ? '浏览器没有自动打开？点击这里授权' : 'Browser did not open? Authorize here'}
              </a>
            </p>
          ) : null}
          <Button variant="secondary" busy={busy} onClick={() => void cancel()}>
            {zh ? '取消授权' : 'Cancel authorization'}
          </Button>
        </>
      ) : status?.status === 'error' ? (
        <>
          <p role="alert">{status.message}</p>
          <Button busy={busy} onClick={() => void start()}>
            {zh ? '重新授权' : 'Retry authorization'}
          </Button>
        </>
      ) : status?.status === 'succeeded' ? (
        <p role="status">{status.message ? (zh ? `钉钉已授权：${status.message}` : `Authorized: ${status.message}`) : zh ? '钉钉授权成功。' : 'DingTalk authorization succeeded.'}</p>
      ) : (
        <Button busy={busy || status === null} onClick={() => void start()}>
          {zh ? '授权登录' : 'Authorize'}
        </Button>
      )}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
