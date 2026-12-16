import { distributionAppName } from '../tooling/distribution.js';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowRightIcon } from '@phosphor-icons/react/dist/csr/ArrowRight';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import type { CodexOfficialRateWindow, UsageModelCostBreakdown, UsageModelOutputRateBreakdown, UsageOverviewSnapshot, UsageProviderSummary, UsageOverviewRange, CodexLocalUsageTotals } from '@astra/shared';
import type { WorkBuddyAccountItem, WorkBuddyAccountSnapshot, WorkBuddyCheckInStatus, WorkBuddyCredits } from '@astra/ai-runtime';
import { isCodexSubscriptionUsage, hasPositiveCodexCredits, formatCodexCredits } from '@astra/shared';
import type { AppShellSettings, DashboardClient } from '../apiClient.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { menuBarRateLimitWindows, renderClassicTray } from './menuBarClassicTray.js';
import { ModelProviderBadge } from '../modelProviderAppearance.js';
import './AstraMenuBarUsageWindow.css';

type Language = AppShellSettings['appLanguage'];
type Appearance = AppShellSettings['appearance'];
type UsageClient = Pick<DashboardClient, 'loadUsageOverview' | 'loadWorkBuddyAccount' | 'checkInWorkBuddy' | 'switchCodeBuddyAccount' | 'subscribeEvents'>;

// 两端共用界面。原生浮窗由系统提供玻璃背景，隐藏时仍需绘制菜单栏额度。
const parameters = new URLSearchParams(window.location.search);
const nativePopover = parameters.get('nativePopover') === '1';
const applicationName = parameters.get('applicationName')?.trim() || distributionAppName;

const overviewRangeOrder: UsageOverviewRange[] = ['today', '7d', '30d', 'all'];
const snapshotStorageKey = 'zeus.menu-bar-usage.snapshot';
const selectionStorageKey = 'zeus.menu-bar-usage.selection';
/** 菜单栏独立保存供应商顺序，不改变供应商配置或后台统计顺序。 */
const providerOrderStorageKey = 'zeus.menu-bar-usage.provider-order';

const copy = {
  'zh-CN': {
    overviewRanges: { today: '今日', '7d': '近 7 日', '30d': '近 30 日', all: '全部' },
    overview: '统计范围',
    tokens: 'Token 总量',
    outputRate: '输出速率',
    estimatedCost: '估算费用',
    equivalentCost: 'API 等价费用',
    equivalentCostHint: '按 API 单价换算的等价费用，不代表订阅实际扣款。',
    remainingCredits: '剩余点数',
    balance: '余额',
    allProviders: '全部供应商',
    providers: '供应商',
    reorderHelp: '拖动排序，或按 ↑ ↓ 调整顺序',
    reorder: '排序',
    loading: '正在读取用量',
    noProviders: '还没有可统计的用量',
    noProvidersDetail: '使用 AI 后，这里会显示各个服务的用量。',
    quota: '配额剩余',
    noQuota: '暂无官方配额数据',
    signedOut: '未登录',
    today: `今日 ${applicationName} Token`,
    todayShort: `今日 ${applicationName} Token`,
    todaySummary: '今日',
    cache: '缓存命中率',
    cacheUnsupported: '供应源未提供',
    pricingBackfill: '含历史补算：按补价时价格估算',
    noPrice: '暂无价格',
    localUsage: `${applicationName} 本机用量`,
    sevenDayTrend: '近 7 日 Token 趋势',
    costDetail: '查看模型费用依据',
    unitPrice: '单价',
    consumedTokens: '消耗 Token',
    model: '模型',
    insufficientHistory: '用量积累后显示趋势',
    missingDay: '暂无数据',
    fullStatistics: '查看用量详情',
    showAstra: `显示 ${applicationName}`,
    retry: '重新读取',
    stale: '上次成功结果',
    failed: '暂时无法更新用量',
    codexOnlyCompatibility: '当前后台版本只能显示 Codex 用量；后台更新后将显示其他服务。',
    resets: '重置',
    subscription: '订阅账户',
    api: 'API 供应源',
    deleted: '配置已移除，历史用量保留',
    workBuddyCredits: 'WorkBuddy 积分余额',
    availableCredits: '可用积分',
    workBuddySignedOut: '登录 WorkBuddy 后显示积分与签到。',
    workBuddyNotInstalled: '未检测到 WorkBuddy 桌面端。',
    workBuddyUnavailable: '暂时无法读取 WorkBuddy 积分。',
    workBuddyCheckedIn: '今日已签到',
    workBuddyNotCheckedIn: '今日未签到',
    checkingIn: '签到中',
    checkIn: '签到',
    quickSwitchAccount: '快速切换账号',
    switchingAccount: '切换中…',
    selectAccount: '选择账号',
  },
  'en-US': {
    overviewRanges: { today: 'Today', '7d': '7 days', '30d': '30 days', all: 'All' },
    overview: 'Statistics range',
    tokens: 'Total tokens',
    outputRate: 'Output rate',
    estimatedCost: 'Estimated cost',
    equivalentCost: 'API equivalent cost',
    equivalentCostHint: 'Converted at API rates; this is not an actual subscription charge.',
    remainingCredits: 'Credits remaining',
    balance: 'Balance',
    allProviders: 'All providers',
    providers: 'Provider',
    reorderHelp: 'Drag to reorder, or press ↑ ↓ to move',
    reorder: 'Reorder',
    loading: 'Loading usage',
    noProviders: 'No usage recorded yet',
    noProvidersDetail: 'Usage for each AI service appears here after you use it.',
    quota: 'Quota remaining',
    noQuota: 'No official quota data',
    signedOut: 'Signed out',
    today: `${applicationName} tokens today`,
    todayShort: `${applicationName} today`,
    todaySummary: 'Today',
    cache: 'Cache hit rate',
    cacheUnsupported: 'Not provided',
    pricingBackfill: 'Includes historical usage estimated at backfill-time prices',
    noPrice: 'No pricing',
    localUsage: `${applicationName} local usage`,
    sevenDayTrend: 'Tokens over the last 7 days',
    costDetail: 'View model cost details',
    unitPrice: 'Unit price',
    consumedTokens: 'Tokens used',
    model: 'Model',
    insufficientHistory: 'A trend appears after usage is recorded',
    missingDay: 'No data',
    fullStatistics: 'Usage details',
    showAstra: `Show ${applicationName}`,
    retry: 'Reload',
    stale: 'Last successful result',
    failed: 'Usage cannot be updated',
    codexOnlyCompatibility: 'The current background service can only show Codex usage. Other services will appear after it is updated.',
    resets: 'Resets',
    subscription: 'Subscription',
    api: 'API provider',
    deleted: 'Configuration removed; usage history retained',
    workBuddyCredits: 'WorkBuddy credit balance',
    availableCredits: 'Available credits',
    workBuddySignedOut: 'Sign in to WorkBuddy to see credits and check-in.',
    workBuddyNotInstalled: 'WorkBuddy desktop app not found.',
    workBuddyUnavailable: 'WorkBuddy credits are temporarily unavailable.',
    workBuddyCheckedIn: 'Checked in today',
    workBuddyNotCheckedIn: 'Not checked in today',
    checkingIn: 'Checking in',
    checkIn: 'Check in',
    quickSwitchAccount: 'Quick switch account',
    switchingAccount: 'Switching…',
    selectAccount: 'Select account',
  },
} as const;

