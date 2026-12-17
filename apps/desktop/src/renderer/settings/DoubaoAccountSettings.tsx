import { useEffect, useRef, useState } from 'react';
import type { AntigravityAccountCatalog } from '@astra/ai-runtime';
import { codexCapabilitiesChangedEvent } from '../features/codex/codexApiClient.js';
import type { NativeConversationAppClient } from '../features/workspace/workspaceSupport.js';
import { Button } from '../ui/Button.js';
import { ManagedCliProgress } from './ManagedCliProgress.js';
import { ModelProviderAvailableModels, ModelProviderIdentity } from './ModelProviderIdentity.js';

/** 修改豆包账号接入状态的操作。 */
type AccountAction = 'login' | 'refresh' | 'cancel' | 'logout';

/** 豆包通过官方 CLI 扫码登录，设置页只展示脱敏状态、二维码和当前模型目录。 */
export function DoubaoAccountSettings({ client, language, choosingModel, onChooseModel }: { client: NativeConversationAppClient | null; language: 'zh-CN' | 'en-US'; choosingModel?: boolean; onChooseModel?: () => Promise<void> }) {
  const zh = language === 'zh-CN';
  const [catalog, setCatalog] = useState<AntigravityAccountCatalog>();
  const [busyAction, setBusyAction] = useState<AccountAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 自动读取与按钮操作共用同步锁，避免同一帧发出两个请求。 */
  const actionInFlight = useRef(false);
  /** 只接纳最后一次读取或账号操作的回执。 */
  const catalogRevision = useRef(0);

  useEffect(() => {
    if (!client) return;
    let active = true;
    const read = () => {
      if (actionInFlight.current) return;
      const revision = ++catalogRevision.current;
      void client.loadDoubaoAccount().then(
        (value) => {
          if (active && revision === catalogRevision.current) setCatalog(value);
        },
        (cause: unknown) => {
          if (active && revision === catalogRevision.current) setError(cause instanceof Error ? cause.message : String(cause));
        },
      );
    };
    read();
    window.addEventListener(codexCapabilitiesChangedEvent, read);
    return () => {
      active = false;
      window.removeEventListener(codexCapabilitiesChangedEvent, read);
    };
  }, [client]);

  const connecting = catalog?.status === 'installing' || catalog?.status === 'signing_in';
  const checking = catalog?.status === 'checking';
  const busy = busyAction !== null;

  useEffect(() => {
    if (!client || (!connecting && !checking) || busy) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      if (actionInFlight.current) return;
      const revision = ++catalogRevision.current;
      try {
        const value = await client.loadDoubaoAccount();
        if (!active) return;
        if (revision === catalogRevision.current) setCatalog(value);
        if (value.status !== 'installing' && value.status !== 'signing_in' && value.status !== 'checking') return;
      } catch (cause) {
        if (!active) return;
        if (revision === catalogRevision.current) setError(cause instanceof Error ? cause.message : String(cause));
      }
      timer = window.setTimeout(() => void poll(), 1200);
    };
    timer = window.setTimeout(() => void poll(), 1200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [busy, checking, client, connecting]);

  async function changeAccount(action: AccountAction): Promise<void> {
    if (!client || actionInFlight.current) return;
    actionInFlight.current = true;
    catalogRevision.current += 1;
    setBusyAction(action);
    setError(null);
    try {
      const update = {
        login: client.startDoubaoLogin,
        refresh: client.refreshDoubaoAccount,
        cancel: client.cancelDoubaoLogin,
        logout: client.logoutDoubaoAccount,
      };
      setCatalog(await update[action]());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      actionInFlight.current = false;
      setBusyAction(null);
    }
  }

  const ready = catalog?.status === 'ready' && catalog.models.length > 0;
  const installation = catalog?.installation;
  const bytes = installation?.stage === 'downloading' ? { received: installation.receivedBytes, total: installation.totalBytes } : undefined;
  const statusLabels = {
    idle: zh ? '未连接' : 'Not connected',
    checking: zh ? '正在检查连接' : 'Checking connection',
    missing_cli: zh ? '需要准备 CLI' : 'CLI setup needed',
    installing: zh ? '正在准备 CLI' : 'Preparing CLI',
    sign_in_required: zh ? '需要扫码登录' : 'QR sign-in required',
    signing_in: zh ? '等待豆包扫码登录' : 'Waiting for Doubao QR sign-in',
    verification_required: zh ? '待验证' : 'Verification required',
    ready: zh ? '已连接' : 'Connected',
    unavailable: zh ? '暂不可用' : 'Unavailable',
  };
  const message = error ?? catalog?.message;
  return (
    <section className="settings-product-section model-setup-account" aria-label="豆包">
      <ModelProviderIdentity provider="doubao" name="豆包" connected={ready} busy={connecting || checking || busy}>
        {catalog ? (ready ? (zh ? '模型已连接' : 'Models connected') : statusLabels[catalog.status]) : zh ? '正在读取状态' : 'Checking status'}
      </ModelProviderIdentity>
      <div className="model-setup-actions" data-account-status={catalog?.status}>
        {!connecting ? (
          <Button variant="secondary" busy={busyAction === 'refresh'} disabled={!client || busy || checking || !catalog} onClick={() => void changeAccount('refresh')}>
            {zh ? '检查连接' : 'Check connection'}
          </Button>
        ) : null}
        {connecting ? (
          <Button variant="secondary" busy={busyAction === 'cancel'} disabled={!client || busy} onClick={() => void changeAccount('cancel')}>
            {zh ? '取消登录' : 'Cancel sign-in'}
          </Button>
        ) : catalog && catalog.status !== 'ready' ? (
          <Button variant="primary" busy={busyAction === 'login'} disabled={!client || busy || checking} onClick={() => void changeAccount('login')}>
            {catalog.status === 'missing_cli' ? (zh ? '安装并登录' : 'Install and sign in') : catalog.status === 'sign_in_required' || catalog.status === 'unavailable' ? (zh ? '重新扫码登录' : 'Sign in again') : zh ? '扫码登录' : 'Sign in'}
          </Button>
        ) : null}
        {ready ? (
          <Button variant="secondary" busy={busyAction === 'logout'} disabled={!client || busy || checking} onClick={() => void changeAccount('logout')}>
            {zh ? '退出登录' : 'Sign out'}
          </Button>
        ) : null}
        {ready && onChooseModel ? (
          <Button variant="primary" disabled={busy} busy={choosingModel} onClick={() => void onChooseModel()}>
            {zh ? '选择模型' : 'Choose model'}
          </Button>
        ) : null}
      </div>
      {catalog?.status === 'installing' && installation ? <ManagedCliProgress program="豆包 CLI" zh={zh} stage={installation.stage} progress={bytes?.total ? bytes.received / bytes.total : null} bytes={bytes} /> : null}
      {catalog?.status === 'signing_in' && catalog.qrImageDataUrl ? (
        <div className="doubao-login-qr" role="status">
          <img src={catalog.qrImageDataUrl} alt={zh ? '豆包登录二维码' : 'Doubao sign-in QR code'} />
          <span>{zh ? '请使用豆包移动端扫码并在手机上确认。' : 'Scan with the Doubao mobile app and confirm on your phone.'}</span>
        </div>
      ) : null}
      {catalog?.status === 'ready' && !ready ? <p>{zh ? '当前账号暂无可用模型。' : 'No models are available for this account.'}</p> : null}
      {message ? (
        <p className="model-connection-message" role="alert">
          {message}
        </p>
      ) : null}
      {catalog?.status === 'ready' && ready && !onChooseModel ? (
        <ModelProviderAvailableModels
          provider="doubao"
          zh={zh}
          models={catalog.models.map((model) => ({ id: model.id, model: model.id, displayName: model.name }))}
          message={zh ? '此账号暂无可用模型。' : 'No models are available for this account.'}
        />
      ) : null}
    </section>
  );
}
