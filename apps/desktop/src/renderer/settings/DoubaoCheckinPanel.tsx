import { useEffect, useRef, useState } from 'react';
import type { DoubaoCheckinOutcome, DoubaoCheckinSnapshot, DoubaoWebLoginResponse } from '@astra/ai-runtime';
import { codexCapabilitiesChangedEvent } from '../features/codex/codexApiClient.js';
import type { NativeConversationAppClient } from '../features/workspace/workspaceSupport.js';
import { Button } from '../ui/Button.js';

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function formatQuotaAmount(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(Number.isFinite(value) ? value : 0);
}

/** 网页昵称回写账号名后通知设置页重新读取账号目录。 */
function notifyAccountRenamed(snapshot: DoubaoCheckinSnapshot): void {
  if (snapshot.accounts.some((account) => account.nameUpdated)) {
    window.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
  }
}

function outcomeMessage(result: DoubaoCheckinOutcome, zh: boolean): string | null {
  switch (result.outcome) {
    case 'checked_in':
      return zh ? `签到成功${result.reward !== null ? `，获得 ${result.reward} 额度` : ''}。` : `Checked in${result.reward !== null ? `, received ${result.reward} credits` : ''}.`;
    case 'already_checked_in':
      return zh ? '今日已经签到，无需重复领取。' : 'Already checked in today.';
    case 'confirming':
    case 'inactive':
    case 'needs_sdk':
    case 'needs_cookie':
    case 'unavailable':
    case 'failed':
      return result.message;
  }
}