export function MenuBarUsageWindow(props: { client: UsageClient; language: Language; appearance: Appearance }) {
  const [surfaceSettings, setSurfaceSettings] = useState<{ language: Language; appearance: Appearance }>({ language: props.language, appearance: props.appearance });
  const text = copy[surfaceSettings.language];
  const [snapshot, setSnapshot] = useState<UsageOverviewSnapshot | null>(() => readStoredSnapshot());
  const [selection, setSelection] = useState(() => readStoredSelection());
  /** 首次读取排序偏好，实时快照刷新不覆盖用户选择。 */
  const [providerOrder, setProviderOrder] = useState(readStoredProviderOrder);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const requestRef = useRef<Promise<void> | null>(null);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [workBuddy, setWorkBuddy] = useState<WorkBuddyAccountSnapshot | null>(null);
  const [workBuddyLoading, setWorkBuddyLoading] = useState(false);
  const [workBuddyError, setWorkBuddyError] = useState<string | null>(null);
  const [workBuddyCheckingInId, setWorkBuddyCheckingInId] = useState<string | null>(null);
  const [workBuddySwitching, setWorkBuddySwitching] = useState(false);
  const workBuddyRevision = useRef(0);

  useEffect(() => window.astra?.onMenuBarUsageSettingsChanged?.(setSurfaceSettings), []);
  useEffect(() => {
    document.title = surfaceSettings.language === 'zh-CN' ? `${applicationName} 用量` : `${applicationName} Usage`;
  }, [surfaceSettings.language]);
  /** 积分与用量分别请求；WorkBuddy 读取失败不阻断本机 Token 统计。 */
  const loadWorkBuddy = useCallback(async () => {
    const revision = ++workBuddyRevision.current;
    setWorkBuddyLoading(true);
    try {
      const next = await props.client.loadWorkBuddyAccount();
      if (revision !== workBuddyRevision.current) return;
      setWorkBuddy(next);
      setWorkBuddyError(null);
    } catch (cause) {
      if (revision !== workBuddyRevision.current) return;
      setWorkBuddyError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (revision === workBuddyRevision.current) setWorkBuddyLoading(false);
    }
  }, [props.client]);

  const load = useCallback(
    (refresh?: 'if-stale' | 'force') => {
      if (requestRef.current) return requestRef.current;
      const request = (async () => {
        setLoading(true);
        void loadWorkBuddy();
        try {
          const next = await props.client.loadUsageOverview(refresh);
          if (!Array.isArray(next.providers)) throw new Error('用量概览缺少供应商列表，请重试。');
          setSnapshot(next);
          setHasLoaded(true);
          storeSnapshot(next);
          setError(null);
        } catch (cause) {
          setError(cause);
        } finally {
          requestRef.current = null;
          setLoading(false);
        }
      })();
      requestRef.current = request;
      return request;
    },
    [loadWorkBuddy, props.client],
  );

  useEffect(() => {
    // 托盘窗口隐藏时只记录变化，原生菜单栏的额度图标则需要持续更新。
    const canRefresh = () => nativePopover || (document.visibilityState === 'visible' && (!window.astra || document.hasFocus()));
    let disposed = false;
    let dirty = false;
    let refresh: 'if-stale' | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (disposed || timer || !dirty || !canRefresh()) return;
      timer = setTimeout(
        () => {
          timer = undefined;
          if (disposed || !canRefresh()) return;
          if (requestRef.current) {
            void requestRef.current.finally(schedule);
            return;
          }
          dirty = false;
          const requestedRefresh = refresh;
          refresh = undefined;
          void load(requestedRefresh).finally(schedule);
        },
        refresh ? 0 : 150,
      );
    };
    const unsubscribe = props.client.subscribeEvents(
      (event) => {
        // 通知只读快照，避免刷新再次发出用量通知。
        if (event.type !== 'usage.changed' && event.type !== 'codex.usage.changed') return;
        dirty = true;
        schedule();
      },
      () => undefined,
    );
    const refreshWhenShown = () => {
      if (!canRefresh()) return;
      dirty = true;
      refresh = 'if-stale';
      schedule();
    };
    refreshWhenShown();
    const refreshTimer = nativePopover ? window.setInterval(refreshWhenShown, 60_000) : undefined;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('.menu-bar-usage-cost-detail:popover-open, .menu-bar-usage-provider-select:open')) return;
      event.preventDefault();
      void window.astra?.hideMenuBarUsage?.();
    };
    window.addEventListener('focus', refreshWhenShown);
    document.addEventListener('visibilitychange', refreshWhenShown);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.clearInterval(refreshTimer);
      unsubscribe();
      window.removeEventListener('focus', refreshWhenShown);
      document.removeEventListener('visibilitychange', refreshWhenShown);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [load, props.client]);

  useEffect(() => {
    if (!snapshot || selection === 'all' || snapshot.providers.some((provider) => !provider.deleted && provider.providerId === selection)) return;
    setSelection('all');
    storeSelection('all');
  }, [selection, snapshot]);

  const select = (providerId: string) => {
    setSelection(providerId);
    storeSelection(providerId);
  };

  /** 状态栏按账号提供今日签到快捷动作，自动签到开关仍留在设置页。 */
  async function checkInWorkBuddy(accountId: string): Promise<void> {
    if (workBuddyCheckingInId !== null) return;
    setWorkBuddyCheckingInId(accountId);
    setWorkBuddyError(null);
    try {
      const response = await props.client.checkInWorkBuddy(accountId);
      setWorkBuddy(response.snapshot);
      const result = response.results.find((item) => item.accountId === accountId)?.result;
      if (result?.outcome === 'failed' || result?.outcome === 'unavailable') setWorkBuddyError(result.message);
    } catch (cause) {
      setWorkBuddyError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setWorkBuddyCheckingInId(null);
    }
  }

  /** 状态栏直接切换 CodeBuddy 当前模型账号，成功后刷新各账号的当前标记。 */
  async function switchWorkBuddyAccount(accountId: string): Promise<void> {
    if (workBuddySwitching) return;
    setWorkBuddySwitching(true);
    setWorkBuddyError(null);
    try {
      await props.client.switchCodeBuddyAccount(accountId);
      await loadWorkBuddy();
    } catch (cause) {
      setWorkBuddyError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setWorkBuddySwitching(false);
    }
  }
  /** 已保存供应商按偏好排列，新出现的供应商沿用后台顺序追加。 */
  const providerRanks = new Map(providerOrder.map((id, index) => [id, index]));
  /** 列表与标签始终使用同一份排序结果，不修改原始快照。 */
  const providers = (snapshot?.providers ?? []).filter((provider) => !provider.deleted).sort((left, right) => (providerRanks.get(left.providerId) ?? providerOrder.length) - (providerRanks.get(right.providerId) ?? providerOrder.length));
  /** 拖拽与键盘共用移动入口，忽略已失效的供应商或越界目标。 */
  const moveProvider = (providerId: string, targetId: string) => {
    /** 当前可见顺序也是保存后的顺序，失效供应商不重新插入。 */
    const next = providers.map((provider) => provider.providerId);
    /** 起点和终点都必须仍在当前快照中。 */
    const sourceIndex = next.indexOf(providerId);
    const targetIndex = next.indexOf(targetId);
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return;
    next.splice(sourceIndex, 1);
    next.splice(targetIndex, 0, providerId);
    setProviderOrder(next);
    try {
      localStorage.setItem(providerOrderStorageKey, JSON.stringify(next));
    } catch {
      // 存储不可写时仍允许本次窗口内排序，与现有选择偏好保持一致。
    }
  };
  const selectedProvider = providers.find((provider) => provider.providerId === selection) ?? null;
  const trayProvider = selectedProvider ?? snapshot?.providers.find((provider) => provider.providerId === 'codex') ?? snapshot?.providers[0] ?? null;
  useEffect(() => {
    if (!nativePopover || !window.astra?.updateMenuBarUsageTray) return;
    let cancelled = false;
    void renderClassicTray(trayProvider, !hasLoaded || Boolean(error), surfaceSettings.language)
      .then((image) => {
        if (!cancelled) return window.astra?.updateMenuBarUsageTray(image);
      })
      .catch((cause: unknown) => console.warn('状态栏额度更新失败', cause));
    return () => {
      cancelled = true;
    };
  }, [trayProvider, hasLoaded, error, surfaceSettings.language]);
  // 顶部时间表示本次用量读取完成时间，供应源数据的新鲜度仍由卡片单独提示。
  const updatedAt = snapshot?.updatedAt;
  const stale = Boolean(selectedProvider?.stale || error);
  const freshness = updatedAt ? formatUpdatedAt(updatedAt, surfaceSettings.language, stale ? text.stale : '') : loading ? text.loading : error ? text.failed : text.loading;
  const workBuddyCard = (
    <WorkBuddyMenuBarCredits
      snapshot={workBuddy}
      loading={workBuddyLoading}
      error={workBuddyError}
      checkingInId={workBuddyCheckingInId}
      switching={workBuddySwitching}
      language={surfaceSettings.language}
      onCheckIn={(accountId) => void checkInWorkBuddy(accountId)}
      onSwitch={(accountId) => void switchWorkBuddyAccount(accountId)}
    />
  );

  return (
    <main
      className="menu-bar-usage-root"
      data-appearance={surfaceSettings.appearance}
      data-native-popover={nativePopover}
      lang={surfaceSettings.language}
      aria-label={surfaceSettings.language === 'zh-CN' ? `${applicationName} 菜单栏用量浮窗` : `${applicationName} menu bar usage`}
    >
      <section className="menu-bar-usage-surface">
        <header className="menu-bar-usage-header">
          <span className="menu-bar-usage-identity">
            <span className="menu-bar-usage-mark" aria-hidden="true" />
            <strong>{applicationName}</strong>
          </span>
          <span className="menu-bar-usage-refresh-status">
            <small className="menu-bar-usage-freshness" data-stale={stale && !loading ? 'true' : 'false'} aria-live="polite" title={freshness}>
              {freshness}
            </small>
            <button className="menu-bar-usage-refresh" type="button" aria-label={loading ? text.loading : text.retry} title={loading ? text.loading : text.retry} aria-busy={loading} disabled={loading} onClick={() => void load('force')}>
              <RefreshIcon />
            </button>
          </span>
        </header>

        <div className="menu-bar-usage-provider-picker">
          <select className="menu-bar-usage-provider-select" aria-label={text.providers} value={selectedProvider?.providerId ?? 'all'} disabled={providers.length === 0} onChange={(event) => select(event.currentTarget.value)}>
            <option value="all">{text.allProviders}</option>
            {providers.map((provider) => (
              <option key={provider.providerId} value={provider.providerId}>
                {providerDisplayName(provider)}
              </option>
            ))}
          </select>
          <CaretDownIcon aria-hidden="true" />
        </div>

        <div className="menu-bar-usage-status-stack">
          {snapshot?.providerCoverage === 'codex-only-compatibility' ? (
            <div className="menu-bar-usage-notice" data-tone="warning" role="status">
              <span>{text.codexOnlyCompatibility}</span>
            </div>
          ) : null}
        </div>

        <div className="menu-bar-usage-content">
          {!snapshot && error ? (
            <UsageLoadFailure error={error} language={surfaceSettings.language} loading={loading} onRetry={() => load('force')} />
          ) : !snapshot ? (
            <UsageSkeleton label={text.loading} />
          ) : selectedProvider ? (
            <ProviderDetail provider={selectedProvider} language={surfaceSettings.language} workBuddy={isCodeBuddyProvider(selectedProvider) ? workBuddyCard : null} />
          ) : (
            <AllProviders providers={providers} workBuddy={workBuddy} language={surfaceSettings.language} onSelect={select} onMove={moveProvider} />
          )}
        </div>

        <footer className="menu-bar-usage-actions">
          <button type="button" onClick={() => void window.astra?.showMainWindowFromMenuBarUsage?.()}>
            {text.showAstra}
          </button>
          <button className="menu-bar-usage-primary-action" type="button" onClick={() => void window.astra?.openMenuBarUsageSettings?.('usage')}>
            {text.fullStatistics}
            <ArrowRightIcon aria-hidden="true" />
          </button>
        </footer>
      </section>
    </main>
  );
}

