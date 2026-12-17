import { useEffect, useRef, useState } from 'react';
import type { DoubaoCheckinOutcome, DoubaoCheckinSnapshot } from '@astra/ai-runtime';
import type { NativeConversationAppClient } from '../features/workspace/workspaceSupport.js';
import { Button } from '../ui/Button.js';

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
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

  async function refresh(): Promise<void> {
    if (!client || busyKey !== null) return;
    const current = ++revision.current;
    setBusyKey('refresh');
    setError(null);
    setNotice(null);
    try {
      const value = await client.loadDoubaoCheckin();
      if (revision.current === current) setSnapshot(value);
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
          <small>{zh ? '官方签到接口使用豆包网页登录态，每个账号需绑定一次含 sessionid 的 Cookie。' : 'Daily check-in uses Doubao web session cookies; bind a cookie containing sessionid for each account.'}</small>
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
            return (
              <div className="workbuddy-account-entry" key={account.id}>
                <div className="workbuddy-account-row">
                  <span className="workbuddy-account-identity">
                    <strong>{account.name}</strong>
                    <span className="workbuddy-account-tags">
                      {account.active ? <span className="workbuddy-credits-plan">{zh ? '当前模型账号' : 'Current model account'}</span> : null}
                      {hasCookie ? <span className="workbuddy-credits-plan">{zh ? '已绑定网页 Cookie' : 'Web cookie bound'}</span> : null}
                    </span>
                  </span>
                  <span className="workbuddy-account-checkin">
                    <strong>
                      {!hasCookie
                        ? zh
                          ? '未绑定网页 Cookie'
                          : 'No web cookie'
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
                  <Button
                    variant="secondary"
                    size="compact"
                    disabled={!client || busy}
                    onClick={() => {
                      setEditingId(editing ? null : account.id);
                      setCookieDraft('');
                    }}
                  >
                    {editing ? (zh ? '取消' : 'Cancel') : hasCookie ? (zh ? '更新 Cookie' : 'Update cookie') : zh ? '绑定 Cookie' : 'Bind cookie'}
                  </Button>
                </div>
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
                          {zh ? '清除 Cookie' : 'Remove cookie'}
                        </Button>
                      ) : null}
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
