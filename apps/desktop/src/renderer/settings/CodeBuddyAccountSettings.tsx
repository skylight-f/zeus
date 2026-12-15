import { useEffect, useRef, useState } from 'react';
import type { AntigravityAccountCatalog } from '@astra/ai-runtime';
import { codexCapabilitiesChangedEvent } from '../features/codex/codexApiClient.js';
import type { NativeConversationAppClient } from '../features/workspace/workspaceSupport.js';
import { Button } from '../ui/Button.js';
import { ManagedCliProgress } from './ManagedCliProgress.js';
import { ModelProviderAvailableModels, ModelProviderIdentity } from './ModelProviderIdentity.js';
import { WorkBuddyCreditsPanel } from './WorkBuddyCreditsPanel.js';

/** 修改 CodeBuddy 账号接入状态的操作。 */
type AccountAction = 'login' | 'add' | 'refresh' | 'cancel' | 'switch';

/** 登录方式的中文名称优先于 CLI 自带英文说明。 */
function loginMethodLabel(method: { id: string; name: string }, zh: boolean): string {
  switch (method.id) {
    case 'internal':
      return zh ? '微信登录' : 'WeChat';
    case 'external':
      return zh ? 'Google / GitHub 登录' : 'Google / GitHub';
    case 'selfhosted':
      return zh ? '企业域名登录' : 'Enterprise domain';
    case 'iOA':
      return zh ? 'iOA 登录' : 'iOA';
    default:
      return method.name;
  }
}

/** 账号没有昵称时使用可区分的本地名称。 */
function accountLabel(account: { id: string; name?: string; enterpriseName?: string }, zh: boolean): string {
  const fallback = account.id === 'default' ? (zh ? '本机账号' : 'Local account') : zh ? '腾讯账号' : 'Tencent account';
  const name = account.name?.trim() || fallback;
  return account.enterpriseName ? `${name} · ${account.enterpriseName}` : name;
}