function UsageLoadFailure(props: { error: unknown; language: Language; loading: boolean; onRetry: () => Promise<void> }) {
  const text = copy[props.language];
  return (
    <div className="menu-bar-usage-load-failure" role="alert">
      <VisibleApplicationError error={props.error} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
      <button type="button" onClick={() => void props.onRetry()} disabled={props.loading}>
        {props.loading ? text.loading : text.retry}
      </button>
    </div>
  );
}

/** 全部供应商列表：独立手柄排序，点击内容仍打开供应商详情。 */
function AllProviders(props: { providers: UsageProviderSummary[]; workBuddy: WorkBuddyAccountSnapshot | null; language: Language; onSelect: (providerId: string) => void; onMove: (providerId: string, targetId: string) => void }) {
  const text = copy[props.language];
  /** 只接收从本列表手柄发起的拖拽，外部文本和文件不会修改顺序。 */
  const [draggedId, setDraggedId] = useState<string | null>(null);
  /** 落点仅用于提示，松手后才提交排序，避免悬停时列表来回跳动。 */
  const [dropId, setDropId] = useState<string | null>(null);
  /** 键盘移动后向读屏播报当前位置。 */
  const [announcement, setAnnouncement] = useState('');
  if (props.providers.length === 0) {
    return (
      <div className="menu-bar-usage-empty">
        <strong>{text.noProviders}</strong>
        <span>{text.noProvidersDetail}</span>
      </div>
    );
  }
  return (
    <section className="menu-bar-usage-provider-list" aria-label={text.allProviders}>
      {props.providers.length > 1 ? (
        <span className="menu-bar-usage-sr-only" id="menu-bar-usage-reorder-hint">
          {text.reorderHelp}
        </span>
      ) : null}
      <span className="menu-bar-usage-sr-only" role="status">
        {announcement}
      </span>
      {props.providers.map((provider, index) => {
        const fullName = providerDisplayName(provider);
        const quotaCount = menuBarRateLimitWindows(provider).length;
        const providerDetail = provider.deleted
          ? text.deleted
          : isCodeBuddyProvider(provider)
            ? provider.planType || (provider.kind === 'subscription' ? text.subscription : text.api)
            : provider.kind === 'subscription'
              ? [provider.planType || text.subscription, quotaCount && provider.providerId !== 'codex' ? (props.language === 'zh-CN' ? `${quotaCount} 项官方额度` : `${quotaCount} quota windows`) : null].filter(Boolean).join(' · ')
              : text.api;
        const balanceText = providerBalanceText(provider, props.workBuddy, props.language);
        const weekly = codexWeeklyQuota(provider);
        const weeklyPercent = weekly && Number.isFinite(weekly.remainingPercent) ? Math.round(Math.max(0, Math.min(100, weekly.remainingPercent))) : null;
        return (
          <div
            className="menu-bar-usage-provider-row"
            key={provider.providerId}
            data-dragging={draggedId === provider.providerId}
            data-drop={dropId === provider.providerId && draggedId !== provider.providerId ? (props.providers.findIndex((entry) => entry.providerId === draggedId) < index ? 'after' : 'before') : undefined}
            onDragOver={(event) => {
              if (!draggedId) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setDropId(provider.providerId);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropId(null);
            }}
            onDrop={(event) => {
              if (!draggedId) return;
              event.preventDefault();
              props.onMove(draggedId, provider.providerId);
              setDraggedId(null);
              setDropId(null);
            }}
          >
            {props.providers.length > 1 ? (
              <button
                className="menu-bar-usage-drag-handle"
                type="button"
                draggable
                aria-label={`${text.reorder} ${fullName}`}
                aria-describedby="menu-bar-usage-reorder-hint"
                title={text.reorderHelp}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', provider.providerId);
                  setDraggedId(provider.providerId);
                }}
                onDragEnd={() => {
                  setDraggedId(null);
                  setDropId(null);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                  event.preventDefault();
                  /** 边界按键保持位置和焦点，不循环跳到另一端。 */
                  const targetIndex = index + (event.key === 'ArrowUp' ? -1 : 1);
                  const target = props.providers[targetIndex];
                  if (!target) return;
                  props.onMove(provider.providerId, target.providerId);
                  setAnnouncement(`${fullName} · ${targetIndex + 1} / ${props.providers.length}`);
                }}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M5 3h.01M11 3h.01M5 8h.01M11 8h.01M5 13h.01M11 13h.01" />
                </svg>
              </button>
            ) : null}
            <button className="menu-bar-usage-provider-open" type="button" title={provider.deleted ? fullName : undefined} onClick={() => props.onSelect(provider.providerId)}>
              <span className="menu-bar-usage-provider-copy">
                <strong className="model-provider-labelled" title={provider.deleted ? fullName : undefined}>
                  <ModelProviderBadge sourceId={provider.sourceId} sourceName={fullName} />
                  <span>{fullName}</span>
                  {providerDetail ? <small className="menu-bar-usage-provider-plan">{providerDetail}</small> : null}
                </strong>
                {balanceText || weeklyPercent !== null ? (
                  <small className="menu-bar-usage-provider-balance">
                    {weeklyPercent !== null ? (
                      <span
                        className="menu-bar-usage-provider-weekly"
                        role="progressbar"
                        aria-label={props.language === 'zh-CN' ? `周额度剩余 ${weeklyPercent}%` : `Weekly quota remaining ${weeklyPercent}%`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={weeklyPercent}
                      >
                        <WeeklyQuotaRing percent={weeklyPercent} secondary={weekly?.kind === 'secondary'} />
                      </span>
                    ) : null}
                    {balanceText ? <span className="menu-bar-usage-provider-balance-text">{balanceText}</span> : null}
                  </small>
                ) : null}
              </span>
              <span className="menu-bar-usage-provider-value">
                <strong>{formatIncompleteTokens(provider.overviewRanges.today.local.totalTokens, provider.overviewRanges.today.complete, props.language)}</strong>
                <small>{text.todayShort}</small>
              </span>
              <Chevron />
            </button>
          </div>
        );
      })}
    </section>
  );
}

