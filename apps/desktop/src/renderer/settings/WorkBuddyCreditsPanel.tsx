import { useEffect, useRef, useState } from 'react';
import type { WorkBuddyAccountItem, WorkBuddyAccountSnapshot, WorkBuddyCheckInStatus, WorkBuddyCredits } from '@astra/ai-runtime';
import type { NativeConversationAppClient } from '../features/workspace/workspaceSupport.js';
import { Button } from '../ui/Button.js';

type ReadyAccount = WorkBuddyAccountItem & { status: 'ready'; credits: WorkBuddyCredits; checkIn: WorkBuddyCheckInStatus };

/** 积分按精简小数展示；保留未知数值容器，避免伪造零值以外的结果。 */
function formatCredits(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(Number.isFinite(value) ? value : 0);
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function isReadyAccount(account: WorkBuddyAccountItem): account is ReadyAccount {
  return account.status === 'ready' && Boolean(account.credits) && Boolean(account.checkIn);
}

/** 将服务端返回的状态原因映射为当前界面语言的说明。 */
function describeSnapshot(snapshot: Exclude<WorkBuddyAccountSnapshot, { status: 'ready' }>, zh: boolean): string {
  if (snapshot.status === 'signed_out') return zh ? snapshot.message : 'WorkBuddy is not signed in. Sign in to the WorkBuddy desktop app or add a CodeBuddy account, then refresh.';
  if (snapshot.status === 'error') return snapshot.message;
  switch (snapshot.reason) {
    case 'workbuddy_not_installed':
      return zh
        ? '未检测到 WorkBuddy 桌面端。安装并登录 WorkBuddy 或在 CodeBuddy 中添加账号后即可在这里查看积分。'
        : 'The WorkBuddy desktop app was not found. Install and sign in to WorkBuddy or add a CodeBuddy account to view credits here.';
    case 'unsupported_platform':
      return zh ? '当前平台暂不支持读取 WorkBuddy 积分。' : 'Reading WorkBuddy credits is not supported on this platform yet.';
    case 'read_only':
      return zh ? '只读验证模式不读取 WorkBuddy 积分。' : 'Read-only validation does not read WorkBuddy credits.';
    default:
      return zh ? '未能读取 WorkBuddy 登录状态，请先登录 WorkBuddy 桌面端后重试。' : 'WorkBuddy sign-in could not be read. Sign in to the WorkBuddy desktop app and try again.';
  }
}

/** WorkBuddy 积分、签到与自动签到融入 CodeBuddy 账号卡片，同时展示管理中的所有账号。 */
export function WorkBuddyCreditsPanel({ client, language, refreshSignal = 0 }: { client: NativeConversationAppClient | null; language: 'zh-CN' | 'en-US'; refreshSignal?: number }) {
  const zh = language === 'zh-CN';
  const [snapshot, setSnapshot] = useState<WorkBuddyAccountSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 只接受最后一次读取或操作的回执，防止旧响应覆盖新状态。 */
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
    void client.loadWorkBuddyAccount().then(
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
      const value = await client.loadWorkBuddyAccount();
      if (revision.current === current) setSnapshot(value);
    } catch (cause) {
      if (revision.current === current) setError(errorMessage(cause));
    } finally {
      setBusyKey(null);
    }
  }

  async function checkIn(accountId: string, accountName: string): Promise<void> {
    if (!client || busyKey !== null) return;
    const current = ++revision.current;
    setBusyKey(`checkin:${accountId}`);
    setError(null);
    setNotice(null);
    try {
      const response = await client.checkInWorkBuddy(accountId);
      if (revision.current !== current) return;
      setSnapshot(response.snapshot);
      const result = response.results.find((item) => item.accountId === accountId)?.result;
      if (result?.outcome === 'checked_in') {
        setNotice(zh ? `${accountName} 签到成功，获得 ${formatCredits(result.credit)} 积分。` : `${accountName} checked in and received ${formatCredits(result.credit)} credits.`);
      } else if (result?.outcome === 'already_checked_in') {
        setNotice(zh ? `${accountName} 今日已经签到，无需重复领取。` : `${accountName} has already checked in today.`);
      } else if (result?.outcome === 'failed' || result?.outcome === 'unavailable') {
        setError(result.message);
      }
    } catch (cause) {
      if (revision.current === current) setError(errorMessage(cause));
    } finally {
      setBusyKey(null);
    }
  }

  async function changeAutoCheckin(enabled: boolean): Promise<void> {
    if (!client || busyKey !== null) return;
    const current = ++revision.current;
    setBusyKey('auto');
    setError(null);
    setNotice(null);
    try {
      const response = await client.setWorkBuddyAutoCheckin(enabled);
      if (revision.current !== current) return;
      setSnapshot(response.snapshot);
      const checked = response.results.filter((item) => item.result.outcome === 'checked_in');
      if (checked.length > 0) {
        setNotice(zh ? `已开启自动签到，并为 ${checked.length} 个账号领取今日积分。` : `Automatic check-in enabled and claimed today's credits for ${checked.length} account${checked.length > 1 ? 's' : ''}.`);
      }
      const problem = response.results.find((item) => item.result.outcome === 'failed' || item.result.outcome === 'unavailable');
      if (problem && (problem.result.outcome === 'failed' || problem.result.outcome === 'unavailable')) setError(problem.result.message);
    } catch (cause) {
      if (revision.current === current) setError(errorMessage(cause));
    } finally {
      setBusyKey(null);
    }
  }

  const accounts = snapshot?.accounts ?? [];
  const readyCount = accounts.filter(isReadyAccount).length;
  const busy = busyKey !== null;
  const headingStatus =
    snapshot?.status === 'ready'
      ? zh
        ? `已登录 ${readyCount} 个账号${accounts.length > readyCount ? ` · ${accounts.length - readyCount} 个暂不可用` : ''}`
        : `Signed in to ${readyCount} account${readyCount > 1 ? 's' : ''}${accounts.length > readyCount ? ` · ${accounts.length - readyCount} unavailable` : ''}`
      : zh
        ? '沿用本机 WorkBuddy 登录与 CodeBuddy 多账号，共用同一个产品入口。'
        : 'Uses local WorkBuddy sign-in and CodeBuddy accounts in the same product entry.';

  return (
    <section className="workbuddy-credits-panel" aria-label={zh ? 'WorkBuddy 积分与签到' : 'WorkBuddy credits and check-in'}>
      <div className="workbuddy-credits-heading">
        <span>
          <strong>{zh ? 'WorkBuddy 积分与签到' : 'WorkBuddy credits and check-in'}</strong>
          <small>{headingStatus}</small>
        </span>
        <Button variant="secondary" size="compact" busy={busyKey === 'refresh'} disabled={!client || busy} onClick={() => void refresh()}>
          {zh ? '刷新积分' : 'Refresh credits'}
        </Button>
      </div>
      {!snapshot && loading ? <p role="status">{zh ? '正在读取 WorkBuddy 积分…' : 'Loading WorkBuddy credits…'}</p> : null}
      {snapshot && snapshot.status !== 'ready' && accounts.length === 0 ? <p role="status">{describeSnapshot(snapshot, zh)}</p> : null}
      {accounts.length > 0 ? (
        <div className="workbuddy-account-list">
          {accounts.map((account) => {
            const ready = isReadyAccount(account);
            return (
              <div className="workbuddy-account-entry" key={account.id}>
                <div className="workbuddy-account-row">
                  <span className="workbuddy-account-identity">
                    <strong>{account.name}</strong>
                    <span className="workbuddy-account-tags">
                      {account.active ? <span className="workbuddy-credits-plan">{zh ? '当前模型账号' : 'Current model account'}</span> : null}
                      {account.source === 'workbuddy' ? <span className="workbuddy-credits-plan">{zh ? 'WorkBuddy 桌面端' : 'WorkBuddy desktop'}</span> : null}
                    </span>
                  </span>
                  {ready ? (
                    <>
                      {account.credits.groups.length > 0 ? (
                        <span className="workbuddy-account-groups" title={account.credits.groups.map((group) => `${group.name} ${formatCredits(group.remain)} / ${formatCredits(group.total)}`).join(' · ')}>
                          {account.credits.groups.map((group) => `${group.name} ${formatCredits(group.remain)}/${formatCredits(group.total)}`).join(' · ')}
                        </span>
                      ) : null}
                      <span className="workbuddy-credits-summary">
                        <span className="workbuddy-credits-total">
                          <strong>{formatCredits(account.credits.total)}</strong>
                          <small>{zh ? '可用积分' : 'available credits'}</small>
                        </span>
                        {account.credits.planName ? <span className="workbuddy-credits-plan">{account.credits.planName}</span> : null}
                      </span>
                      <span className="workbuddy-account-checkin">
                        <strong>
                          {account.checkIn.todayCheckedIn
                            ? zh
                              ? `今日已签到${account.checkIn.todayCredit > 0 ? ` +${formatCredits(account.checkIn.todayCredit)}` : ''}`
                              : `Checked in${account.checkIn.todayCredit > 0 ? ` +${formatCredits(account.checkIn.todayCredit)}` : ''}`
                            : zh
                              ? `今日未签到${account.checkIn.dailyCredit ? ` · +${formatCredits(account.checkIn.dailyCredit)}` : ''}`
                              : `Not checked in${account.checkIn.dailyCredit ? ` · +${formatCredits(account.checkIn.dailyCredit)}` : ''}`}
                        </strong>
                        {account.checkIn.streakDays > 0 || account.checkIn.cumulativeDays > 0 ? (
                          <small>
                            {[
                              ...(account.checkIn.streakDays ? [zh ? `连签 ${account.checkIn.streakDays} 天` : `${account.checkIn.streakDays}d streak`] : []),
                              ...(account.checkIn.cumulativeDays ? [zh ? `本月 ${account.checkIn.cumulativeDays} 天` : `${account.checkIn.cumulativeDays}d this month`] : []),
                            ].join(' · ')}
                          </small>
                        ) : null}
                      </span>
                      <Button
                        variant="primary"
                        size="compact"
                        busy={busyKey === `checkin:${account.id}`}
                        disabled={!client || busy || !account.checkIn.active || account.checkIn.todayCheckedIn}
                        onClick={() => void checkIn(account.id, account.name)}
                      >
                        {account.checkIn.todayCheckedIn ? (zh ? '已签到' : 'Checked in') : zh ? `签到 +${formatCredits(account.checkIn.dailyCredit)}` : `Check in +${formatCredits(account.checkIn.dailyCredit)}`}
                      </Button>
                    </>
                  ) : (
                    <span className="workbuddy-account-message">{account.message ?? (zh ? '该账号暂不可用。' : 'This account is temporarily unavailable.')}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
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
              aria-label={zh ? '启用全部 WorkBuddy 账号自动签到' : 'Enable automatic WorkBuddy check-in for all accounts'}
              checked={snapshot?.autoCheckin ?? false}
              disabled={!client || busy}
              onChange={(event) => void changeAutoCheckin(event.currentTarget.checked)}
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
