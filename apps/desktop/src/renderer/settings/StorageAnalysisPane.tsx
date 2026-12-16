import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '../ui/Button.js';
import { ModalPortal } from '../ui/ModalPortal.js';

interface StorageAnalysisPaneProps {
  language: 'zh-CN' | 'en-US';
}

/** 清理候选的两种类别；数据库整理单独走「下次启动整理」，不走文件删除。 */
type ReleaseKind = 'updateDownload' | 'skillSnapshot';

interface ReleaseTarget {
  kind: ReleaseKind;
  label: string;
  token: string;
  paths: string[];
  bytes: number;
  count: number;
}

const copy = {
  'zh-CN': {
    title: '存储分析与清理',
    description: '按类别统计当前数据根占用。只有明确可安全回收的类别显示释放按钮；清理不触碰数据库业务数据。',
    refresh: '重新分析',
    analyzing: '正在统计数据目录…',
    analysisError: '读取存储占用失败。',
    retry: '重试',
    root: '数据根',
    total: '合计',
    files: (value: number) => `${value.toLocaleString('zh-CN')} 个文件`,
    reclaimable: '可释放 / 操作',
    categories: {
      updateDownloads: '历史更新包',
      skillSnapshots: 'Skill 冻结快照',
      artifacts: '会话附件与产物',
      providers: 'Provider 原生数据',
      database: '主数据库',
      localData: '本地配置与日志',
      electron: 'Electron 资料',
      commandLedger: '主命令账本',
      other: '其他',
    } as Record<string, string>,
    release: '释放',
    analyzingCandidates: '检查中…',
    emptyUpdate: '没有可安全清理的历史更新包。',
    emptySnapshot: '没有未被引用的 Skill 快照。',
    errorCandidates: '分析清理候选失败。',
    cleanupTitle: '确认清理',
    cleanupDescription: (bytes: string, count: number, label: string) => `将删除 ${count} 项、约 ${bytes} 的${label}。删除后不可恢复，正在使用的更新包和被引用的快照会被保留。`,
    cancel: '取消',
    confirm: '确认清理',
    cleaning: '正在清理…',
    cleaned: (bytes: string, count: number, failures: number) => `已清理 ${count} 项，释放约 ${bytes}${failures > 0 ? `，${failures} 项失败（详见审计记录）` : ''}。`,
    cleanupError: '清理失败。',
    dbDescription: '数据库运行期间保留空闲页以减少反复扩容。整理会在下次启动、Core 打开数据库之前执行，不会中断当前会话。',
    dbReclaimable: (bytes: string) => `当前空闲页约 ${bytes}`,
    dbIdle: '未安排整理',
    dbPending: '已安排，下次启动时执行',
    dbCompleted: (bytes: string) => `上次整理完成，释放约 ${bytes}`,
    dbFailed: (message: string) => `上次整理失败：${message}`,
    compact: '下次启动时整理',
    compacting: '正在登记…',
    compactDone: '已登记数据库整理。',
  },
  'en-US': {
    title: 'Storage analysis & cleanup',
    description: 'Shows usage by category for the current data root. A release button appears only for categories that can be safely reclaimed; database business data is untouched.',
    refresh: 'Re-analyze',
    analyzing: 'Analyzing data root…',
    analysisError: 'Failed to read storage usage.',
    retry: 'Retry',
    root: 'Data root',
    total: 'Total',
    files: (value: number) => `${value.toLocaleString('en-US')} files`,
    reclaimable: 'Reclaimable / Action',
    categories: {
      updateDownloads: 'Old update packages',
      skillSnapshots: 'Frozen skill snapshots',
      artifacts: 'Conversation attachments & artifacts',
      providers: 'Provider native data',
      database: 'Main database',
      localData: 'Local config & logs',
      electron: 'Electron profile',
      commandLedger: 'Main command ledger',
      other: 'Other',
    } as Record<string, string>,
    release: 'Release',
    analyzingCandidates: 'Checking…',
    emptyUpdate: 'No old update packages can be safely cleaned.',
    emptySnapshot: 'No unreferenced skill snapshots.',
    errorCandidates: 'Failed to analyze cleanup candidates.',
    cleanupTitle: 'Confirm cleanup',
    cleanupDescription: (bytes: string, count: number, label: string) => `This removes ${count} ${label} item(s), about ${bytes}. The operation cannot be undone. The active update package and referenced snapshots are kept.`,
    cancel: 'Cancel',
    confirm: 'Clean up',
    cleaning: 'Cleaning…',
    cleaned: (bytes: string, count: number, failures: number) => `Removed ${count} items, about ${bytes} reclaimed${failures > 0 ? `, ${failures} failed (see audit record)` : ''}.`,
    cleanupError: 'Cleanup failed.',
    dbDescription: 'The database keeps free pages while running. Compaction runs at the next launch, before Core opens the database, and does not interrupt this session.',
    dbReclaimable: (bytes: string) => `About ${bytes} in free pages`,
    dbIdle: 'Not scheduled',
    dbPending: 'Scheduled for the next launch',
    dbCompleted: (bytes: string) => `Last compaction reclaimed about ${bytes}`,
    dbFailed: (message: string) => `Last compaction failed: ${message}`,
    compact: 'Compact on next launch',
    compacting: 'Scheduling…',
    compactDone: 'Database compaction scheduled.',
  },
};

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let current = value;
  let index = 0;
  while (current >= 1024 && index < units.length - 1) {
    current /= 1024;
    index += 1;
  }
  return `${current.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 设置内的存储分析：所有数据来自主进程，渲染进程不接触文件系统的绝对路径。 */
export function StorageAnalysisPane(props: StorageAnalysisPaneProps) {
  const text = copy[props.language];
  const [usage, setUsage] = useState<AstraDataStorageUsage | null>(null);
  const [status, setStatus] = useState<AstraDataCompactionStatus | null>(null);
  const [cleanupPlan, setCleanupPlan] = useState<AstraDataCleanupPlan | null>(null);
  const [releaseTarget, setReleaseTarget] = useState<ReleaseTarget | null>(null);
  const [loading, setLoading] = useState(true);
  const [planBusy, setPlanBusy] = useState<ReleaseKind | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [compactBusy, setCompactBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!window.astra?.getDataStorageUsage) return;
    setLoading(true);
    setError(null);
    try {
      const [usageValue, statusValue, planValue] = await Promise.all([
        window.astra.getDataStorageUsage(),
        window.astra.getDataStorageCleanupStatus?.() ?? Promise.resolve(null),
        window.astra.getDataStorageCleanupPlan?.() ?? Promise.resolve(null),
      ]);
      setUsage(usageValue);
      setStatus(statusValue);
      setCleanupPlan(planValue);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const categories = useMemo(() => {
    if (!usage) return [];
    return usage.categories.filter((category) => category.bytes > 0).map((category) => ({ ...category, label: text.categories[category.key] ?? category.key }));
  }, [usage, text]);

  /** 点击右侧释放按钮：内部即时分析出该类别的候选，弹出确认后直接清理，无需单独的分析步骤。 */
  async function releaseCategory(kind: ReleaseKind): Promise<void> {
    if (!window.astra?.getDataStorageCleanupPlan) return;
    setPlanBusy(kind);
    setError(null);
    setResult(null);
    try {
      const plan = await window.astra.getDataStorageCleanupPlan();
      const candidates = plan.candidates.filter((candidate) => candidate.kind === kind);
      if (candidates.length === 0) {
        setResult(kind === 'updateDownload' ? text.emptyUpdate : text.emptySnapshot);
        return;
      }
      setReleaseTarget({
        kind,
        label: kind === 'updateDownload' ? text.categories.updateDownloads : text.categories.skillSnapshots,
        token: plan.confirmationToken,
        paths: candidates.map((candidate) => candidate.path),
        bytes: candidates.reduce((sum, candidate) => sum + candidate.bytes, 0),
        count: candidates.length,
      });
      setConfirmOpen(true);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPlanBusy(null);
    }
  }

  async function executeCleanup(): Promise<void> {
    if (!releaseTarget || !window.astra?.applyDataStorageCleanup) return;
    setCleanupBusy(true);
    setError(null);
    try {
      const outcome = await window.astra.applyDataStorageCleanup({ token: releaseTarget.token, paths: releaseTarget.paths });
      setResult(text.cleaned(formatBytes(outcome.freedBytes), outcome.removed, outcome.failures.length));
      setConfirmOpen(false);
      setReleaseTarget(null);
      await refresh();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setCleanupBusy(false);
    }
  }

  async function requestCompact(): Promise<void> {
    if (!window.astra?.requestDatabaseCompaction) return;
    setCompactBusy(true);
    setError(null);
    try {
      setStatus(await window.astra.requestDatabaseCompaction());
      setResult(text.compactDone);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setCompactBusy(false);
    }
  }

  function compactionCopy(): string {
    if (!status) return text.dbIdle;
    if (status.state === 'pending') return text.dbPending;
    if (status.state === 'completed') return text.dbCompleted(formatBytes(status.freedBytes ?? 0));
    if (status.state === 'failed') return text.dbFailed(status.message ?? '');
    return text.dbIdle;
  }

  /** 真实可释放量来自清理计划候选，而不是整个类别大小。 */
  function reclaimableBytes(category: AstraDataStorageCategory): number {
    if (!cleanupPlan) return 0;
    const kind: ReleaseKind | null = category.key === 'updateDownloads' ? 'updateDownload' : category.key === 'skillSnapshots' ? 'skillSnapshot' : null;
    if (!kind) return 0;
    return cleanupPlan.candidates.filter((candidate) => candidate.kind === kind).reduce((sum, candidate) => sum + candidate.bytes, 0);
  }

  function releaseCell(category: AstraDataStorageCategory & { label: string }): ReactNode {
    if (category.key === 'updateDownloads' || category.key === 'skillSnapshots') {
      const kind: ReleaseKind = category.key === 'updateDownloads' ? 'updateDownload' : 'skillSnapshot';
      const bytes = reclaimableBytes(category);
      if (bytes <= 0) return <span>—</span>;
      return (
        <span className="settings-storage-release">
          <span>{formatBytes(bytes)}</span>
          <Button size="compact" variant="danger" onClick={() => void releaseCategory(kind)} busy={planBusy === kind} disabled={planBusy !== null || cleanupBusy}>
            {planBusy === kind ? text.analyzingCandidates : text.release}
          </Button>
        </span>
      );
    }
    return <span>—</span>;
  }

  return (
    <>
      <section className="settings-storage-analysis" aria-label={text.title}>
        <div className="settings-storage-analysis-heading">
          <div className="settings-row-copy">
            <strong>{text.title}</strong>
            <small>{text.description}</small>
          </div>
          <Button size="compact" onClick={() => void refresh()} disabled={loading}>
            {loading ? text.analyzing : text.refresh}
          </Button>
        </div>
        {error ? (
          <div className="settings-storage-analysis-error" role="alert">
            <span>{error}</span>
            <Button size="compact" onClick={() => void refresh()}>
              {text.retry}
            </Button>
          </div>
        ) : null}
        {result ? (
          <p className="settings-storage-analysis-result" role="status">
            {result}
          </p>
        ) : null}
        {usage && !loading ? (
          <>
            <div className="settings-storage-root">
              {text.root}: {usage.root}
            </div>
            <table className="settings-storage-table">
              <thead>
                <tr>
                  <th scope="col">{text.total}</th>
                  <th scope="col">{formatBytes(usage.totalBytes)}</th>
                  <th scope="col">{text.files(usage.totalFiles)}</th>
                  <th scope="col">{text.reclaimable}</th>
                </tr>
              </thead>
              <tbody>
                {categories.map((category) => (
                  <tr key={category.key}>
                    <td>{category.label}</td>
                    <td>{formatBytes(category.bytes)}</td>
                    <td>{text.files(category.files)}</td>
                    <td>{releaseCell(category)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="settings-storage-db-note">
              <span>{text.dbDescription}</span>
              <span>{usage ? text.dbReclaimable(formatBytes(usage.database.reclaimableBytes)) : ''}</span>
              <span>{compactionCopy()}</span>
              <Button size="compact" onClick={() => void requestCompact()} busy={compactBusy} disabled={compactBusy || status?.state === 'pending'}>
                {compactBusy ? text.compacting : text.compact}
              </Button>
            </div>
          </>
        ) : null}
      </section>

      {confirmOpen && releaseTarget ? (
        <ModalPortal
          rootClassName="settings-storage-cleanup-dialog-portal-root"
          backdropClassName="settings-storage-cleanup-dialog-backdrop"
          dismissDisabled={cleanupBusy}
          onDismiss={() => setConfirmOpen(false)}
          role="alertdialog"
          aria-labelledby="settings-storage-cleanup-dialog-title"
          aria-describedby="settings-storage-cleanup-dialog-description"
        >
          <div className="settings-storage-cleanup-dialog astra-solid-form-surface">
            <header className="settings-storage-cleanup-dialog-header">
              <strong id="settings-storage-cleanup-dialog-title">{text.cleanupTitle}</strong>
            </header>
            <div className="settings-storage-cleanup-dialog-body">
              <p id="settings-storage-cleanup-dialog-description">{text.cleanupDescription(formatBytes(releaseTarget.bytes), releaseTarget.count, releaseTarget.label)}</p>
            </div>
            <footer className="settings-storage-cleanup-dialog-footer">
              <Button variant="secondary" onClick={() => setConfirmOpen(false)} disabled={cleanupBusy}>
                {text.cancel}
              </Button>
              <Button type="button" variant="danger" busy={cleanupBusy} disabled={cleanupBusy} onClick={() => void executeCleanup()}>
                {cleanupBusy ? text.cleaning : text.confirm}
              </Button>
            </footer>
          </div>
        </ModalPortal>
      ) : null}
    </>
  );
}