function ProviderDetail(props: { provider: UsageProviderSummary; language: Language; workBuddy?: ReactNode }) {
  const { provider, language } = props;
  const text = copy[language];
  const [range, setRange] = useState<UsageOverviewRange>('7d');
  const summary = provider.overviewRanges[range];
  const today = provider.overviewRanges.today;
  const local = summary.local;
  const complete = summary.complete === true;
  const equivalentCost = isCodexSubscriptionUsage(provider);
  const costLabel = equivalentCost ? text.equivalentCost : text.estimatedCost;
  return (
    <article className="menu-bar-usage-detail">
      {props.workBuddy}
      <ProviderSummaryCard provider={provider} language={language} />
      <section className="menu-bar-usage-local" aria-label={text.localUsage}>
        <header className="menu-bar-usage-local-header">
          <h2>{text.localUsage}</h2>
          {range !== 'today' ? (
            <small>
              {text.todaySummary} <strong>{formatIncompleteTokens(today.local.totalTokens, today.complete, language)} Token</strong>
            </small>
          ) : null}
        </header>
        <div className="menu-bar-usage-range" role="group" aria-label={text.overview}>
          {overviewRangeOrder.map((entry) => (
            <button key={entry} type="button" aria-pressed={range === entry} onClick={() => setRange(entry)}>
              {text.overviewRanges[entry]}
            </button>
          ))}
        </div>
        <dl className="menu-bar-usage-metrics">
          <Metric label={text.tokens} value={formatIncompleteTokens(local.totalTokens, summary.complete, language)} />
          <Metric label={costLabel} accessibleLabel={equivalentCost ? text.equivalentCostHint : costLabel} value={complete ? formatCost(local, language, text.noPrice) : '—'} costBreakdown={summary.costBreakdown} language={language} />
          <Metric label={text.cache} value={!complete ? '—' : provider.cacheUsageAvailable ? formatPercent(local.cacheHitRate, language, '—') : text.cacheUnsupported} />
          <Metric label={text.outputRate} value={local.outputTokensPerSecond == null ? '—' : `${formatTokens(local.outputTokensPerSecond, language)} Token/s`} outputRateBreakdown={summary.outputRateBreakdown} language={language} />
        </dl>
        {local.hasBackfilledPricing && <small className="menu-bar-usage-data-note">{text.pricingBackfill}</small>}
      </section>
      <DailyBars provider={provider} language={language} />
    </article>
  );
}

