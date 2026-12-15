import { useEffect, useRef, useState } from 'react';
import type { AntigravityAccountCatalog } from '@astra/ai-runtime';
import type { NativeConversationAppClient } from '../features/workspace/workspaceSupport.js';
import { Button } from '../ui/Button.js';
import { ManagedCliProgress } from './ManagedCliProgress.js';
import { ModelProviderAvailableModels, ModelProviderIdentity } from './ModelProviderIdentity.js';

/** CodeBuddy 复用本机已授权账号；缺失 CLI 时由 Astra 准备受管 CLI。 */
export function CodeBuddyAccountSettings({ client, language, choosingModel, onChooseModel }: { client: NativeConversationAppClient | null; language: 'zh-CN' | 'en-US'; choosingModel?: boolean; onChooseModel?: () => Promise<void> }) {
  const zh = language === 'zh-CN';
  const [account, setAccount] = useState<AntigravityAccountCatalog>();
  const [busyAction, setBusyAction] = useState<'login' | 'refresh' | 'cancel' | null>(null);
  /** 自动读取与按钮操作共用同步锁，避免同一帧发出两个请求。 */
  const actionInFlight = useRef(false);
  /** 只接受最后一次读取或账号操作的回执。 */
  const catalogRevision = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [copiedHint, setCopiedHint] = useState(false);

  /** 受管 CLI 不在系统 PATH 中，复制完整路径供用户在终端完成登录。 */
  async function copyLoginCommand(): Promise<void> {
    try {
      await navigator.clipboard.writeText(account?.managedExecutable ?? 'codebuddy');
      setCopiedHint(true);
      setTimeout(() => setCopiedHint(false), 2000);
    } catch {
      // 剪贴板不可用时忽略，路径仍可在界面直接选中复制。
    }
  }

  useEffect(() => {
    if (!client) return;
    let active = true;
    const read = () => {
      if (actionInFlight.current) return;
      const revision = ++catalogRevision.current;
      void client.loadCodeBuddyAccount().then(
        (value) => {
          if (active && revision === catalogRevision.current) setAccount(value);
        },
        (cause: unknown) => {
          if (active && revision === catalogRevision.current) setError(cause instanceof Error ? cause.message : String(cause));
        },
      );
    };
    read();
    return () => {
      active = false;
    };
  }, [client]);

  /** 准备 CLI 或检查账号期间持续读取受管安装进度。 */
  const connecting = account?.status === 'installing' || account?.status === 'signing_in';
  const checking = account?.status === 'checking';
  const busy = busyAction !== null;
  useEffect(() => {
    if (!client || (!connecting && !checking) || busy) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      if (actionInFlight.current) return;
      const revision = ++catalogRevision.current;
      try {
        const value = await client.loadCodeBuddyAccount();
        if (!active) return;
        if (revision === catalogRevision.current) setAccount(value);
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

  /** 账号操作完成后更新卡片状态。 */
  async function changeAccount(action: 'login' | 'refresh' | 'cancel'): Promise<void> {
    if (!client || actionInFlight.current) return;
    actionInFlight.current = true;
    catalogRevision.current += 1;
    setBusyAction(action);
    setError(null);
    try {
      const update = { login: client.startCodeBuddyLogin, refresh: client.refreshCodeBuddyAccount, cancel: client.cancelCodeBuddyLogin };
      setAccount(await update[action]());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      actionInFlight.current = false;
      setBusyAction(null);
    }
  }

  const ready = account?.status === 'ready' && account.models.length > 0;
  const installation = account?.installation;
  const bytes = installation?.stage === 'downloading' ? { received: installation.receivedBytes, total: installation.totalBytes } : undefined;
  const statusLabels = {
    idle: zh ? '未连接' : 'Not connected',
    checking: zh ? '正在检查连接' : 'Checking connection',
    missing_cli: zh ? '需要准备 CLI' : 'CLI setup needed',
    installing: zh ? '正在准备 CLI' : 'Preparing CLI',
    sign_in_required: zh ? '需要登录' : 'Sign-in required',
    signing_in: zh ? '正在检查账号' : 'Checking account',
    verification_required: zh ? '待验证' : 'Verification required',
    ready: zh ? '已连接' : 'Connected',
    unavailable: zh ? '暂不可用' : 'Unavailable',
  };
  return (
    <section className="settings-product-section model-setup-account" aria-label="CodeBuddy">
      <ModelProviderIdentity provider="codebuddy" name="CodeBuddy" connected={ready} busy={connecting || checking || busy}>
        {account ? statusLabels[account.status] : zh ? '正在读取状态' : 'Checking status'}
      </ModelProviderIdentity>
      <div className="model-setup-actions" data-account-status={account?.status}>
        {!connecting ? (
          <Button variant="secondary" busy={busyAction === 'refresh'} disabled={!client || busy || checking || !account} onClick={() => void changeAccount('refresh')}>
            {zh ? '检查连接' : 'Check connection'}
          </Button>
        ) : null}
        {connecting ? (
          <Button variant="secondary" busy={busyAction === 'cancel'} disabled={!client || busy} onClick={() => void changeAccount('cancel')}>
            {zh ? '取消准备' : 'Cancel setup'}
          </Button>
        ) : account && account.status !== 'ready' ? (
          <Button variant="primary" busy={busyAction === 'login'} disabled={!client || busy || checking} onClick={() => void changeAccount('login')}>
            {zh ? '安装并连接' : 'Install and connect'}
          </Button>
        ) : null}
        {ready && onChooseModel ? (
          <Button variant="primary" disabled={busy} busy={choosingModel} onClick={() => void onChooseModel()}>
            {zh ? '选择模型' : 'Choose model'}
          </Button>
        ) : null}
      </div>
      {account?.status === 'installing' && installation ? <ManagedCliProgress program="CodeBuddy CLI" zh={zh} stage={installation.stage} progress={bytes?.total ? bytes.received / bytes.total : null} bytes={bytes} /> : null}
      {account?.status === 'sign_in_required' ? (
        <div className="model-setup-installation-command">
          <div className="model-setup-actions">
            <span>{zh ? '请先在终端运行以下命令并完成登录，再回来检查连接：' : 'Run this command in your terminal and sign in, then check the connection again:'}</span>
            <Button variant="secondary" size="compact" onClick={() => void copyLoginCommand()}>
              {copiedHint ? (zh ? '已复制' : 'Copied') : zh ? '复制命令' : 'Copy command'}
            </Button>
          </div>
          <pre>
            <code>{account.managedExecutable ?? 'codebuddy'}</code>
          </pre>
        </div>
      ) : null}
      {account?.status === 'ready' && !ready ? <p>{zh ? '当前账号暂无可用模型。' : 'No models are available for this account.'}</p> : null}
      {error || (account?.status === 'unavailable' && account.message) ? (
        <p className="model-connection-message" role="alert">
          {error ?? account?.message}
        </p>
      ) : null}
      {account?.status === 'ready' && ready && !onChooseModel ? (
        <ModelProviderAvailableModels
          provider="codebuddy"
          zh={zh}
          models={account.models.map((model) => ({ id: model.id, model: model.id, displayName: model.name }))}
          message={zh ? '此账号暂无可用模型。' : 'No models are available for this account.'}
        />
      ) : null}
    </section>
  );
}