/** 豆包多账号每日签到：签到接口使用网页登录态，每个账号需绑定一次含 sessionid 的 Cookie。 */
export function DoubaoCheckinPanel({ client, language, refreshSignal = 0 }: { client: NativeConversationAppClient | null; language: 'zh-CN' | 'en-US'; refreshSignal?: number }) {
  const zh = language === 'zh-CN';
  const [snapshot, setSnapshot] = useState<DoubaoCheckinSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [cookieDraft, setCookieDraft] = useState('');
  const [webLogin, setWebLogin] = useState<{
    accountId: string;
    status: DoubaoWebLoginResponse['status'];
    qrImageDataUrl?: string;
    message?: string;
  } | null>(null);
  const revision = useRef(0);

  useEffect(() => {
    if (!client) {
      setSnapshot(null);
      setLoading(false);
      return;
    }
    let active = true;
    const current = ++revision.current;
    setLoading(true);
    setError(null);
    void client.loadDoubaoCheckin().then(
      (value) => {
        if (!active || revision.current !== current) return;
        setSnapshot(value);
        notifyAccountRenamed(value);
        setLoading(false);
      },
      (cause: unknown) => {
        if (!active || revision.current !== current) return;
        setError(errorMessage(cause));
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [client, refreshSignal]);

  /** 轮询当前账号的网页扫码状态，并在确认后刷新昵称、额度与签到快照。 */
  useEffect(() => {
    if (!client || !webLogin || (webLogin.status !== 'pending' && webLogin.status !== 'scanned')) return;
    let active = true;
    let timer: number;
    const accountId = webLogin.accountId;
    const poll = async () => {
      if (!active) return;
      try {
        const value = await client.pollDoubaoWebLogin(accountId);
        if (!active) return;
        if (value.status === 'confirmed') {
          setWebLogin((current) => (current?.accountId === accountId ? null : current));
          if (value.snapshot) {
            setSnapshot(value.snapshot);
            notifyAccountRenamed(value.snapshot);
          }
          setError(null);
          setNotice(zh ? '豆包网页账号登录成功，已读取账号昵称与可用额度。' : 'Doubao web sign-in completed; nickname and available credits loaded.');
          return;
        }
        if (value.status === 'expired' || value.status === 'refused' || value.status === 'failed') {
          setWebLogin((current) => (current?.accountId === accountId ? { ...current, status: value.status, message: value.message, qrImageDataUrl: value.status === 'expired' ? undefined : current.qrImageDataUrl } : current));
          return;
        }
        setWebLogin((current) => (current?.accountId === accountId ? { ...current, status: value.status, qrImageDataUrl: value.qrImageDataUrl ?? current.qrImageDataUrl, message: value.message } : current));
        timer = window.setTimeout(() => void poll(), 1800);
      } catch (cause) {
        if (!active) return;
        setWebLogin((current) => (current?.accountId === accountId ? { ...current, status: 'failed', message: errorMessage(cause) } : current));
      }
    };
    timer = window.setTimeout(() => void poll(), 1800);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [client, webLogin?.accountId, webLogin?.status, zh]);

  async function startWebLogin(accountId: string): Promise<void> {
    if (!client || busyKey !== null) return;
    const current = ++revision.current;
    setBusyKey(`weblogin:${accountId}`);
    setError(null);
    setNotice(null);
    setEditingId(null);
    try {
      const value = await client.startDoubaoWebLogin(accountId);
      if (revision.current !== current) return;
      if (value.status === 'failed') {
        setWebLogin(null);
        setError(value.message ?? (zh ? '无法获取豆包网页登录二维码，请重试。' : 'Unable to start Doubao web sign-in.'));
        return;
      }
      setWebLogin({ accountId, status: value.status, qrImageDataUrl: value.qrImageDataUrl, message: value.message });
    } catch (cause) {
      if (revision.current === current) {
        setWebLogin(null);
        setError(errorMessage(cause));
      }
    } finally {
      setBusyKey(null);
    }
  }

  function cancelWebLogin(accountId: string): void {
    setWebLogin((current) => (current?.accountId === accountId ? null : current));
    void client?.cancelDoubaoWebLogin(accountId).catch(() => undefined);
  }

  async function refresh(): Promise<void> {
    if (!client || busyKey !== null) return;
    const current = ++revision.current;
    setBusyKey('refresh');
    setError(null);
    setNotice(null);
    try {
      const value = await client.loadDoubaoCheckin();
      if (revision.current === current) {
        setSnapshot(value);
        notifyAccountRenamed(value);
      }
    } catch (cause) {
      if (revision.current === current) setError(errorMessage(cause));
    } finally {
      setBusyKey(null);
    }
  }

  async function checkIn(accountId: string, name: string): Promise<void> {
    if (!client || busyKey !== null) return;
    const current = ++revision.current;
    setBusyKey(`checkin:${accountId}`);
    setError(null);
    setNotice(null);
    try {
      const response = await client.runDoubaoCheckin(accountId);
      if (revision.current !== current) return;
      setSnapshot(response.snapshot);
      notifyAccountRenamed(response.snapshot);
      const result = response.results.find((item) => item.accountId === accountId)?.result;
      if (!result) return;
      const message = outcomeMessage(result, zh);
      if (result.outcome === 'checked_in' || result.outcome === 'already_checked_in') setNotice(message ? `${name}：${message}` : null);
      else if (result.outcome === 'failed' || result.outcome === 'unavailable' || result.outcome === 'needs_sdk' || result.outcome === 'needs_cookie') setError(message);
      else setNotice(message);
    } catch (cause) {
      if (revision.current === current) setError(errorMessage(cause));
    } finally {
      setBusyKey(null);
    }
  }

  async function saveCookie(accountId: string, cookie: string): Promise<void> {
    if (!client || busyKey !== null) return;
    const current = ++revision.current;
    setBusyKey(`cookie:${accountId}`);
    setError(null);
    setNotice(null);
    try {
      const value = await client.saveDoubaoCheckinCookie(accountId, cookie);
      if (revision.current !== current) return;
      setSnapshot(value);
      notifyAccountRenamed(value);
      setWebLogin((current) => (current?.accountId === accountId ? null : current));
      setEditingId(null);
      setCookieDraft('');
      setNotice(cookie.trim() ? (zh ? '网页 Cookie 已安全保存。' : 'Web cookie saved securely.') : zh ? '已清除该账号的网页 Cookie。' : 'Web cookie removed.');
    } catch (cause) {
      if (revision.current === current) setError(errorMessage(cause));
    } finally {
      setBusyKey(null);
    }
  }

  async function changeAuto(enabled: boolean): Promise<void> {
    if (!client || busyKey !== null) return;
    const current = ++revision.current;
    setBusyKey('auto');
    setError(null);
    setNotice(null);
    try {
      const response = await client.setDoubaoAutoCheckin(enabled);
      if (revision.current !== current) return;
      setSnapshot(response.snapshot);
      notifyAccountRenamed(response.snapshot);
      const checked = response.results.filter((item) => item.result.outcome === 'checked_in').length;
      if (enabled && checked > 0) setNotice(zh ? `已开启自动签到，并为 ${checked} 个账号完成今日签到。` : `Automatic check-in enabled and checked in ${checked} account${checked > 1 ? 's' : ''}.`);
    } catch (cause) {
      if (revision.current === current) setError(errorMessage(cause));
    } finally {
      setBusyKey(null);
    }
  }

  const accounts = snapshot?.accounts ?? [];
  const busy = busyKey !== null;
  return (
    <section className="workbuddy-credits-panel doubao-checkin-panel" aria-label={zh ? '豆包每日签到' : 'Doubao daily check-in'}>
      <div className="workbuddy-credits-heading">
        <span>
          <strong>{zh ? '豆包每日签到' : 'Doubao daily check-in'}</strong>
          <small>{zh ? '扫码登录豆包网页账号后，自动读取账号昵称、可用额度并执行每日签到。' : 'Scan to sign in to the Doubao web account; Astra then loads the nickname, available credits, and daily check-in status.'}</small>
        </span>
        <Button variant="secondary" size="compact" busy={busyKey === 'refresh'} disabled={!client || busy} onClick={() => void refresh()}>
          {zh ? '刷新签到状态' : 'Refresh status'}
        </Button>
      </div>
      {!snapshot && loading ? <p role="status">{zh ? '正在读取豆包签到状态…' : 'Loading Doubao check-in status…'}</p> : null}
      {accounts.length > 0 ? (
        <div className="workbuddy-account-list">
          {accounts.map((account) => {
            const reward = account.checkIn?.rewardAmount ?? null;
            const streak = account.checkIn?.streakDays ?? null;
            const hasCookie = account.cookieConfigured;
            const active = account.checkIn?.active === true;
            const checked = account.checkIn?.todayCheckedIn === true;
            const editing = editingId === account.id;
            const quota = account.quota;
            return (
              <div className="workbuddy-account-entry" key={account.id}>
                <div className="workbuddy-account-row">
                  <span className="workbuddy-account-identity">
                    <strong>{account.name}</strong>
                    <span className="workbuddy-account-tags">
                      {account.active ? <span className="workbuddy-credits-plan">{zh ? '当前模型账号' : 'Current model account'}</span> : null}
                      {hasCookie ? <span className="workbuddy-credits-plan">{zh ? '网页账号已登录' : 'Web account signed in'}</span> : null}
                    </span>
                  </span>
                  {quota ? (
                    <>
                      {quota.groups.length > 0 ? (
                        <span className="workbuddy-account-groups" title={quota.groups.map((group) => `${group.name} ${formatQuotaAmount(group.remaining)} / ${formatQuotaAmount(group.total)}`).join(' · ')}>
                          {quota.groups.map((group) => `${group.name} ${formatQuotaAmount(group.remaining)}/${formatQuotaAmount(group.total)}`).join(' · ')}
                        </span>
                      ) : null}
                      <span className="workbuddy-credits-summary">
                        <span className="workbuddy-credits-total">
                          <strong>{formatQuotaAmount(quota.remaining)}</strong>
                          <small>{zh ? '可用额度' : 'available credits'}</small>
                        </span>
                        {quota.planName ? <span className="workbuddy-credits-plan">{quota.gift ? (zh ? `${quota.planName} · 赠送` : `${quota.planName} · gift`) : quota.planName}</span> : null}
                      </span>
                    </>
                  ) : null}
                  <span className="workbuddy-account-checkin">
                    <strong>
                      {!hasCookie
                        ? zh
                          ? '未登录网页账号'
                          : 'Web account not signed in'
                        : active
                          ? checked
                            ? zh
                              ? `今日已签到${reward ? ` +${reward}` : ''}`
                              : `Checked in${reward ? ` +${reward}` : ''}`
                            : zh
                              ? `今日未签到${reward ? ` · +${reward}` : ''}`
                              : `Not checked in${reward ? ` · +${reward}` : ''}`
                          : account.message || (zh ? '签到活动未投放' : 'Check-in unavailable')}
                    </strong>
                    {streak && streak > 0 ? <small>{zh ? `连签 ${streak} 天` : `${streak}d streak`}</small> : null}
                  </span>
                  <Button variant="primary" size="compact" busy={busyKey === `checkin:${account.id}`} disabled={!client || busy || !hasCookie || !active || checked} onClick={() => void checkIn(account.id, account.name)}>
                    {checked ? (zh ? '已签到' : 'Checked in') : zh ? (reward ? `签到 +${reward}` : '签到') : reward ? `Check in +${reward}` : 'Check in'}
                  </Button>
                  <Button variant="secondary" size="compact" busy={busyKey === `weblogin:${account.id}`} disabled={!client || busy || webLogin?.accountId === account.id} onClick={() => void startWebLogin(account.id)}>
                    {zh ? (hasCookie ? '重新登录豆包网页' : '登录豆包网页') : hasCookie ? 'Re-sign in to Doubao web' : 'Sign in to Doubao web'}
                  </Button>
                </div>
                {webLogin?.accountId === account.id && !editing ? (
                  <div className="doubao-login-qr" role="status">
                    {webLogin.qrImageDataUrl ? <img src={webLogin.qrImageDataUrl} alt={zh ? '豆包网页登录二维码' : 'Doubao web sign-in QR code'} /> : null}
                    <div className="doubao-web-login-copy">
                      {webLogin.status === 'pending' && webLogin.qrImageDataUrl ? (
                        <span>
                          {zh
                            ? '请用豆包或抖音 App 扫码并在手机上确认，成功后会自动登录网页账号并读取昵称与可用额度。'
                            : 'Scan with the Doubao or Douyin app and confirm on your phone. Sign-in completes automatically and loads the nickname and available credits.'}
                        </span>
                      ) : null}
                      {webLogin.status === 'scanned' ? <strong>{zh ? '已扫码，请在手机上确认登录。' : 'Scanned. Confirm sign-in on your phone.'}</strong> : null}
                      {webLogin.message ? <span>{webLogin.message}</span> : null}
                      <div className="doubao-cookie-actions">
                        {webLogin.status === 'pending' || webLogin.status === 'scanned' ? (
                          <Button variant="secondary" size="compact" disabled={!client || busy} onClick={() => cancelWebLogin(account.id)}>
                            {zh ? '取消' : 'Cancel'}
                          </Button>
                        ) : (
                          <Button variant="primary" size="compact" busy={busyKey === `weblogin:${account.id}`} disabled={!client || busy} onClick={() => void startWebLogin(account.id)}>
                            {zh ? '重新获取二维码' : 'Get new QR code'}
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          size="compact"
                          disabled={!client || busy}
                          onClick={() => {
                            cancelWebLogin(account.id);
                            setEditingId(account.id);
                            setCookieDraft('');
                          }}
                        >
                          {zh ? '手动粘贴 Cookie' : 'Paste cookie manually'}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}
                {editing ? (
                  <div className="doubao-cookie-form">
                    <textarea
                      className="doubao-cookie-input"
                      value={cookieDraft}
                      spellCheck={false}
                      placeholder={zh ? '粘贴 doubao.com 请求头中的完整 Cookie（需包含 sessionid 或 sessionid_ss）' : 'Paste the full doubao.com Cookie header (must include sessionid or sessionid_ss)'}
                      rows={2}
                      onChange={(event) => setCookieDraft(event.currentTarget.value)}
                    />
                    <div className="doubao-cookie-actions">
                      <Button variant="primary" size="compact" busy={busyKey === `cookie:${account.id}`} disabled={!client || busy || !cookieDraft.trim()} onClick={() => void saveCookie(account.id, cookieDraft)}>
                        {zh ? '保存 Cookie' : 'Save cookie'}
                      </Button>
                      {hasCookie ? (
                        <Button variant="secondary" size="compact" disabled={!client || busy} onClick={() => void saveCookie(account.id, '')}>
                          {zh ? '清除登录状态' : 'Remove sign-in'}
                        </Button>
                      ) : null}
                      <Button
                        variant="secondary"
                        size="compact"
                        disabled={!client || busy}
                        onClick={() => {
                          setEditingId(null);
                          setCookieDraft('');
                        }}
                      >
                        {zh ? '取消' : 'Cancel'}
                      </Button>
                    </div>
                  </div>
                ) : null}
                {!editing && hasCookie && account.message ? <span className="workbuddy-account-message">{account.message}</span> : null}
              </div>
            );
          })}
        </div>
      ) : snapshot ? (
        <p role="status">{zh ? '添加到豆包账号后即可绑定网页 Cookie 并执行签到。' : 'Add a Doubao account to bind a web cookie and run daily check-in.'}</p>
      ) : null}
      {accounts.length > 0 ? (
        <label className="workbuddy-auto-checkin">
          <span className="workbuddy-auto-copy">
            <strong>{zh ? '自动签到（全部账号）' : 'Automatic check-in (all accounts)'}</strong>
            <small>{zh ? '每天自动签到；成功后当天不再执行，失败后每 3 小时重试，次日恢复执行。' : 'Runs once each day, stops for the day after success, retries failed accounts every 3 hours, and resumes the next day.'}</small>
          </span>
          <span className="settings-switch-state">
            <input
              className="native-switch-input"
              type="checkbox"
              aria-label={zh ? '启用全部豆包账号自动签到' : 'Enable automatic Doubao check-in for all accounts'}
              checked={snapshot?.autoCheckin ?? false}
              disabled={!client || busy}
              onChange={(event) => void changeAuto(event.currentTarget.checked)}
            />
            <span className="native-switch-track" aria-hidden="true" />
          </span>
        </label>
      ) : null}
      {error ? (
        <p className="workbuddy-panel-message" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="workbuddy-panel-message" role="status">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