/** 状态栏只展示积分总数和今日签到，详细分类与自动签到留在设置页。 */
function WorkBuddyMenuBarCredits(props: {
  snapshot: WorkBuddyAccountSnapshot | null;
  loading: boolean;
  error: string | null;
  checkingInId: string | null;
  switching: boolean;
  language: Language;
  onCheckIn: (accountId: string) => void;
  onSwitch: (accountId: string) => void;
}) {
  const { language } = props;
  const text = copy[language];
  const zh = language === 'zh-CN';
  const accounts = props.snapshot?.accounts ?? [];
  const readyAccounts = accounts.filter(
    (account): account is WorkBuddyAccountItem & { status: 'ready'; credits: WorkBuddyCredits; checkIn: WorkBuddyCheckInStatus } => account.status === 'ready' && Boolean(account.credits) && Boolean(account.checkIn),
  );
  const unavailableCount = accounts.length - readyAccounts.length;
  /** 快速切换只在多个 CodeBuddy 账号之间进行，WorkBuddy 桌面端登录不参与模型账号切换。 */
  const codeBuddyAccounts = accounts.filter((account) => account.source === 'codebuddy');
  const activeCodeBuddyId = codeBuddyAccounts.find((account) => account.active)?.id ?? '';
  const notice = props.error ?? (props.loading && accounts.length === 0 ? text.loading : props.snapshot ? workBuddySnapshotMessage(props.snapshot, language) : text.loading);
  if (readyAccounts.length === 0) {
    return (
      <div className="menu-bar-usage-workbuddy-list">
        <section className="menu-bar-usage-account-card menu-bar-usage-workbuddy" aria-label={text.workBuddyCredits}>
          <div className="menu-bar-usage-workbuddy-status">
            <strong>{text.workBuddyCredits}</strong>
            <small>{notice}</small>
          </div>
        </section>
        {props.loading && accounts.length > 0 ? <small className="menu-bar-usage-data-note">{text.loading}</small> : null}
      </div>
    );
  }
  return (
    <div className="menu-bar-usage-workbuddy-list">
      {codeBuddyAccounts.length > 1 ? (
        <label className="menu-bar-usage-workbuddy-switch">
          <span>{props.switching ? text.switchingAccount : text.quickSwitchAccount}</span>
          <span className="menu-bar-usage-workbuddy-switch-control">
            <select
              aria-label={text.quickSwitchAccount}
              value={activeCodeBuddyId}
              disabled={props.switching}
              onChange={(event) => {
                const next = event.currentTarget.value;
                if (next && next !== activeCodeBuddyId) props.onSwitch(next);
              }}
            >
              {activeCodeBuddyId ? null : <option value="">{text.selectAccount}</option>}
              {codeBuddyAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
            <CaretDownIcon aria-hidden="true" />
          </span>
        </label>
      ) : null}
      {readyAccounts.map((account) => {
        const totalCapacity = account.credits.groups.reduce((sum, group) => sum + Math.max(0, group.total), 0);
        const remainingCapacity = account.credits.groups.reduce((sum, group) => sum + Math.max(0, group.remain), 0);
        const remainingPercent = totalCapacity > 0 ? Math.max(0, Math.min(100, (remainingCapacity / totalCapacity) * 100)) : null;
        const meterText = [account.name, account.credits.planName].filter(Boolean).join(' · ');
        const checkInSecondary = [
          ...(account.checkIn.streakDays > 0 ? [zh ? `连续签到 ${account.checkIn.streakDays} 天` : `Streak ${account.checkIn.streakDays} days`] : []),
          zh ? `自动签到${account.checkIn.active ? (props.snapshot?.autoCheckin ? '已开启' : '未开启') : '不可用'}` : `Auto check-in ${props.snapshot?.autoCheckin ? 'on' : 'off'}`,
        ].join(' · ');
        return (
          <section key={account.id} className="menu-bar-usage-account-card menu-bar-usage-workbuddy" aria-label={`${text.workBuddyCredits} · ${account.name}`}>
            <div className="menu-bar-usage-account-quota">
              <div className="menu-bar-usage-quota-heading">
                <span>{text.workBuddyCredits}</span>
                <strong>{formatCreditValue(account.credits.total, language)}</strong>
              </div>
              {remainingPercent !== null ? (
                <span className="menu-bar-usage-progress" role="progressbar" aria-label={`${account.name} ${text.availableCredits}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(remainingPercent)}>
                  <i style={{ inlineSize: `${remainingPercent}%` }} />
                </span>
              ) : null}
              <div className="menu-bar-usage-quota-meta menu-bar-usage-workbuddy-meta">
                <span>{meterText}</span>
                {account.checkIn.todayCheckedIn ? (
                  <small>
                    {text.workBuddyCheckedIn}
                    {account.checkIn.todayCredit > 0 ? ` +${formatCreditValue(account.checkIn.todayCredit, language)}` : ''}
                  </small>
                ) : account.checkIn.active ? (
                  <button className="menu-bar-usage-workbuddy-action" type="button" disabled={props.checkingInId !== null} aria-busy={props.checkingInId === account.id || undefined} onClick={() => props.onCheckIn(account.id)}>
                    {props.checkingInId === account.id ? text.checkingIn : `${text.checkIn}${account.checkIn.dailyCredit > 0 ? ` +${formatCreditValue(account.checkIn.dailyCredit, language)}` : ''}`}
                  </button>
                ) : (
                  <small>{text.workBuddyNotCheckedIn}</small>
                )}
              </div>
              <small className="menu-bar-usage-workbuddy-note">{checkInSecondary}</small>
            </div>
          </section>
        );
      })}
      {unavailableCount > 0 ? (
        <small className="menu-bar-usage-data-note">{zh ? `${unavailableCount} 个账号暂不可用，请在设置中查看。` : `${unavailableCount} account${unavailableCount > 1 ? 's' : ''} unavailable; check Settings.`}</small>
      ) : null}
      {props.error ? (
        <small className="menu-bar-usage-workbuddy-error" role="alert">
          {props.error}
        </small>
      ) : null}
      {props.loading ? <small className="menu-bar-usage-data-note">{text.loading}</small> : null}
    </div>
  );
}

function workBuddySnapshotMessage(snapshot: WorkBuddyAccountSnapshot, language: Language): string {
  const text = copy[language];
  if (snapshot.status === 'ready') return snapshot.accounts.map((account) => account.name).join(' · ');
  if (snapshot.status === 'signed_out') return snapshot.message || text.workBuddySignedOut;
  if (snapshot.status === 'error') return snapshot.message || text.workBuddyUnavailable;
  if (snapshot.reason === 'workbuddy_not_installed') return text.workBuddyNotInstalled;
  return snapshot.message || text.workBuddyUnavailable;
}

function formatCreditValue(value: number, language: Language): string {
  return new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(Number.isFinite(value) ? Math.max(0, value) : 0);
}

function isCodeBuddyProvider(provider: UsageProviderSummary): boolean {
  return provider.providerId === 'codebuddy' || provider.sourceId === 'codebuddy';
}

/** 官方额度按自身周期展示，不受本机统计范围影响。 */
function ProviderSummaryCard(props: { provider: UsageProviderSummary; language: Language }) {
  const { provider, language } = props;
  const text = copy[language];
  const windows = menuBarRateLimitWindows(provider);
  if (windows.length === 0) {
    if (!provider.officialState || provider.officialState === 'unsupported') return null;
    return <small className="menu-bar-usage-data-note">{provider.officialState === 'signed_out' ? text.signedOut : text.noQuota}</small>;
  }
  return (
    <section className="menu-bar-usage-account-card" aria-label={text.quota}>
      {windows.map((window, index) => {
        const quotaHeading = windowRemainingLabel(window, provider, language);
        const quotaValue = formatPercent(window.remainingPercent / 100, language);
        const resetsAt = window.resetsAt;
        const showCredits = index === 0 && provider.providerId === 'codex' && hasPositiveCodexCredits(provider.officialCreditBalance);
        return (
          <div key={`${window.limitId ?? 'default'}-${window.kind}-${index}`} className="menu-bar-usage-account-quota">
            <div className="menu-bar-usage-quota-heading">
              <span>{quotaHeading}</span>
              <strong>{quotaValue}</strong>
            </div>
            <span className="menu-bar-usage-progress" role="progressbar" aria-label={quotaHeading} aria-valuemin={0} aria-valuemax={100} aria-valuenow={window.remainingPercent}>
              <i style={{ inlineSize: `${Math.max(0, Math.min(100, window.remainingPercent))}%` }} />
            </span>
            {resetsAt || showCredits ? (
              <div className="menu-bar-usage-quota-meta">
                {resetsAt ? <time dateTime={new Date(resetsAt * 1_000).toISOString()}>{formatReset(resetsAt, language, text.resets)}</time> : null}
                {showCredits ? (
                  <small title={provider.officialCreditBalance ?? undefined}>
                    {text.remainingCredits} {formatCodexCredits(provider.officialCreditBalance, language)}
                  </small>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

/** 趋势始终使用最近七个自然日的本机 Token，保留缺失与零用量的区别。 */
function DailyBars({ provider, language }: { provider: UsageProviderSummary; language: Language }) {
  const text = copy[language];
  const slots = buildDailySlots(provider);
  const maximum = Math.max(1, ...slots.map((slot) => slot.value ?? 0));
  return (
    <figure className="menu-bar-usage-bars">
      <figcaption>{text.sevenDayTrend}</figcaption>
      {slots.every((slot) => slot.value === null) ? (
        <small className="menu-bar-usage-data-note">{text.insufficientHistory}</small>
      ) : (
        <>
          <ol className="menu-bar-usage-bars-plot" aria-label={text.sevenDayTrend}>
            {slots.map(({ date, value, incomplete }) => {
              const dateLabel = formatShortDate(date, language);
              const usageLabel = value === null ? text.missingDay : `${incomplete ? '≥' : ''}${formatTokens(value, language)} Token`;
              return (
                <li key={date} title={`${dateLabel} · ${usageLabel}`}>
                  <span className="menu-bar-usage-sr-only">
                    {dateLabel} · {usageLabel}
                  </span>
                  {value === null ? (
                    <span className="menu-bar-usage-bar-missing" aria-hidden="true">
                      —
                    </span>
                  ) : (
                    <span className="menu-bar-usage-bar" data-zero={value === 0} aria-hidden="true" style={value === 0 ? undefined : { blockSize: `${(value / maximum) * 100}%` }} />
                  )}
                </li>
              );
            })}
          </ol>
          <div className="menu-bar-usage-bars-dates" aria-hidden="true">
            <span>{formatShortDate(slots[0].date, language)}</span>
            <span>{formatShortDate(slots[slots.length - 1].date, language)}</span>
          </div>
        </>
      )}
    </figure>
  );
}

/** 菜单栏指标只显示名称和数值，减少重复说明占用的空间。 */
function Metric(props: { label: string; accessibleLabel?: string; value: string; costBreakdown?: UsageModelCostBreakdown[]; outputRateBreakdown?: UsageModelOutputRateBreakdown[]; language?: Language }) {
  const detailId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const positionDetail = useCallback(() => {
    const trigger = triggerRef.current;
    const panel = detailRef.current;
    if (!trigger || !panel?.matches(':popover-open')) return;
    const anchor = trigger.getBoundingClientRect();
    const width = panel.getBoundingClientRect().width;
    const height = panel.getBoundingClientRect().height;
    panel.style.left = `${Math.max(12, Math.min(anchor.left, window.innerWidth - width - 12))}px`;
    panel.style.top = `${Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - height - 12))}px`;
  }, []);
  useEffect(() => {
    window.addEventListener('resize', positionDetail);
    window.addEventListener('scroll', positionDetail, true);
    return () => {
      window.removeEventListener('resize', positionDetail);
      window.removeEventListener('scroll', positionDetail, true);
    };
  }, [positionDetail]);
  const hasDetail = Boolean((props.costBreakdown?.length || props.outputRateBreakdown?.length) && props.language);
  const text = props.language ? copy[props.language] : null;
  return (
    <div>
      <dt aria-label={props.accessibleLabel}>
        {props.label}
        {hasDetail ? (
          <button
            ref={triggerRef}
            className="menu-bar-usage-cost-detail-trigger"
            type="button"
            aria-label={props.outputRateBreakdown ? props.label : text?.costDetail}
            aria-controls={detailId}
            aria-expanded={detailOpen}
            title={props.outputRateBreakdown ? props.label : text?.costDetail}
            onClick={() => {
              const panel = detailRef.current;
              if (!panel) return;
              if (panel.matches(':popover-open')) panel.hidePopover();
              else {
                panel.showPopover();
                positionDetail();
              }
            }}
          >
            i
          </button>
        ) : null}
      </dt>
      <dd>{props.value}</dd>
      {hasDetail ? (
        <div
          ref={detailRef}
          id={detailId}
          className="menu-bar-usage-cost-detail"
          popover="auto"
          onToggle={(event) => {
            const open = event.currentTarget.matches(':popover-open');
            setDetailOpen(open);
            if (open) positionDetail();
          }}
        >
          <strong>{props.accessibleLabel ?? props.label}</strong>
          {props.outputRateBreakdown ? (
            <table>
              <thead>
                <tr>
                  <th scope="col">{text?.model}</th>
                  <th scope="col">{props.label}</th>
                </tr>
              </thead>
              <tbody>
                {props.outputRateBreakdown.map((entry) => (
                  <tr key={entry.model}>
                    <th scope="row">{entry.model}</th>
                    <td>{formatTokens(entry.outputTokensPerSecond, props.language!)} Token / s</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <table hidden={Boolean(props.outputRateBreakdown)}>
            <thead>
              <tr>
                <th scope="col">{text?.model}</th>
                <th scope="col">{text?.unitPrice}</th>
                <th scope="col">{text?.consumedTokens}</th>
              </tr>
            </thead>
            <tbody>
              {props.costBreakdown?.map((entry, index) => (
                <tr key={`${entry.model}:${index}`}>
                  <th scope="row">
                    {entry.model}
                    {entry.serviceTier || entry.longContext ? <small>{[entry.serviceTier, entry.longContext ? 'Long context' : null].filter(Boolean).join(' · ')}</small> : null}
                  </th>
                  <td>
                    {formatModelRate(entry, props.language!)}
                    {entry.pricePeriod ? <small>{formatPricePeriod(entry.pricePeriod, props.language!)}</small> : null}
                  </td>
                  <td>
                    {formatTokens(entry.usage.totalTokens, props.language!)} Token<small>{formatModelEstimatedCost(entry, props.language!)}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

/** 费用明细保留请求当时的原币单价；未知缓存价不写成零。 */
function formatModelRate(entry: UsageModelCostBreakdown, language: Language): string {
  const rate = entry.rate;
  if (!rate) return copy[language].noPrice;
  const amount = (value: number) => `${rate.currency} ${new Intl.NumberFormat(language, { maximumFractionDigits: 6 }).format(value)}`;
  if (rate.perRequest !== null) return `${amount(rate.perRequest)} / ${language === 'zh-CN' ? '次' : 'request'}`;
  if (!rate.perMillion) return copy[language].noPrice;
  const parts = [`${language === 'zh-CN' ? '输入' : 'Input'} ${amount(rate.perMillion.input)}`, `${language === 'zh-CN' ? '输出' : 'Output'} ${amount(rate.perMillion.output)}`];
  if (rate.perMillion.cachedInput !== null) parts.push(`${language === 'zh-CN' ? '缓存读取' : 'Cached input'} ${amount(rate.perMillion.cachedInput)}`);
  if (rate.perMillion.cacheWrite !== null) parts.push(`${language === 'zh-CN' ? '缓存写入' : 'Cache write'} ${amount(rate.perMillion.cacheWrite)}`);
  return `${parts.join(' · ')} / 1M Token`;
}

function UsageSkeleton(props: { label: string }) {
  return (
    <div className="menu-bar-usage-skeleton" role="status" aria-label={props.label}>
      <span />
      <span />
      <span />
    </div>
  );
}

function Chevron() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="m6 3.5 4.5 4.5L6 12.5" />
    </svg>
  );
}

/** 双箭头留出清晰开口，小尺寸下仍可辨识刷新方向。 */
function RefreshIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13.5 2v4h-4M2.5 14v-4h4M3.1 5.5a5.2 5.2 0 0 1 8.6-1.7L13.5 6M2.5 10l1.8 2.2a5.2 5.2 0 0 0 8.6-1.7" />
    </svg>
  );
}

function providerDisplayName(provider: UsageProviderSummary): string {
  if (!provider.deleted && isCodeBuddyProvider(provider)) return 'WorkBuddy';
  return provider.deleted ? provider.sourceId.trim() || provider.providerId : provider.name;
}

/** 当前账户余额只取账户快照中的可信数值；没有权威余额的连接不在列表里占位。 */
function providerBalanceText(provider: UsageProviderSummary, workBuddy: WorkBuddyAccountSnapshot | null, language: Language): string | null {
  const text = copy[language];
  if (provider.deleted) return null;
  /** WorkBuddy 行展示当前 CodeBuddy 模型账号的可用积分。 */
  if (isCodeBuddyProvider(provider)) {
    const active = workBuddy?.accounts.find((account) => account.source === 'codebuddy' && account.active && account.status === 'ready' && account.credits);
    if (active?.status === 'ready' && active.credits) return `${text.availableCredits} ${formatCreditValue(active.credits.total, language)}`;
    return null;
  }
  if (provider.providerId === 'codex' && hasPositiveCodexCredits(provider.officialCreditBalance)) {
    return `${text.remainingCredits} ${formatCodexCredits(provider.officialCreditBalance, language)}`;
  }
  const balanceUsd = provider.kiloAccount?.balanceUsd;
  if (balanceUsd !== null && balanceUsd !== undefined && Number.isFinite(balanceUsd)) {
    return `${text.balance} ${new Intl.NumberFormat(language, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(balanceUsd)}`;
  }
  return null;
}

/** 周额度取官方回包中最长的日级窗口，剩余百分比只使用官方数值。 */
function codexWeeklyQuota(provider: UsageProviderSummary): CodexOfficialRateWindow | null {
  if (provider.providerId !== 'codex' || provider.officialState !== 'available') return null;
  return (
    menuBarRateLimitWindows(provider)
      .filter((window) => window.kind === 'secondary' || (window.windowDurationMins ?? 0) >= 1_440)
      .sort((a, b) => (b.windowDurationMins ?? 0) - (a.windowDurationMins ?? 0))[0] ?? null
  );
}

/** 与状态栏经典圆环同款：细描边、按周期配色，百分比居中显示。 */
function WeeklyQuotaRing(props: { percent: number; secondary: boolean }) {
  const gradientId = `weekly-ring-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const radius = 9.25;
  const circumference = 2 * Math.PI * radius;
  const progress = Math.max(0, Math.min(100, props.percent)) / 100;
  const start = props.secondary ? '#f0a3ed' : '#a875ff';
  const end = props.secondary ? '#d932d3' : '#7638f5';
  return (
    <svg viewBox="0 0 22 22" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={start} />
          <stop offset="100%" stopColor={end} />
        </linearGradient>
      </defs>
      <circle cx="11" cy="11" r={radius} fill="none" stroke="currentColor" strokeOpacity="0.1" strokeWidth="1.5" />
      {progress > 0 ? (
        <circle cx="11" cy="11" r={radius} fill="none" stroke={`url(#${gradientId})`} strokeWidth="1.5" strokeDasharray={`${circumference * progress} ${circumference}`} transform="translate(22 0) scale(-1 1) rotate(-90 11 11)" />
      ) : null}
      <text x="11" y="11.4" textAnchor="middle" dominantBaseline="central" fill="currentColor" stroke="none" fontSize="8.2" fontWeight="700">
        {props.percent}
      </text>
    </svg>
  );
}

function buildDailySlots(provider: UsageProviderSummary) {
  const buckets = new Map(provider.dailyLocal.map((day) => [day.date, day.totalTokens]));
  const collectionStart = timestampDateKey(provider.collectionStartedAt);
  const incompleteDates = new Set(provider.incompleteLocalDates);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setDate(date.getDate() - 6 + index);
    const dateKey = localDateKey(date);
    const recorded = buckets.get(dateKey);
    const incomplete = incompleteDates.has(dateKey);
    /** 采集后的空白日期才可能是零，缺报且没有已知用量时按缺失展示。 */
    const hasLocalHistory = recorded !== undefined || (collectionStart !== null && dateKey >= collectionStart);
    const value = recorded && recorded > 0 ? recorded : !incomplete && hasLocalHistory ? 0 : null;
    return { date: dateKey, value, incomplete };
  });
}

function timestampDateKey(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : localDateKey(date);
}

function localDateKey(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 已选供应商的同名额度池省去重复名称，独立额度池仍保留名称。 */
function windowRemainingLabel(window: CodexOfficialRateWindow, provider: UsageProviderSummary, language: Language): string {
  const name = window.limitName || window.limitId;
  const showName = name && ![provider.name, provider.providerId].some((value) => value.toLowerCase() === name.toLowerCase());
  const minutes = window.windowDurationMins;
  const period = !minutes
    ? window.kind === 'primary'
      ? language === 'zh-CN'
        ? '主要窗口'
        : 'Primary window'
      : language === 'zh-CN'
        ? '次要窗口'
        : 'Secondary window'
    : minutes >= 1_440
      ? language === 'zh-CN'
        ? `${minutes / 1_440} 日额度`
        : `${minutes / 1_440}-day quota`
      : language === 'zh-CN'
        ? `${minutes / 60} 小时额度`
        : `${minutes / 60}-hour quota`;
  return `${showName ? `${name} · ` : ''}${period}${language === 'zh-CN' ? '剩余' : ' remaining'}`;
}

function formatTokens(value: number, language: Language): string {
  return new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

function formatIncompleteTokens(value: number, complete: boolean | undefined, language: Language): string {
  const formatted = formatTokens(value, language);
  return complete === true ? formatted : `≥${formatted}`;
}

function formatPercent(value: number | null, language: Language, unavailable = ''): string {
  return value === null ? unavailable : new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }).format(Math.max(0, value));
}

/** 原币种分别展示，不把人民币等费用折算成美元。 */
function formatCost(local: CodexLocalUsageTotals, language: Language, unavailable: string): string {
  if (!local.priceCoverage) return unavailable;
  const costs = local.costs ?? (local.apiEquivalentUsd === null ? [] : [{ currency: 'USD', amount: local.apiEquivalentUsd }]);
  if (!costs.length) return unavailable;
  const formatted = costs.map(({ currency, amount }) => {
    if (!Number.isFinite(amount)) return null;
    try {
      return new Intl.NumberFormat(language, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: amount > 0 && amount < 0.01 ? 4 : 2, maximumFractionDigits: 4 }).format(amount);
    } catch {
      // 旧快照中的币种不合法时保留数值，避免整个浮窗渲染失败。
      return `${currency} ${new Intl.NumberFormat(language, { maximumFractionDigits: 4 }).format(amount)}`;
    }
  });
  return formatted.every(Boolean) ? `~${formatted.join(' + ')}` : unavailable;
}

/** 直接显示本地日期和时间，跨日重置无需悬停猜测。 */
function formatReset(timestamp: number, language: Language, prefix: string): string {
  const date = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(timestamp * 1_000));
  return language === 'zh-CN' ? `${date} ${prefix}` : `${prefix} ${date}`;
}

/** 正常状态仅显示时间；读取失败时保留过期数据说明。 */
function formatUpdatedAt(value: string, language: Language, prefix: string): string {
  return `${prefix ? `${prefix} ` : ''}${new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit' }).format(new Date(value))}`;
}

function formatShortDate(value: string, language: Language): string {
  return new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' }).format(new Date(`${value}T12:00:00`));
}

function readStoredSnapshot(): UsageOverviewSnapshot | null {
  try {
    const value = JSON.parse(localStorage.getItem(snapshotStorageKey) ?? 'null') as UsageOverviewSnapshot | null;
    /** 缓存可能来自旧版结构；缺少当前渲染必需字段时等待实时读取，不能让菜单栏整页崩溃。 */
    const compatible = value?.providers.every(
      (provider) =>
        Array.isArray(provider.dailyLocal) &&
        overviewRangeOrder.every(
          (range) =>
            Boolean(provider.overviewRanges?.[range]?.local) &&
            Array.isArray(provider.overviewRanges[range].outputRateBreakdown) &&
            Array.isArray(provider.overviewRanges[range].costBreakdown) &&
            provider.overviewRanges[range].costBreakdown.every((entry) => typeof entry.longContext === 'boolean' && (entry.serviceTier === null || typeof entry.serviceTier === 'string')),
        ),
    );
    return value && Array.isArray(value.providers) && compatible && typeof value.updatedAt === 'string' ? value : null;
  } catch {
    return null;
  }
}

function storeSnapshot(value: UsageOverviewSnapshot): void {
  try {
    localStorage.setItem(snapshotStorageKey, JSON.stringify(value));
  } catch {
    // 本地快照写入失败不影响当前窗口继续显示实时结果。
  }
}

function readStoredSelection(): string {
  try {
    return localStorage.getItem(selectionStorageKey)?.trim() || 'all';
  } catch {
    return 'all';
  }
}

/** 本地存储属于不可信输入：仅接受非空字符串标识，并去除重复项。 */
function readStoredProviderOrder(): string[] {
  try {
    /** 旧偏好或手工修改的内容不得影响窗口启动。 */
    const value: unknown = JSON.parse(localStorage.getItem(providerOrderStorageKey) ?? '[]');
    return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))] : [];
  } catch {
    return [];
  }
}

function storeSelection(value: string): void {
  try {
    localStorage.setItem(selectionStorageKey, value);
  } catch {
    // 选择偏好不可写时，仅保留当前窗口内状态。
  }
}

function formatPricePeriod(period: NonNullable<UsageModelCostBreakdown['pricePeriod']>, language: Language): string {
  return `${period.from}～${period.to ?? (language === 'zh-CN' ? '至今' : 'now')}`;
}

function formatModelEstimatedCost(entry: UsageModelCostBreakdown, language: Language): string {
  return entry.estimatedCosts?.length ? entry.estimatedCosts.map(({ currency, amount }) => `~${formatCostAmount(amount, currency, language)}`).join(' + ') : copy[language].noPrice;
}

function formatCostAmount(value: number, currency: string, language: Language): string {
  /** 非零的小额费用不能四舍五入成零，使用最小展示单位表达。 */
  const lessThanMinimum = value > 0 && value < 0.01;
  const amount = new Intl.NumberFormat(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  if (currency === 'USD') return `${lessThanMinimum ? '<' : ''}$${lessThanMinimum ? '0.01' : amount}`;
  if (currency === 'CNY') return `${lessThanMinimum ? '<' : ''}¥${lessThanMinimum ? '0.01' : amount}`;
  return `${currency} ${lessThanMinimum ? '<0.01' : amount}`;
}
