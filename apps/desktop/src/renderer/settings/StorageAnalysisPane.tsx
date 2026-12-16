import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '../ui/Button.js';
import { ModalPortal } from '../ui/ModalPortal.js';

interface StorageAnalysisPaneProps {
  language: 'zh-CN' | 'en-US';
}

const copy = {
  'zh-CN': {
    title: '存储分析与清理',
    description: '按类别统计当前数据根占用。清理只删除历史更新包和未被会话引用的冻结 Skill 快照，不触碰数据库业务数据。',
    refresh: '重新分析',
    analyzing: '正在统计数据目录…',
    analysisError: '读取存储占用失败。',
    retry: '重试',
    root: '数据根',
    total: '合计',
    files: (value: number) => `${value.toLocaleString('zh-CN')} 个文件`,
    reclaimable: '可释放',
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
    plan: '分析可清理项',
    planning: '正在检查引用…',
    planError: '分析清理候选失败。',
    emptyPlan: '没有发现可安全清理的项目。',
    candidateUpdate: '历史更新包',
    candidateSnapshot: '未引用的 Skill 快照',
    selected: (value: number, total: number) => `已选 ${value} / ${total} 项`,
    cleanup: '清理所选',
    cleanupTitle: '确认清理',
    cleanupDescription: (bytes: string, count: number) => `将删除 ${count} 项、约 ${bytes} 的历史文件。删除后不可恢复，正在使用的更新包和被引用的快照会被保留。`,
    cancel: '取消',
    confirm: '确认清理',
    cleaning: '正在清理…',
    cleaned: (bytes: string, count: number) => `已清理 ${count} 项，释放约 ${bytes}。`,
    cleanupError: '清理失败。',
    audit: '审计记录',
    dbTitle: '数据库整理',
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
    description: 'Shows usage by category for the current data root. Cleanup only removes old update packages and unreferenced frozen skill snapshots; database business data is untouched.',
    refresh: 'Re-analyze',
    analyzing: 'Analyzing data root…',
    analysisError: 'Failed to read storage usage.',
    retry: 'Retry',
    root: 'Data root',
    total: 'Total',
    files: (value: number) => `${value.toLocaleString('en-US')} files`,
    reclaimable: 'Reclaimable',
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
    plan: 'Find cleanup candidates',
    planning: 'Checking references…',
    planError: 'Failed to analyze cleanup candidates.',
    emptyPlan: 'Nothing can be safely cleaned up.',
    candidateUpdate: 'Old update packages',
    candidateSnapshot: 'Unreferenced skill snapshots',
    selected: (value: number, total: number) => `${value} / ${total} selected`,
    cleanup: 'Clean selected',
    cleanupTitle: 'Confirm cleanup',
    cleanupDescription: (bytes: string, count: number) => `This removes ${count} historical items, about ${bytes}. The operation cannot be undone. The active update package and referenced snapshots are kept.`,
    cancel: 'Cancel',
    confirm: 'Clean up',
    cleaning: 'Cleaning…',
    cleaned: (bytes: string, count: number) => `Removed ${count} items, about ${bytes} reclaimed.`,
    cleanupError: 'Cleanup failed.',
    audit: 'Audit record',
    dbTitle: 'Database compaction',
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
  const [plan, setPlan] = useState<AstraDataCleanupPlan | null>(null);
  const [status, setStatus] = useState<AstraDataCompactionStatus | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [planBusy, setPlanBusy] = useState(false);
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
      const [usageValue, statusValue] = await Promise.all([window.astra.getDataStorageUsage(), window.astra.getDataStorageCleanupStatus?.() ?? Promise.resolve(null)]);
      setUsage(usageValue);
      setStatus(statusValue);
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

  async function loadPlan(): Promise<void> {
    if (!window.astra?.getDataStorageCleanupPlan) return;
    setPlanBusy(true);
    setError(null);
    setResult(null);
    try {
      const value = await window.astra.getDataStorageCleanupPlan();
      setPlan(value);
      setSelected(new Set(value.candidates.map((candidate) => candidate.path)));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPlanBusy(false);
    }
  }

  async function executeCleanup(): Promise<void> {
    if (!plan || !window.astra?.applyDataStorageCleanup) return;
    setCleanupBusy(true);
    setError(null);
    try {
      const outcome = await window.astra.applyDataStorageCleanup({ token: plan.confirmationToken, paths: [...selected] });
      setResult(text.cleaned(formatBytes(outcome.freedBytes), outcome.removed));
      setConfirmOpen(false);
      setPlan(null);
      setSelected(new Set());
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

  function toggle(path: string): void {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  const selectedBytes = plan?.candidates.filter((candidate) => selected.has(candidate.path)).reduce((sum, candidate) => sum + candidate.bytes, 0) ?? 0;

  function compactionCopy(): string {
    if (!status) return text.dbIdle;
    if (status.state === 'pending') return text.dbPending;
    if (status.state === 'completed') return text.dbCompleted(formatBytes(status.freedBytes ?? 0));
    if (status.state === 'failed') return text.dbFailed(status.message ?? '');
    return text.dbIdle;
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
                {categories.map((category) => {
                  const reclaimable =
                    category.key === 'updateDownloads' || category.key === 'skillSnapshots' || category.key === 'database' ? formatBytes(category.key === 'database' ? usage.database.reclaimableBytes : category.bytes) : '—';
                  return (
                    <tr key={category.key}>
                      <td>{category.label}</td>
                      <td>{formatBytes(category.bytes)}</td>
                      <td>{text.files(category.files)}</td>
                      <td>{reclaimable}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        ) : null}
      </section>

      <section className="settings-storage-analysis" aria-label={text.plan}>
        <div className="settings-storage-analysis-heading">
          <div className="settings-row-copy">
            <strong>{text.plan}</strong>
            <small>{plan ? text.selected(selected.size, plan.candidates.length) : text.description}</small>
          </div>
          <Button size="compact" onClick={() => void loadPlan()} busy={planBusy} disabled={planBusy}>
            {planBusy ? text.planning : text.plan}
          </Button>
        </div>
        {plan && plan.candidates.length === 0 ? <p className="settings-storage-empty">{text.emptyPlan}</p> : null}
        {plan && plan.candidates.length > 0 ? (
          <>
            <ul className="settings-storage-candidates">
              {plan.candidates.map((candidate) => (
                <li key={candidate.path}>
                  <label>
                    <input type="checkbox" checked={selected.has(candidate.path)} onChange={() => toggle(candidate.path)} />
                    <span>{candidate.kind === 'updateDownload' ? text.candidateUpdate : text.candidateSnapshot}</span>
                    <code>{candidate.relativePath}</code>
                    <span>{formatBytes(candidate.bytes)}</span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="settings-storage-actions">
              <Button variant="danger" size="compact" onClick={() => setConfirmOpen(true)} disabled={selected.size === 0 || cleanupBusy}>
                {text.cleanup}
              </Button>
            </div>
          </>
        ) : null}
      </section>

      <section className="settings-storage-analysis" aria-label={text.dbTitle}>
        <div className="settings-row-copy">
          <strong>{text.dbTitle}</strong>
          <small>{text.dbDescription}</small>
        </div>
        <div className="settings-storage-db-state">
          <span>{usage ? text.dbReclaimable(formatBytes(usage.database.reclaimableBytes)) : ''}</span>
          <span>{compactionCopy()}</span>
        </div>
        <div className="settings-storage-actions">
          <Button size="compact" onClick={() => void requestCompact()} busy={compactBusy} disabled={compactBusy || status?.state === 'pending'}>
            {compactBusy ? text.compacting : text.compact}
          </Button>
        </div>
      </section>

      {confirmOpen && plan ? (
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
              <p id="settings-storage-cleanup-dialog-description">{text.cleanupDescription(formatBytes(selectedBytes), selected.size)}</p>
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
