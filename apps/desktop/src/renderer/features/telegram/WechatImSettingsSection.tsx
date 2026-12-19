import { formatAstraDateTime } from '@astra/shared';
import { Collapsible } from '../../ui/Collapsible.js';
import { formatVisibleApplicationError } from '../../ui/ApplicationErrorDialog.js';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { CachedQuery } from '../../cachedQuery.js';
import { ArrowsClockwiseIcon as ArrowsClockwise } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { CaretDownIcon as CaretDown } from '@phosphor-icons/react/dist/csr/CaretDown';
import { CheckCircleIcon as CheckCircle } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { FileTextIcon as FileText } from '@phosphor-icons/react/dist/csr/FileText';
import { FolderIcon as Folder } from '@phosphor-icons/react/dist/csr/Folder';
import { LockSimpleIcon as LockSimple } from '@phosphor-icons/react/dist/csr/LockSimple';
import { PlugsIcon as Plugs } from '@phosphor-icons/react/dist/csr/Plugs';
import { QrCodeIcon as QrCode } from '@phosphor-icons/react/dist/csr/QrCode';
import { ShieldCheckIcon as ShieldCheck } from '@phosphor-icons/react/dist/csr/ShieldCheck';
import { SlidersHorizontalIcon as SlidersHorizontal } from '@phosphor-icons/react/dist/csr/SlidersHorizontal';
import { UserCircleIcon as UserCircle } from '@phosphor-icons/react/dist/csr/UserCircle';
import { WarningCircleIcon as WarningCircle } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { WechatLogoIcon as WechatLogo } from '@phosphor-icons/react/dist/csr/WechatLogo';
import { Button } from '../../ui/Button.js';
import { SettingsModelSelect } from '../../settings/SettingsModelSelect.js';
import QRCode from 'qrcode';
import type { ImConnectionSnapshot, ImProjectSelectionOption, ImTelegramConnectionLogEntry, ImWechatLoginSessionSnapshot } from '../../apiClient.js';
import type { AppLanguage } from '../workspace/workspaceCopy.js';
import type { ImApiClient } from './imApiClient.js';

type WechatAsyncAction = 'create' | 'check' | 'update' | 'remove' | null;

export interface WechatImSettingsSectionProps {
  client: ImApiClient | null;
  language: AppLanguage;
  options: ImProjectSelectionOption[];
  connection: ImConnectionSnapshot | null;
  onConnectionUpdated(connection: ImConnectionSnapshot): void;
  onConnectionRemoved(connectionId: string): void;
  onRefreshSettings(): Promise<void>;
}

