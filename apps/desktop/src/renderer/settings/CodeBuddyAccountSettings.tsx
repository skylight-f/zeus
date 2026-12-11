import { useEffect, useState } from 'react';
import type { AntigravityAccountCatalog } from '@astra/ai-runtime';
import type { NativeConversationAppClient } from '../features/workspace/workspaceSupport.js';
import { Button } from '../ui/Button.js';
import { ModelProviderAvailableModels, ModelProviderIdentity } from './ModelProviderIdentity.js';

/** 复用已在官方 CLI 授权的账号，状态以 ACP 探测结果为准。 */
export function CodeBuddyAccountSettings({ client, language, choosingModel, onChooseModel }: { client: NativeConversationAppClient | null; language: 'zh-CN' | 'en-US'; choosingModel?: boolean; onChooseModel?: () => Promise<void> }) {
  const zh = language === 'zh-CN';
  const [account, setAccount] = useState<AntigravityAccountCatalog>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!client) return;
    let active = true;
    void client
      .loadCodeBuddyAccount()
      .then((value) => {
        if (active) setAccount((current) => current ?? value);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [client]);
  const ready = account?.status === 'ready' && account.models.length > 0;
  async function refresh() {
    if (!client) return;
    setBusy(true);
    setError(false);
    try {
      setAccount(await client.refreshCodeBuddyAccount());
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-product-section model-setup-account" aria-label="CodeBuddy">
      <ModelProviderIdentity provider="codebuddy" name="CodeBuddy" connected={ready} busy={busy}>
        {ready ? (zh ? '已连接' : 'Connected') : zh ? '使用本机 CodeBuddy CLI 登录' : 'Uses the local CodeBuddy CLI sign-in'}
      </ModelProviderIdentity>
      {error ? <p role="alert">{zh ? '无法检查 CodeBuddy 账号，请重试。' : 'Unable to check CodeBuddy. Try again.'}</p> : null}
      {account?.status === 'missing_cli' ? <p>{zh ? '请先安装腾讯官方 CodeBuddy CLI。' : 'Install the official CodeBuddy CLI first.'}</p> : null}
      {account?.status === 'sign_in_required' ? <p>{zh ? '请先在终端运行 codebuddy 并完成登录。' : 'Run codebuddy in your terminal and sign in.'}</p> : null}
      {account?.status === 'ready' && !ready ? <p>{zh ? '当前账号未提供 Hy4 flash 限免模型。' : 'Hy4 flash free is unavailable for this account.'}</p> : null}
      {account?.status === 'unavailable' && account.message ? <p role="status">{account.message}</p> : null}
      <div className="model-setup-actions">
        <Button onClick={() => void refresh()} disabled={!client || busy || choosingModel}>
          {zh ? '检查连接' : 'Check connection'}
        </Button>
        {ready && onChooseModel ? (
          <Button onClick={() => void onChooseModel()} disabled={!client || busy || choosingModel}>
            {zh ? '选择模型' : 'Choose model'}
          </Button>
        ) : null}
      </div>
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