/** CodeBuddy 账号由 Astra 保存多份独立凭据，支持浏览器登录、自动登录和快速切换。 */
export function CodeBuddyAccountSettings({ client, language, choosingModel, onChooseModel }: { client: NativeConversationAppClient | null; language: 'zh-CN' | 'en-US'; choosingModel?: boolean; onChooseModel?: () => Promise<void> }) {
  const zh = language === 'zh-CN';
  const [catalog, setCatalog] = useState<AntigravityAccountCatalog>();
  const [busyAction, setBusyAction] = useState<AccountAction | null>(null);
  /** 自动读取与按钮操作共用同步锁，避免同一帧发出两个请求。 */
  const actionInFlight = useRef(false);
  /** 只接受最后一次读取或账号操作的回执。 */
  const catalogRevision = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [loginMethod, setLoginMethod] = useState('');
  /** 合并后的 WorkBuddy 积分面板跟随“检查连接”一起刷新。 */
  const [workBuddyRefresh, setWorkBuddyRefresh] = useState(0);
  /** 添加或切换 CodeBuddy 账号后同步刷新 WorkBuddy 多账号积分与签到。 */
  const lastAccountSignature = useRef<string | null>(null);

  useEffect(() => {
    if (!client) return;
    let active = true;
    /** 读取冷启动、自动登录和其他窗口更新的账号目录。 */
    const read = () => {
      if (actionInFlight.current) return;
      const revision = ++catalogRevision.current;
      void client.loadCodeBuddyAccount().then(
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

  /** 准备 CLI、等待浏览器授权和检查账号期间持续读取最新状态。 */
  const connecting = catalog?.status === 'installing' || catalog?.status === 'signing_in';

  useEffect(() => {
    if (!catalog) return;
    const signature = `${catalog.account?.id ?? ''}:${catalog.accounts?.length ?? 0}`;
    if (lastAccountSignature.current === null) {
      lastAccountSignature.current = signature;
      return;
    }
    if (lastAccountSignature.current !== signature) {
      lastAccountSignature.current = signature;
      setWorkBuddyRefresh((value) => value + 1);
    }
  }, [catalog]);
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
        const value = await client.loadCodeBuddyAccount();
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

  const loginMethods = catalog?.loginMethods ?? [];
  const defaultMethod = catalog?.loginMethod && loginMethods.some((method) => method.id === catalog.loginMethod) ? catalog.loginMethod : (loginMethods[0]?.id ?? '');
  const selectedMethod = loginMethods.some((method) => method.id === loginMethod) ? loginMethod : defaultMethod;

  /** 账号操作完成后更新卡片状态及模型目录。 */
  async function changeAccount(action: AccountAction, input?: { accountId?: string; newAccount?: boolean }): Promise<void> {
    if (!client || actionInFlight.current) return;
    actionInFlight.current = true;
    catalogRevision.current += 1;
    setBusyAction(action);
    setError(null);
    try {
      let next: AntigravityAccountCatalog;
      if (action === 'login') next = await client.startCodeBuddyLogin({ ...(selectedMethod ? { methodId: selectedMethod } : {}) });
      else if (action === 'add') next = await client.startCodeBuddyLogin({ newAccount: true, ...(selectedMethod ? { methodId: selectedMethod } : {}) });
      else if (action === 'switch') next = await client.switchCodeBuddyAccount(input?.accountId ?? '');
      else if (action === 'refresh') next = await client.refreshCodeBuddyAccount();
      else next = await client.cancelCodeBuddyLogin();
      setCatalog(next);
      if (action === 'refresh') setWorkBuddyRefresh((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      actionInFlight.current = false;
      setBusyAction(null);
    }
  }

  const ready = catalog?.status === 'ready' && catalog.models.length > 0;
  const activeAccount = catalog?.account;
  const accounts = catalog?.accounts ?? [];
  const installation = catalog?.installation;
  const bytes = installation?.stage === 'downloading' ? { received: installation.receivedBytes, total: installation.totalBytes } : undefined;
  const statusLabels = {
    idle: zh ? '未连接' : 'Not connected',
    checking: zh ? '正在检查连接' : 'Checking connection',
    missing_cli: zh ? '需要准备 CLI' : 'CLI setup needed',
    installing: zh ? '正在准备 CLI' : 'Preparing CLI',
    sign_in_required: zh ? '需要登录' : 'Sign-in required',
    signing_in: zh ? '等待浏览器授权' : 'Waiting for browser sign-in',
    verification_required: zh ? '待验证' : 'Verification required',
    ready: zh ? '已连接' : 'Connected',
    unavailable: zh ? '暂不可用' : 'Unavailable',
  };
  const message = error ?? catalog?.message;
  return (
    <section className="settings-product-section model-setup-account" aria-label="WorkBuddy / CodeBuddy">
      <ModelProviderIdentity provider="codebuddy" name="WorkBuddy / CodeBuddy" connected={ready} busy={connecting || checking || busy}>
        {catalog ? (ready && activeAccount ? (zh ? `模型已连接 · ${accountLabel(activeAccount, zh)}` : `Models connected · ${accountLabel(activeAccount, zh)}`) : statusLabels[catalog.status]) : zh ? '正在读取状态' : 'Checking status'}
      </ModelProviderIdentity>
      <div className="model-setup-actions" data-account-status={catalog?.status}>
        {!connecting ? (
          <Button variant="secondary" busy={busyAction === 'refresh'} disabled={!client || busy || checking || !catalog} onClick={() => void changeAccount('refresh')}>
            {zh ? '检查连接' : 'Check connection'}
          </Button>
        ) : null}
        {!connecting && accounts.length > 1 ? (
          <select
            className="codebuddy-account-select"
            aria-label={zh ? '切换账号' : 'Switch account'}
            value={activeAccount?.id ?? ''}
            disabled={!client || busy || checking}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (next && next !== activeAccount?.id) void changeAccount('switch', { accountId: next });
            }}
          >
            {accounts.map((item) => (
              <option key={item.id} value={item.id}>
                {accountLabel(item, zh)}
              </option>
            ))}
          </select>
        ) : null}
        {ready ? (
          <Button variant="secondary" busy={busyAction === 'add'} disabled={!client || busy || checking} onClick={() => void changeAccount('add')}>
            {zh ? '添加账号' : 'Add account'}
          </Button>
        ) : null}
        {connecting ? (
          <Button variant="secondary" busy={busyAction === 'cancel'} disabled={!client || busy} onClick={() => void changeAccount('cancel')}>
            {zh ? '取消登录' : 'Cancel sign-in'}
          </Button>
        ) : catalog && catalog.status !== 'ready' ? (
          <>
            {loginMethods.length > 1 ? (
              <select className="codebuddy-login-method-select" aria-label={zh ? '登录方式' : 'Sign-in method'} value={selectedMethod} disabled={!client || busy || checking} onChange={(event) => setLoginMethod(event.currentTarget.value)}>
                {loginMethods.map((method) => (
                  <option key={method.id} value={method.id}>
                    {loginMethodLabel(method, zh)}
                  </option>
                ))}
              </select>
            ) : null}
            <Button variant="primary" busy={busyAction === 'login'} disabled={!client || busy || checking} onClick={() => void changeAccount('login')}>
              {catalog.status === 'missing_cli' ? (zh ? '安装并登录' : 'Install and sign in') : catalog.status === 'sign_in_required' || catalog.status === 'unavailable' ? (zh ? '重新登录' : 'Sign in again') : zh ? '登录' : 'Sign in'}
            </Button>
          </>
        ) : null}
        {ready && onChooseModel ? (
          <Button variant="primary" disabled={busy} busy={choosingModel} onClick={() => void onChooseModel()}>
            {zh ? '选择模型' : 'Choose model'}
          </Button>
        ) : null}
      </div>
      {catalog?.status === 'installing' && installation ? <ManagedCliProgress program="CodeBuddy CLI" zh={zh} stage={installation.stage} progress={bytes?.total ? bytes.received / bytes.total : null} bytes={bytes} /> : null}
      {catalog?.status === 'ready' && !ready ? <p>{zh ? '当前账号暂无可用模型。' : 'No models are available for this account.'}</p> : null}
      {message ? (
        <p className="model-connection-message" role="alert">
          {message}
        </p>
      ) : null}
      {catalog?.status === 'ready' && ready && !onChooseModel ? (
        <ModelProviderAvailableModels
          provider="codebuddy"
          zh={zh}
          models={catalog.models.map((model) => ({ id: model.id, model: model.id, displayName: model.name }))}
          message={zh ? '此账号暂无可用模型。' : 'No models are available for this account.'}
        />
      ) : null}
      <WorkBuddyCreditsPanel client={client} language={language} refreshSignal={workBuddyRefresh} />
    </section>
  );
}