/** 微信远程连接沿用 IM 设置页的排版与状态语义，扫码后自动绑定扫码用户私聊。 */
export function WechatImSettingsSection(props: WechatImSettingsSectionProps) {
  const zh = props.language === 'zh-CN';
  const [projectId, setProjectId] = useState('');
  const [modelRef, setModelRef] = useState('');
  const [login, setLogin] = useState<ImWechatLoginSessionSnapshot | null>(null);
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState<string | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [openedLogsQuery, setOpenedLogsQuery] = useState<CachedQuery<ImTelegramConnectionLogEntry[]> | null>(null);
  const [action, setAction] = useState<WechatAsyncAction>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const connection = props.connection;
  const busy = action !== null;

  useEffect(() => {
    setProjectId((current) => current || props.options[0]?.id || '');
  }, [props.options]);

  useEffect(() => {
    if (!connection) return;
    setProjectId(connection.projectId);
    setModelRef('');
    setLogin(null);
  }, [connection?.id, connection?.projectId]);

  useEffect(() => {
    if (!props.client) return undefined;
    let active = true;
    void props.client
      .loadWechatImLogin()
      .then(async ({ login: current }) => {
        if (!active || !current || props.connection) return;
        if (current.status === 'confirmed') {
          setNotice(zh ? '微信已连接。' : 'WeChat connected.');
          await props.onRefreshSettings();
          return;
        }
        setLogin(current);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [props.client, props.connection?.id]);

  useEffect(() => {
    if (!props.client || !login || (login.status !== 'wait' && login.status !== 'scaned')) return undefined;
    let active = true;
    let inFlight = false;
    const poll = async (): Promise<void> => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await props.client!.loadWechatImLogin();
        if (!active || !next.login) return;
        if (next.login.status === 'confirmed') {
          setLogin(null);
          setNotice(zh ? '微信已连接。' : 'WeChat connected.');
          await props.onRefreshSettings();
          return;
        }
        setLogin(next.login);
      } catch {
        // 后台扫码状态轮询失败交给用户手动刷新或重新生成二维码。
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => void poll(), 2_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [props.client, login?.id, login?.status, zh]);

  useEffect(() => {
    if (!login || (login.status !== 'wait' && login.status !== 'scaned')) {
      if (!login) setQrCodeDataUrl(null);
      return undefined;
    }
    let active = true;
    void QRCode.toDataURL(login.qrUrl, { width: 200, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#111827', light: '#ffffff' } })
      .then((value) => {
        if (active) setQrCodeDataUrl(value);
      })
      .catch((reason) => {
        if (active) setError(errorMessage(reason, zh ? 'zh-CN' : 'en'));
      });
    return () => {
      active = false;
    };
  }, [login?.id, login?.qrUrl, login?.status, zh]);

  useEffect(() => {
    if (!login) return undefined;
    const update = (): void => setRemainingSeconds(Math.max(0, Math.floor((new Date(login.expiresAt).getTime() - Date.now()) / 1_000)));
    update();
    const timer = window.setInterval(update, 1_000);
    return () => window.clearInterval(timer);
  }, [login]);

  const logsConnectionId = connection?.id;
  const logsQuery = useMemo(() => new CachedQuery(() => (props.client && logsConnectionId ? props.client.loadWechatImConnectionLogs(logsConnectionId) : Promise.resolve([])), 0), [props.client, logsConnectionId]);
  const logsSnapshot = useSyncExternalStore(logsQuery.subscribe, logsQuery.getSnapshot, logsQuery.getSnapshot);
  const logsOpen = openedLogsQuery === logsQuery;

  const execute = useCallback(
    async <T,>(nextAction: Exclude<WechatAsyncAction, null>, operation: () => Promise<T>, onSuccess: (result: T) => void | Promise<void>) => {
      setAction(nextAction);
      setError(null);
      setNotice(null);
      try {
        const result = await operation();
        await onSuccess(result);
      } catch (reason) {
        setError(errorMessage(reason, zh ? 'zh-CN' : 'en'));
      } finally {
        setAction(null);
      }
    },
    [zh],
  );

  const startLogin = (): void | Promise<void> => {
    if (!props.client || !projectId) return;
    return execute(
      'create',
      () => props.client!.createWechatImConnection({ projectId, agentPreset: { kind: 'astra_default', digitalEmployeeId: null }, modelRef: modelRef || null }),
      (created) => {
        setLogin(created);
        setQrCodeDataUrl(null);
      },
    );
  };

  const checkConnection = (): void | Promise<void> => {
    if (!props.client || !connection) return;
    return execute(
      'check',
      () => props.client!.checkWechatImConnection(connection.id),
      (updated) => {
        props.onConnectionUpdated(updated);
        setNotice(zh ? '已检查微信登录凭据并更新连接状态。' : 'Checked the WeChat login credential and updated the connection status.');
      },
    );
  };

  const updateModel = (value: string): void | Promise<void> => {
    if (!props.client || !connection) return;
    return execute(
      'update',
      () => props.client!.updateWechatImConnection(connection.id, { expectedRevision: connection.revision, modelRef: value || null }),
      (updated) => {
        props.onConnectionUpdated(updated);
        setNotice(zh ? '模型已切换。' : 'Model updated.');
      },
    );
  };

  const updateProject = (value: string): void | Promise<void> => {
    if (!props.client || !connection) return;
    return execute(
      'update',
      () => props.client!.updateWechatImConnection(connection.id, { expectedRevision: connection.revision, projectId: value }),
      (updated) => {
        props.onConnectionUpdated(updated);
        setProjectId(updated.projectId);
        setNotice(zh ? '绑定项目已更新，当前会话绑定已解除，模型已重置。' : 'The project has been updated, the current conversation binding was cleared, and the model was reset.');
      },
    );
  };

  const updateRemoteApproval = (enabled: boolean): void | Promise<void> => {
    if (!props.client || !connection) return;
    if (
      enabled &&
      !window.confirm(
        zh
          ? '开启后，已绑定的微信用户可以在私聊中回复「允许」或「拒绝」AI 的操作请求。请确认微信账号仅由你使用。确定开启？'
          : 'Once enabled, the paired WeChat user can reply “allow” or “deny” to the AI’s action requests in private chat. Make sure only you can access that WeChat account. Enable remote approvals?',
      )
    )
      return;
    return execute(
      'update',
      () => props.client!.updateWechatImConnection(connection.id, { expectedRevision: connection.revision, remoteApprovalEnabled: enabled }),
      (updated) => {
        props.onConnectionUpdated(updated);
        setNotice(enabled ? (zh ? '微信远程审批已开启。' : 'WeChat remote approvals enabled.') : zh ? '微信远程审批已关闭。' : 'WeChat remote approvals disabled.');
      },
    );
  };

  const removeConnection = (): void | Promise<void> => {
    if (!props.client || !connection) return;
    if (
      !window.confirm(
        zh
          ? '移除后将停止接收微信消息、撤销绑定并清除 Keychain 凭据；任务与会话历史会保留。确定移除？'
          : 'This stops receiving WeChat messages, revokes pairing, and clears the Keychain credential. Task and conversation history is preserved. Remove it?',
      )
    )
      return;
    return execute(
      'remove',
      () => props.client!.removeWechatImConnection(connection.id),
      () => {
        setLogin(null);
        setOpenedLogsQuery(null);
        props.onConnectionRemoved(connection.id);
        setNotice(zh ? '微信连接已移除；任务与会话历史未删除。' : 'WeChat connection removed. Task and conversation history was preserved.');
      },
    );
  };

  const loadLogs = (): void | Promise<unknown> => {
    if (!props.client || !connection) return;
    if (logsOpen) {
      setOpenedLogsQuery(null);
      return;
    }
    setOpenedLogsQuery(logsQuery);
    return logsQuery.load(true).catch(() => undefined);
  };

  const loginExpired = Boolean(login && (login.status === 'expired' || login.status === 'failed' || remainingSeconds <= 0));
  const showLoginPanel = Boolean(!connection && login);

  return (
    <section className="im-channel-section" aria-label={zh ? '微信渠道' : 'WeChat channel'}>
      <div className="im-platform-bar">
        <div className="im-platform-identity">
          <WechatMark />
          <strong>{zh ? '微信' : 'WeChat'}</strong>
          <span>{zh ? '扫码登录 · 私聊机器人' : 'QR login · private chat bot'}</span>
        </div>
      </div>

      {!connection && error ? (
        <div className="im-state-message danger" role="alert">
          <WarningCircle aria-hidden="true" />
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="im-state-message success" role="status">
          <CheckCircle aria-hidden="true" />
          {notice}
        </div>
      ) : null}

      {!connection && !showLoginPanel && props.client ? (
        <section className="im-connect-wizard" aria-labelledby="im-wechat-connect-title">
          <div className="im-section-title">
            <h3 id="im-wechat-connect-title">{zh ? '连接你的微信机器人' : 'Connect your WeChat bot'}</h3>
          </div>
          <ol className="im-step-list">
            <li>
              <span className="im-step-number" aria-hidden="true">
                1
              </span>
              <div className="im-step-body">
                <h4>{zh ? '选择工作范围' : 'Choose the workspace'}</h4>
                <div className="im-form-grid">
                  <label className="im-form-field">
                    <span>{zh ? '绑定项目' : 'Project'}</span>
                    <span className="im-select-control">
                      <select
                        value={projectId}
                        onChange={(event) => {
                          setProjectId(event.currentTarget.value);
                          setModelRef('');
                        }}
                        disabled={busy || (!!login && !loginExpired) || !props.options.length}
                      >
                        {!props.options.length ? <option value="">{zh ? '暂无可绑定项目' : 'No projects available'}</option> : null}
                        {props.options.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.name}
                          </option>
                        ))}
                      </select>
                      <CaretDown aria-hidden="true" />
                    </span>
                  </label>
                  <label className="im-form-field">
                    <span>{zh ? '模型' : 'Model'}</span>
                    <span className="im-model-select">
                      <WechatModelSelect key={projectId} projectId={projectId} client={props.client} zh={zh} value={modelRef} disabled={busy || (!!login && !loginExpired)} onChange={setModelRef} />
                    </span>
                  </label>
                </div>
                {!props.options.length ? <p className="im-field-hint">{zh ? '请先在 Astra 中添加项目，再回来连接微信。' : 'Add a project in Astra before connecting WeChat.'}</p> : null}
              </div>
            </li>
            <li>
              <span className="im-step-number" aria-hidden="true">
                2
              </span>
              <div className="im-step-body">
                <h4>{zh ? '扫码登录微信' : 'Log in with WeChat'}</h4>
                <p className="im-field-hint">{zh ? '生成二维码后，打开手机微信扫一扫并确认连接。无需注册或填写机器人密钥。' : 'Generate a QR code, then scan it with WeChat on your phone and confirm. No bot token is required.'}</p>
                <p className="im-field-hint">
                  <LockSimple aria-hidden="true" />
                  {zh
                    ? '登录凭据仅保存在本机 macOS 钥匙串中，消息通过腾讯 iLink 官方接口直连，无需公网端口。'
                    : 'The login credential is stored in this Mac’s Keychain. Messages use Tencent’s official iLink API with no public port required.'}
                </p>
                <Button className="im-primary-action" variant="primary" busy={action === 'create'} onClick={startLogin} disabled={busy || !projectId}>
                  <QrCode aria-hidden="true" />
                  {action === 'create' ? (zh ? '正在生成二维码…' : 'Generating QR code…') : zh ? '生成登录二维码' : 'Generate QR code'}
                </Button>
              </div>
            </li>
          </ol>
          <AccessNote zh={zh} />
        </section>
      ) : null}

      {showLoginPanel ? (
        <section className="im-pairing-panel" aria-labelledby="im-wechat-login-title">
          <div className="im-section-title">
            <h3 id="im-wechat-login-title">{zh ? '用手机微信扫码登录' : 'Scan with WeChat to log in'}</h3>
            <p>{zh ? '二维码 5 分钟内有效；扫码并在手机微信中确认后自动完成连接。' : 'The QR code is valid for 5 minutes. Scan it and confirm in WeChat to connect automatically.'}</p>
          </div>
          <div className="im-pairing-content">
            <div className={`im-qr-frame${loginExpired ? ' is-expired' : ''}`}>{qrCodeDataUrl && !loginExpired ? <img src={qrCodeDataUrl} alt={zh ? '微信登录二维码' : 'WeChat login QR code'} /> : <QrCode aria-hidden="true" />}</div>
            <div className="im-pairing-copy">
              <strong>{loginExpired ? (login?.status === 'failed' ? (zh ? '登录未完成' : 'Login failed') : zh ? '二维码已过期' : 'QR code expired') : `${zh ? '剩余' : 'Expires in'} ${formatCountdown(remainingSeconds)}`}</strong>
              <span>
                {loginExpired
                  ? (login?.message ?? (zh ? '请重新生成二维码后再试。' : 'Generate a new QR code and try again.'))
                  : login?.status === 'scaned'
                    ? zh
                      ? '已扫码，请在手机微信中确认连接。'
                      : 'Scanned. Confirm the connection on your phone.'
                    : zh
                      ? '打开手机微信扫一扫，扫描二维码并在手机上确认。'
                      : 'Open WeChat on your phone, scan the QR code, and confirm.'}
              </span>
              {error ? <span role="alert">{error}</span> : null}
              <Button unstyled type="button" className="im-secondary-action" onClick={startLogin} disabled={busy}>
                <QrCode aria-hidden="true" />
                {action === 'create' ? (zh ? '正在生成…' : 'Generating…') : loginExpired ? (zh ? '重新生成二维码' : 'Generate a new QR code') : zh ? '刷新二维码' : 'Refresh QR code'}
              </Button>
            </div>
          </div>
        </section>
      ) : null}

      {connection ? (
        <WechatConnectionCard
          zh={zh}
          connection={connection}
          options={props.options}
          client={props.client}
          busy={busy}
          action={action}
          error={error}
          logs={logsOpen ? logsSnapshot.value : null}
          logsOpen={logsOpen}
          logsLoading={logsOpen && logsSnapshot.refreshing}
          logsError={logsOpen && logsSnapshot.error ? errorMessage(logsSnapshot.error, zh ? 'zh-CN' : 'en') : null}
          onProjectChange={updateProject}
          onModelChange={updateModel}
          onPushChange={(enabled, ruleId) => {
            if (!props.client) return;
            if (
              enabled &&
              ruleId &&
              connection.automationPush?.rules.find((rule) => rule.id === ruleId)?.outsideProject &&
              !window.confirm(zh ? '允许已绑定微信接收这条规则在其他项目的结果，并回复指令继续执行？' : 'Allow the paired WeChat user to receive results and continue this rule across projects?')
            )
              return;
            void execute(
              'update',
              () => props.client!.updateWechatImConnection(connection.id, { expectedRevision: connection.revision, automationPush: { enabled, ruleId } }),
              (updated) => props.onConnectionUpdated(updated),
            );
          }}
          onRemoteApprovalChange={updateRemoteApproval}
          onCheck={checkConnection}
          onRemove={removeConnection}
          onToggleLogs={loadLogs}
        />
      ) : null}
    </section>
  );
}

function WechatMark() {
  return (
    <span className="im-wechat-mark" aria-hidden="true">
      <WechatLogo weight="fill" />
    </span>
  );
}

function AccessNote(props: { zh: boolean }) {
  return (
    <p className="im-access-note">
      <LockSimple aria-hidden="true" />
      {props.zh ? '仅扫码绑定的微信私聊用户可访问，任务范围限定在绑定项目内。' : 'Only the WeChat user bound by QR login can access it, limited to the connected project.'}
    </p>
  );
}

function WechatConnectionCard(props: {
  zh: boolean;
  connection: ImConnectionSnapshot;
  options: ImProjectSelectionOption[];
  client: ImApiClient | null;
  busy: boolean;
  action: WechatAsyncAction;
  error: string | null;
  logs: ImTelegramConnectionLogEntry[] | null;
  logsOpen: boolean;
  logsLoading: boolean;
  logsError: string | null;
  onProjectChange(value: string): void;
  onModelChange(value: string): void;
  onPushChange(enabled: boolean, ruleId?: string): void;
  onRemoteApprovalChange(enabled: boolean): void;
  onCheck(): void;
  onRemove(): void;
  onToggleLogs(): void | Promise<unknown>;
}) {
  const project = props.options.find((item) => item.id === props.connection.projectId);
  const health = props.connection.health;
  const online = props.connection.state === 'active' && health.online;
  const status =
    props.connection.state === 'pending_pairing'
      ? props.zh
        ? '等待登录'
        : 'Awaiting login'
      : props.connection.state === 'reconfiguration_required'
        ? props.zh
          ? '需重新登录'
          : 'Reconnect required'
        : props.connection.state === 'disabled'
          ? props.zh
            ? '已停用'
            : 'Disabled'
          : online
            ? props.zh
              ? '运行正常'
              : 'Online'
            : props.zh
              ? '连接离线'
              : 'Offline';
  return (
    <section className="im-connection-section" aria-label={props.zh ? '微信连接' : 'WeChat connection'}>
      <article className="im-account-overview" aria-label={props.zh ? '微信账号' : 'WeChat account'}>
        <header className="im-account-heading">
          <WechatMark />
          <div className="im-bot-identity">
            <h3>{props.connection.bot.displayName}</h3>
            <span>{props.connection.bot.idMasked}</span>
          </div>
          <span className={`im-connection-status ${online ? 'online' : 'offline'}`}>
            <i aria-hidden="true" />
            {status}
          </span>
        </header>
        <div className="im-health-detail">
          <p>{health.reason}</p>
          <span>
            {health.lastCheckedAt ? (
              <>
                {props.zh ? '最近检查 ' : 'Last checked '}
                <time dateTime={health.lastCheckedAt}>{formatDateTime(health.lastCheckedAt)}</time>
              </>
            ) : props.zh ? (
              '尚未检查'
            ) : (
              'Not checked yet'
            )}
          </span>
        </div>
        <dl className="im-binding-facts">
          <div>
            <Folder aria-hidden="true" />
            <dt>{props.zh ? '绑定项目' : 'Project'}</dt>
            <dd>{props.connection.projectName}</dd>
          </div>
          <div>
            <UserCircle aria-hidden="true" />
            <dt>{props.zh ? '已绑定用户' : 'Bound user'}</dt>
            <dd>
              {props.connection.trustedEndpoint ? (
                <>
                  {props.connection.trustedEndpoint.displayName ?? (props.zh ? '微信用户' : 'WeChat user')}
                  <span className="im-masked-id"> · {props.connection.trustedEndpoint.providerUserIdMasked}</span>
                </>
              ) : props.zh ? (
                '等待扫码绑定'
              ) : (
                'Waiting for QR binding'
              )}
            </dd>
          </div>
        </dl>
      </article>

      {props.error ? (
        <div className="im-state-message danger" role="alert">
          <WarningCircle aria-hidden="true" />
          {props.error}
        </div>
      ) : null}

      <div className="im-connection-settings">
        <h3>{props.zh ? '连接设置' : 'Connection settings'}</h3>
        {props.connection.state === 'reconfiguration_required' ? (
          <div className="im-state-message danger" role="alert">
            <WarningCircle aria-hidden="true" />
            {props.zh ? '当前微信登录已失效或配置不可用。请移除连接后重新扫码接入。' : 'The WeChat login expired or the settings are unavailable. Remove the connection and scan again.'}
          </div>
        ) : null}
        <label className="im-setting-row im-preset-row">
          <Folder aria-hidden="true" />
          <span className="im-setting-copy">
            <strong>{props.zh ? '绑定项目' : 'Project'}</strong>
            <small>{props.zh ? '用于新对话和新任务；切换项目会解除当前会话绑定并重置模型。' : 'Applies to new conversations and tasks. Changing the project clears the current conversation binding and resets the model.'}</small>
          </span>
          <span className="im-select-control">
            <select value={props.connection.projectId} onChange={(event) => props.onProjectChange(event.currentTarget.value)} disabled={props.busy || props.options.length <= 1}>
              {!project ? (
                <option value={props.connection.projectId} disabled>
                  {props.connection.projectName}
                </option>
              ) : null}
              {props.options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
            <CaretDown aria-hidden="true" />
          </span>
        </label>
        <label className="im-setting-row im-preset-row">
          <SlidersHorizontal aria-hidden="true" />
          <span className="im-setting-copy">
            <strong>{props.zh ? '模型' : 'Model'}</strong>
            <small>{props.zh ? '用于当前对话的下一条普通消息、新对话和新任务。' : 'Applies to the next regular message, new conversations and new tasks.'}</small>
          </span>
          <span className="im-model-select">
            <WechatModelSelect key={props.connection.projectId} projectId={props.connection.projectId} client={props.client} zh={props.zh} value={props.connection.modelRef ?? ''} disabled={props.busy} onChange={props.onModelChange} />
          </span>
        </label>
        {props.connection.automationPush && (
          <>
            <label className="im-setting-row im-approval-row">
              <WechatLogo aria-hidden="true" />
              <span className="im-setting-copy">
                <strong>{props.zh ? '自动化结果推送' : 'Automation results'}</strong>
                <small>
                  {props.zh
                    ? '默认推送绑定项目和无项目规则的结果。引用消息或发送「#编号 指令」继续执行。'
                    : 'Results for this project and rules without a project are on by default. Quote a result or send #code and instructions to continue.'}
                </small>
              </span>
              <input className="im-switch" type="checkbox" role="switch" disabled={props.busy} checked={props.connection.automationPush.enabled} onChange={(e) => props.onPushChange(e.currentTarget.checked)} />
            </label>
            {props.connection.automationPush.enabled && props.connection.automationPush.rules.length > 0 && (
              <details>
                <summary className="im-setting-row">
                  <SlidersHorizontal aria-hidden="true" />
                  <span className="im-setting-copy">{props.zh ? '按规则设置推送' : 'Manage individual rules'}</span>
                </summary>
                {props.connection.automationPush.rules.map((rule) => (
                  <label className="im-setting-row im-approval-row" key={rule.id}>
                    <span aria-hidden="true" />
                    <span className="im-setting-copy">
                      <strong>{rule.name}</strong>
                      {rule.outsideProject && <small>{props.zh ? '包含其他项目' : 'Includes other projects'}</small>}
                    </span>
                    <input className="im-switch" type="checkbox" role="switch" disabled={props.busy} checked={rule.enabled} onChange={(e) => props.onPushChange(e.currentTarget.checked, rule.id)} />
                  </label>
                ))}
              </details>
            )}
          </>
        )}
        <label className="im-setting-row im-approval-row">
          <ShieldCheck aria-hidden="true" />
          <span className="im-setting-copy">
            <strong id="im-wechat-approval-label">{props.zh ? '远程审批' : 'Remote approvals'}</strong>
            <small id="im-wechat-approval-description">
              {props.zh ? '允许已绑定用户在微信中回复「允许」或「拒绝」操作请求。' : 'Allow the bound user to reply “allow” or “deny” to action requests in WeChat.'}
              <br />
              {props.zh ? '开启时需确认微信账号仅由你使用。' : 'Confirm that only you can access this WeChat account before enabling.'}
            </small>
          </span>
          <input
            className="im-switch"
            type="checkbox"
            role="switch"
            aria-labelledby="im-wechat-approval-label"
            aria-describedby="im-wechat-approval-description"
            checked={props.connection.remoteApprovalEnabled}
            onChange={(event) => props.onRemoteApprovalChange(event.currentTarget.checked)}
            disabled={props.busy}
          />
        </label>
        <AccessNote zh={props.zh} />
      </div>

      <footer className="im-connection-actions">
        <Button className="im-danger-action" variant="danger" onClick={props.onRemove} disabled={props.busy} busy={props.action === 'remove'}>
          <Plugs aria-hidden="true" />
          {props.zh ? '移除接入' : 'Remove connection'}
        </Button>
        <div>
          <Button className="im-secondary-action" onClick={props.onToggleLogs} data-busy-behavior="background" aria-busy={props.logsLoading} aria-expanded={props.logsOpen} aria-controls="im-wechat-connection-logs">
            <FileText aria-hidden="true" />
            {props.logsLoading ? (props.zh ? '正在读取…' : 'Loading…') : props.logsOpen ? (props.zh ? '收起日志' : 'Hide logs') : props.zh ? '查看日志' : 'View logs'}
          </Button>
          <Button className="im-secondary-action" onClick={props.onCheck} disabled={props.busy} busy={props.action === 'check'}>
            <ArrowsClockwise aria-hidden="true" />
            {props.action === 'check' ? (props.zh ? '正在检查…' : 'Checking…') : props.zh ? '检查连接' : 'Check connection'}
          </Button>
        </div>
      </footer>
      <Collapsible open={props.logsOpen}>
        <div id="im-wechat-connection-logs" className="im-log-list" role="region" aria-label={props.zh ? '微信脱敏连接日志' : 'Redacted WeChat connection logs'}>
          <p>{props.zh ? '连接日志中的敏感信息已隐藏。' : 'Sensitive details are hidden in these connection logs.'}</p>
          {props.logsError ? <p role="alert">{props.logsError}</p> : null}
          {props.logs?.length ? (
            props.logs.slice(0, 20).map((entry) => (
              <div key={entry.id} className={entry.level}>
                <time dateTime={entry.occurredAt}>{formatDateTime(entry.occurredAt)}</time>
                <code>{entry.event}</code>
                <span>{entry.message}</span>
              </div>
            ))
          ) : props.logsLoading ? (
            <span role="status">{props.zh ? '正在读取…' : 'Loading…'}</span>
          ) : props.logsError ? null : (
            <span>{props.zh ? '暂无连接日志。' : 'No connection logs.'}</span>
          )}
        </div>
      </Collapsible>
    </section>
  );
}

/** 复用会话与设置页共用的模型目录及选择器；空选择表示沿用 Astra 默认模型。 */
function WechatModelSelect(props: { client: ImApiClient | null; projectId: string; zh: boolean; value: string; disabled: boolean; onChange(value: string): void }) {
  const { client, projectId, zh, value } = props;
  const [options, setOptions] = useState<Awaited<ReturnType<ImApiClient['loadWechatModels']>> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!client || !projectId) return;
    let active = true;
    setOptions(null);
    setFailed(false);
    void client.loadWechatModels(projectId).then(
      (result) => {
        if (active) setOptions(result);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [client, projectId]);
  const models = options?.models ?? [];
  const preferred = models.find((model) => model.id === options?.preferredModel);
  const placeholder = failed
    ? zh
      ? '模型加载失败'
      : 'Could not load models'
    : !projectId || (options && !models.length)
      ? zh
        ? '暂无可用模型'
        : 'No available models'
      : !options
        ? zh
          ? '正在加载模型…'
          : 'Loading models…'
        : (zh ? 'Astra 默认模型' : 'Astra default') + (preferred ? ` · ${preferred.name}` : '');
  return (
    <SettingsModelSelect zh={zh} ariaLabel={zh ? '模型' : 'Model'} placeholder={placeholder} models={models} value={value} loading={!options && !failed} disabled={props.disabled || failed || !models.length} onChange={props.onChange} />
  );
}

function formatCountdown(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function formatDateTime(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : formatAstraDateTime(parsed, undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function errorMessage(error: unknown, language: 'zh-CN' | 'en'): string {
  return formatVisibleApplicationError(error, language);
}
