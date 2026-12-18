import { SettingsSaveStatus, type SettingsSaveState } from './useSettingsAutosave.js';
import { useEffect, useRef, useState } from 'react';
import { EyeIcon } from '@phosphor-icons/react/dist/csr/Eye';
import { EyeSlashIcon } from '@phosphor-icons/react/dist/csr/EyeSlash';
import type { SaveZentaoInstanceRequest, ZentaoInstanceRecord, ZentaoInstanceVerifyResult } from '@astra/shared';
import type { DashboardClient } from '../apiClient.js';
import { Button } from '../ui/Button.js';
import { ConfirmPopconfirm } from '../ui/ConfirmPopconfirm.js';
import { formatVisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { JenkinsInstancesSection, type JenkinsClient } from './JenkinsInstancesSection.js';

interface ZentaoInstanceDraft {
  id: string | null;
  baseUrl: string;
  account: string;
  password: string;
}

/** 实例编辑器只使用集成接口；密码读取必须由查看按钮触发。 */
type ZentaoClient = Pick<DashboardClient, 'loadZentaoInstances' | 'createZentaoInstance' | 'updateZentaoInstance' | 'deleteZentaoInstance' | 'clearZentaoInstancePassword' | 'verifyZentaoInstance' | 'revealZentaoInstancePassword'>;

export function ZentaoSettingsPane(props: { language: 'zh-CN' | 'en-US'; client: (ZentaoClient & JenkinsClient) | null }) {
  const zh = props.language === 'zh-CN';
  const [instances, setInstances] = useState<ZentaoInstanceRecord[]>([]);
  const [draft, setDraft] = useState<ZentaoInstanceDraft>(() => emptyDraft());
  const [status, setStatus] = useState<'loading' | 'idle' | 'saving' | 'deleting' | 'verifying' | 'revealing'>('loading');
  const [message, setMessage] = useState<string | null>(null);
  /** 保存结果与验证、删除反馈分别显示。 */
  const [saveState, setSaveState] = useState<SettingsSaveState>('idle');
  /** 保存指纹不包含钥匙串读取的密码。 */
  const savedDraft = useRef('');
  /** 防止失焦与点击在同一帧重复创建。 */
  const savingRef = useRef(false);
  /** 保存过的密码与替换草稿分开，查看不会导致密码再次写入。 */
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null);
  /** 页面默认遮挡密码，切换实例和保存后恢复遮挡。 */
  const [passwordVisible, setPasswordVisible] = useState(false);
  /** 页面离开或切换实例后丢弃迟到的密码响应。 */
  const passwordRequest = useRef(0);

  useEffect(() => {
    let active = true;
    if (!props.client) {
      setStatus('idle');
      return () => {
        active = false;
      };
    }
    void props.client
      .loadZentaoInstances()
      .then((items) => {
        if (!active) return;
        setInstances(items);
        if (items[0]) selectInstance(items[0]);
        setStatus('idle');
      })
      .catch((error: unknown) => {
        if (!active) return;
        setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
        setStatus('idle');
      });
    return () => {
      active = false;
      passwordRequest.current += 1;
    };
  }, [props.client]);

  const busy = status !== 'idle';
  const current = draft.id ? (instances.find((instance) => instance.id === draft.id) ?? null) : null;
  const creating = draft.id === null;
  const draftDirty = !creating && JSON.stringify(draft) !== savedDraft.current;
  const canSave = Boolean(draft.baseUrl.trim());

  /** 选中实例即填入公开账号；密码保持空草稿并只显示遮挡提示。 */
  function selectInstance(instance: ZentaoInstanceRecord): void {
    hidePassword();
    /** 记录真实回读值用于跳过未修改的输入。 */
    const next = { id: instance.id, baseUrl: `${instance.host}${instance.basePath}`, account: instance.account, password: '' };
    savedDraft.current = JSON.stringify(next);
    setDraft(next);
    setSaveState('idle');
    setMessage(null);
  }

  function startNew(): void {
    hidePassword();
    savedDraft.current = '';
    setDraft(emptyDraft());
    setSaveState('idle');
    setMessage(null);
  }

  function cancelNew(): void {
    const first = instances[0];
    if (first) selectInstance(first);
  }

  /** 隐藏时清除从钥匙串读取的副本，不清除用户正在输入的替换草稿。 */
  function hidePassword(): void {
    passwordRequest.current += 1;
    setRevealedPassword(null);
    setPasswordVisible(false);
  }

  /** 主动查看才读取已保存密码，密码不进入消息或错误详情。 */
  async function togglePassword(): Promise<void> {
    if (passwordVisible) {
      hidePassword();
      return;
    }
    if (draft.password || !current?.passwordConfigured) {
      setPasswordVisible(true);
      return;
    }
    if (!props.client || !draft.id || busy) return;
    /** 绑定本次请求与当前编辑器。 */
    const request = ++passwordRequest.current;
    setStatus('revealing');
    try {
      /** 返回值仅保留在当前组件状态。 */
      const result = await props.client.revealZentaoInstancePassword(draft.id);
      if (request !== passwordRequest.current) return;
      setRevealedPassword(result.password);
      setPasswordVisible(true);
      if (result.password === null) setMessage(zh ? '当前实例未保存密码。' : 'No password is saved for this instance.');
    } catch (error) {
      if (request === passwordRequest.current) setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      if (request === passwordRequest.current) setStatus('idle');
    }
  }

  async function reloadInstances(preferredId?: string): Promise<void> {
    if (!props.client) return;
    const items = await props.client.loadZentaoInstances();
    setInstances(items);
    const selected = items.find((instance) => instance.id === preferredId);
    if (selected) selectInstance(selected);
  }

  function buildSaveInput(): SaveZentaoInstanceRequest {
    return {
      baseUrl: draft.baseUrl,
      account: draft.account,
      ...(draft.password.trim() ? { password: draft.password } : {}),
    };
  }

  async function save(): Promise<void> {
    if (!props.client || busy || savingRef.current || !canSave || (!creating && !draftDirty)) return;
    const wasNew = creating;
    savingRef.current = true;
    setSaveState('saving');
    setStatus('saving');
    setMessage(null);
    try {
      const input = buildSaveInput();
      const saved = draft.id ? await props.client.updateZentaoInstance(draft.id, input) : await props.client.createZentaoInstance(input);
      await reloadInstances(saved.id);
      setSaveState('saved');
      const authenticated = saved.authenticationStatus === 'authenticated';
      setMessage(
        wasNew
          ? authenticated
            ? zh
              ? '已创建实例并登录成功。'
              : 'Instance created and signed in.'
            : zh
              ? '已创建实例，但登录验证未通过，请检查账号和密码。'
              : 'Instance created, but sign-in verification failed. Check the account and password.'
          : authenticated
            ? zh
              ? '已保存修改，登录验证通过。'
              : 'Changes saved and sign-in verified.'
            : zh
              ? '已保存修改，但登录验证未通过，请检查账号和密码。'
              : 'Changes saved, but sign-in verification failed. Check the account and password.',
      );
    } catch (error) {
      setSaveState('failed');
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      savingRef.current = false;
      setStatus('idle');
    }
  }

  async function verify(): Promise<void> {
    if (!props.client || !draft.id || busy || draftDirty) return;
    setStatus('verifying');
    setMessage(null);
    try {
      const result: ZentaoInstanceVerifyResult = await props.client.verifyZentaoInstance(draft.id);
      // 密码存在不代表已登录；网络故障不撤销之前已确认的身份。
      setInstances((items) => items.map((item) => (item.id === draft.id ? { ...item, authenticationStatus: result.ok ? 'authenticated' : result.code === 'network_failed' ? item.authenticationStatus : 'unauthenticated' } : item)));
      setMessage(
        result.ok
          ? zh
            ? '已通过禅道登录验证。'
            : 'ZenTao sign-in verified.'
          : formatVisibleApplicationError({ ...result, cause: result.cause ?? { code: `ASTRA_ZENTAO_${result.code.toUpperCase()}`, message: result.message } }, zh ? 'zh-CN' : 'en'),
      );
    } catch (error) {
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      setStatus('idle');
    }
  }

  async function clearPassword(): Promise<void> {
    if (!props.client || !draft.id || busy) return;
    setStatus('saving');
    try {
      await props.client.clearZentaoInstancePassword(draft.id);
      await reloadInstances(draft.id);
      setMessage(zh ? '密码已从钥匙串清除，解析将回退为浏览器登录。' : 'Password cleared from Keychain. Parsing will fall back to browser sign-in.');
    } catch (error) {
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      setStatus('idle');
    }
  }

  async function removeInstance(): Promise<void> {
    if (!props.client || !draft.id || busy) return;
    setStatus('deleting');
    try {
      await props.client.deleteZentaoInstance(draft.id);
      const items = await props.client.loadZentaoInstances();
      setInstances(items);
      hidePassword();
      if (items[0]) selectInstance(items[0]);
      else {
        savedDraft.current = '';
        setDraft(emptyDraft());
        setSaveState('idle');
      }
      setMessage(zh ? '禅道实例已删除。' : 'ZenTao instance deleted.');
    } catch (error) {
      setMessage(formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en'));
    } finally {
      setStatus('idle');
    }
  }

  return (
    <section className="settings-product-pane zentao-settings-pane third-party-settings-pane" aria-label={zh ? '第三方接入' : 'Third-party integrations'}>
      <header className="settings-page-heading">
        <span>
          <h2 className="settings-page-title">{zh ? '第三方接入' : 'Third-party integrations'}</h2>
        </span>
        <SettingsSaveStatus status={saveState} language={props.language} />
      </header>
      <section className="third-party-instance-section" aria-label={zh ? '禅道实例' : 'ZenTao instances'}>
        <header className="settings-section-heading model-connections-heading">
          <span>
            <strong>{zh ? '禅道实例' : 'ZenTao instances'}</strong>
          </span>
          {status !== 'loading' && instances.length > 0 ? (
            <Button variant="secondary" size="compact" onClick={() => (creating ? cancelNew() : startNew())} disabled={busy}>
              {creating ? (zh ? '取消新建' : 'Cancel') : zh ? '新建实例' : 'New instance'}
            </Button>
          ) : null}
        </header>

        <div className={instances.length === 0 ? 'model-connections-layout is-empty' : 'model-connections-layout'}>
          {instances.length === 0 ? null : (
            <nav className="model-connection-list" aria-label={zh ? '禅道实例列表' : 'ZenTao instance list'}>
              {instances.map((instance) => (
                <Button unstyled key={instance.id} type="button" className={draft.id === instance.id ? 'selected' : ''} aria-current={draft.id === instance.id ? 'true' : undefined} disabled={busy} onClick={() => selectInstance(instance)}>
                  <span>
                    <strong>{instance.host}</strong>
                    <small>{instance.account || (zh ? '未配置账号' : 'No account')}</small>
                  </span>
                  <em data-configured={instance.authenticationStatus === 'authenticated' || undefined}>
                    {instance.authenticationStatus === 'authenticated' ? (zh ? '已登录' : 'Signed in') : instance.passwordConfigured ? (zh ? '未登录 · 密码已保存' : 'Signed out · password saved') : zh ? '未登录' : 'Signed out'}
                  </em>
                </Button>
              ))}
            </nav>
          )}

          <fieldset
            onInput={() => {
              setSaveState('idle');
              setMessage(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
              event.preventDefault();
              void save();
            }}
            disabled={busy}
            className="model-connection-editor"
            aria-label={zh ? '禅道实例编辑器' : 'ZenTao instance editor'}
          >
            {instances.length === 0 ? (
              <p className="third-party-instance-empty">
                {status === 'loading' ? (zh ? '正在读取禅道实例…' : 'Loading ZenTao instances…') : zh ? '还没有禅道实例，填写实例地址创建第一个实例。' : 'No ZenTao instances yet. Fill in the instance URL to create one.'}
              </p>
            ) : null}
            <div className="model-connection-field-grid">
              <label className="model-connection-wide-field">
                <span>{zh ? '实例地址' : 'Instance URL'}</span>
                <input
                  value={draft.baseUrl}
                  placeholder="https://zentao.example.com/zentao/"
                  onChange={(event) => {
                    const baseUrl = event.currentTarget.value;
                    setDraft((value) => ({ ...value, baseUrl }));
                  }}
                />
              </label>
              <label>
                <span>{zh ? '账号' : 'Account'}</span>
                <input
                  autoComplete="off"
                  value={draft.account}
                  onChange={(event) => {
                    const account = event.currentTarget.value;
                    setDraft((value) => ({ ...value, account }));
                  }}
                />
              </label>
              <label>
                <span>{current?.passwordConfigured ? (zh ? '替换密码' : 'Replace password') : zh ? '密码' : 'Password'}</span>
                <span className="settings-secret-control">
                  <input
                    type={passwordVisible ? 'text' : 'password'}
                    autoComplete="off"
                    value={passwordVisible ? (revealedPassword ?? draft.password) : draft.password}
                    placeholder={current?.passwordConfigured ? '••••••••' : undefined}
                    disabled={!draft.account.trim()}
                    onChange={(event) => {
                      const password = event.currentTarget.value;
                      setRevealedPassword(null);
                      setDraft((value) => ({ ...value, password }));
                    }}
                  />
                  <Button
                    data-icon-tooltip={passwordVisible ? (zh ? '隐藏密码' : 'Hide password') : zh ? '查看密码' : 'Show password'}
                    size="compact"
                    aria-label={passwordVisible ? (zh ? '隐藏密码' : 'Hide password') : zh ? '查看密码' : 'Show password'}
                    aria-pressed={passwordVisible}
                    disabled={!draft.account.trim() || busy}
                    busy={status === 'revealing'}
                    onClick={() => togglePassword()}
                  >
                    {passwordVisible ? <EyeSlashIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
                  </Button>
                </span>
                {current?.passwordConfigured ? <small>{zh ? '已保存在钥匙串；留空保留当前密码，输入新密码可替换。' : 'Saved in Keychain; leave blank to keep the current password or enter a new one to replace it.'}</small> : null}
              </label>
            </div>

            <footer className="model-connection-actions">
              {draftDirty ? (
                <span className="third-party-save-hint" data-state="dirty" role="status">
                  {zh ? '有未保存修改' : 'Unsaved changes'}
                </span>
              ) : saveState === 'saved' ? (
                <span className="third-party-save-hint" data-state="saved" role="status">
                  {zh ? '已保存' : 'Saved'}
                </span>
              ) : null}
              {creating ? (
                <Button variant="primary" size="compact" onClick={() => void save()} disabled={busy || !canSave}>
                  {saveState === 'failed' ? (zh ? '重试创建' : 'Retry create') : zh ? '创建实例' : 'Create instance'}
                </Button>
              ) : (
                <Button variant="primary" size="compact" onClick={() => void save()} disabled={busy || !draftDirty || !canSave}>
                  {saveState === 'failed' ? (zh ? '重试保存' : 'Retry save') : zh ? '保存修改' : 'Save changes'}
                </Button>
              )}
              {draft.id ? (
                <Button variant="secondary" size="compact" onClick={() => void verify()} disabled={busy || draftDirty} busy={status === 'verifying'}>
                  {zh ? '验证登录' : 'Verify sign-in'}
                </Button>
              ) : null}
              {draft.id && current?.passwordConfigured ? (
                <Button variant="secondary" size="compact" onClick={() => clearPassword()} disabled={busy}>
                  {zh ? '清除密码' : 'Clear password'}
                </Button>
              ) : null}
              {draft.id ? (
                <ConfirmPopconfirm
                  title={zh ? '删除禅道实例？' : 'Delete ZenTao instance?'}
                  description={zh ? '删除后会失去该实例配置，任务解析将回退为浏览器登录或手动填写。' : 'Deleting removes this instance configuration; task parsing falls back to browser sign-in or manual entry.'}
                  okText={zh ? '删除' : 'Delete'}
                  cancelText={zh ? '取消' : 'Cancel'}
                  disabled={busy}
                  onConfirm={() => void removeInstance()}
                >
                  <Button variant="secondary" size="compact" disabled={busy}>
                    {zh ? '删除实例' : 'Delete instance'}
                  </Button>
                </ConfirmPopconfirm>
              ) : null}
            </footer>

            {message ? (
              <p className="model-connection-message" role="status">
                {message}
              </p>
            ) : null}
          </fieldset>
        </div>
      </section>
      <JenkinsInstancesSection language={props.language} client={props.client} />
    </section>
  );
}

function emptyDraft(): ZentaoInstanceDraft {
  return { id: null, baseUrl: '', account: '', password: '' };
}
