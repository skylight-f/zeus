import { useEffect, useId, useState, type ReactNode } from 'react';
import { describeUserFacingError, extractReleaseNotes } from '@astra/shared';
import {
  loadAutomaticUpdateReleaseNotesFromMain,
  openAutomaticUpdateIndicatorInMain,
  openExternalHttpsUrlInMain,
  performAutomaticUpdateActionInMain,
  type AutomaticUpdateAction,
  type AutomaticUpdateIndicatorState,
} from '../../appShellBridge.js';
import { Button } from '../../ui/Button.js';
import { ModalPortal } from '../../ui/ModalPortal.js';

const appIcon = new URL('../../../assets/icon.png', import.meta.url).href;

type DialogBusyAction = AutomaticUpdateAction | 'details';

/** 更新弹窗只触发主进程既有动作，下载、安装门禁与重启决策留在更新控制器。 */
export function AutomaticUpdateDialog(props: { state: AutomaticUpdateIndicatorState; language: 'zh-CN' | 'en-US'; releaseBaseUrl: string; releaseRepository: string; releaseTagPrefix: string; onClose: () => void }) {
  const zh = props.language === 'zh-CN';
  const text = (cn: string, en: string) => (zh ? cn : en);
  const titleId = useId();
  const detailId = useId();
  const state = props.state;
  const version = state.latestVersion ?? state.currentVersion;
  const ready = state.phase === 'ready';
  const installing = state.phase === 'installing';
  const downloading = state.phase === 'preparing' || state.phase === 'retrying';
  const failed = state.phase === 'failed';
  const [busy, setBusy] = useState<DialogBusyAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fallbackNotes, setFallbackNotes] = useState<{ version: string; markdown: string; releaseUrl: string | null } | null>(null);
  const providedNotes = state.releaseNotes ? stripFullChangelogLink(extractReleaseNotes(state.releaseNotes) || state.releaseNotes) : '';
  const fallbackMatches = fallbackNotes?.version === version ? fallbackNotes : null;
  const notes = providedNotes || stripFullChangelogLink(fallbackMatches?.markdown ?? '') || '';
  const notesLoading = !providedNotes && !fallbackMatches;
  const releaseUrl = fallbackMatches?.releaseUrl ?? `${props.releaseBaseUrl}/tag/${encodeURIComponent(`${props.releaseTagPrefix}${version}`)}`;
  const title = ready || installing ? text(`新版 ${version} 已就绪`, `Version ${version} is ready`) : `Astra ${version}`;
  const detail = failed ? null : state.detail;
  const failure = error ?? (failed ? state.detail : null);
  const locked = busy !== null || installing;
  const percent = state.progress === undefined ? null : `${Math.min(100, Math.floor(Math.max(0, state.progress) * 100))}%`;
  const speed = state.bytesPerSecond === undefined ? null : formatByteRate(state.bytesPerSecond);
  const progressMeta = downloading ? [percent, speed].filter((item): item is string => Boolean(item)).join(' · ') : '';

  useEffect(() => {
    if (providedNotes) return;
    let cancelled = false;
    void loadAutomaticUpdateReleaseNotesFromMain({ astra: globalThis.window.astra, version })
      .then((result) => {
        if (cancelled) return;
        const markdown = result.markdown ? extractReleaseNotes(result.markdown) || result.markdown : '';
        setFallbackNotes({ version, markdown, releaseUrl: result.releaseUrl });
      })
      .catch(() => {
        if (!cancelled) setFallbackNotes({ version, markdown: '', releaseUrl: null });
      });
    return () => {
      cancelled = true;
    };
  }, [providedNotes, version]);

  async function openExternal(url: string): Promise<void> {
    try {
      const result = await openExternalHttpsUrlInMain({ astra: globalThis.window.astra, url });
      if (!result.opened) throw new Error(text('无法打开链接。', 'Unable to open the link.'));
    } catch (reason) {
      setError(describeUserFacingError(reason, props.language).message);
    }
  }

  async function performAction(action: DialogBusyAction): Promise<void> {
    if (busy) return;
    setBusy(action);
    setError(null);
    try {
      if (action === 'details') {
        const result = await openAutomaticUpdateIndicatorInMain({ astra: globalThis.window.astra });
        if (!result.opened) throw new Error(text('无法打开更新窗口。', 'Unable to open the update window.'));
        props.onClose();
        return;
      }
      const result = await performAutomaticUpdateActionInMain({ astra: globalThis.window.astra, action });
      if (!result.accepted) throw new Error(text('更新服务尚未就绪，请稍后重试。', 'The update service is not ready. Try again shortly.'));
    } catch (reason) {
      setError(describeUserFacingError(reason, props.language).message);
    } finally {
      setBusy(null);
    }
  }

  const primary =
    ready || installing ? (
      <Button
        variant="primary"
        busy={busy === 'restart' || installing}
        busyLabel={text('正在安装更新，即将重启…', 'Installing update, restarting shortly…')}
        disabled={locked && busy !== 'restart'}
        onClick={() => void performAction('restart')}
      >
        {text('立即重启更新', 'Restart to update')}
      </Button>
    ) : state.phase === 'available' ? (
      <Button variant="primary" busy={busy === 'download'} busyLabel={text('正在准备更新…', 'Preparing update…')} disabled={locked && busy !== 'download'} onClick={() => void performAction('download')}>
        {text('下载更新', 'Download update')}
      </Button>
    ) : state.phase === 'manual' || state.phase === 'downloaded' ? (
      <Button variant="primary" busy={busy === 'details'} busyLabel={text('正在打开…', 'Opening…')} disabled={locked && busy !== 'details'} onClick={() => void performAction('details')}>
        {text('查看安装方式', 'Installation options')}
      </Button>
    ) : failed ? (
      <Button variant="primary" busy={busy === 'check'} busyLabel={text('正在检查…', 'Checking…')} disabled={locked && busy !== 'check'} onClick={() => void performAction('check')}>
        {text('重新检查', 'Check again')}
      </Button>
    ) : null;

  return (
    <ModalPortal
      role="dialog"
      aria-labelledby={titleId}
      aria-describedby={detail ? detailId : undefined}
      rootClassName="astra-update-dialog-portal"
      backdropClassName="astra-update-dialog-backdrop"
      onDismiss={props.onClose}
      dismissDisabled={busy === 'restart' || busy === 'details' || installing}
    >
      <div className="astra-update-dialog" data-modal-surface="dialog">
        <header className="astra-update-dialog-heading">
          <div className="astra-update-dialog-mark" aria-hidden="true">
            <img src={appIcon} alt="" width={60} height={60} />
          </div>
          <h2 id={titleId}>{title}</h2>
        </header>
        <div className="astra-update-dialog-body">
          {notes ? (
            <section className="astra-update-dialog-notes" aria-label={text('更新内容', 'Release notes')}>
              {renderNotes(notes, releaseUrl, props.releaseRepository)}
            </section>
          ) : notesLoading ? (
            <p className="astra-update-dialog-empty" role="status">
              {text('正在加载更新内容…', 'Loading release notes…')}
            </p>
          ) : (
            <p className="astra-update-dialog-empty">
              <a
                href={releaseUrl}
                onClick={(event) => {
                  event.preventDefault();
                  void openExternal(releaseUrl);
                }}
              >
                {text('查看此版本的发布说明', 'View notes for this release')}
              </a>
            </p>
          )}
        </div>
        <footer className="astra-update-dialog-footer">
          {detail ? (
            <p id={detailId} role="status">
              {detail}
            </p>
          ) : null}
          {downloading && progressMeta ? <p className="astra-update-dialog-progress-meta">{progressMeta}</p> : null}
          {downloading ? <progress max={1} value={state.phase === 'preparing' ? state.progress : undefined} aria-label={text('更新进度', 'Update progress')} /> : null}
          {failure ? (
            <p className="astra-update-dialog-error" role="alert">
              {failure}
            </p>
          ) : null}
          <div className="astra-update-dialog-actions">
            <Button variant="secondary" autoFocus disabled={busy === 'restart' || busy === 'details' || installing} onClick={props.onClose}>
              {text('稍后', 'Later')}
            </Button>
            {primary}
          </div>
        </footer>
      </div>
    </ModalPortal>
  );
}

/** 更新弹窗直接展示完整日志，不保留跳到 compare 页的“查看完整变更”入口。 */
function stripFullChangelogLink(markdown: string): string {
  return markdown.replace(/\[(?:查看完整变更|查看完整日志|View full changelog|Full Changelog)\]\([^)\s]+\)/gu, '').trim();
}

function renderNotes(markdown: string, baseUrl: string, repository: string): ReactNode[] {
  const blocks: ReactNode[] = [];
  for (const [index, block] of markdown.split(/\n[\t ]*\n/u).entries()) {
    const textBlock = block.trim();
    if (!textBlock) continue;
    const lines = textBlock.split('\n');
    const list = lines.map((line) => /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/u.exec(line));
    if (list.every((item) => item !== null)) {
      const List = /^\s*\d+[.)]\s/u.test(lines[0]!) ? 'ol' : 'ul';
      blocks.push(
        <List key={index}>
          {list.map((item, position) => (
            <li key={position}>{inlineNotes(item[1]!, baseUrl, repository)}</li>
          ))}
        </List>,
      );
      continue;
    }
    const heading = /^#{1,6}\s+(.+)$/u.exec(textBlock);
    blocks.push(heading ? <h5 key={index}>{inlineNotes(heading[1]!, baseUrl, repository)}</h5> : <p key={index}>{inlineNotes(textBlock, baseUrl, repository)}</p>);
  }
  return blocks;
}

function inlineNotes(text: string, baseUrl: string, repository: string): ReactNode[] {
  const content: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/(!?)\[([^\]\n]+)\]\(([^)\s]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*/gu)) {
    const { index } = match;
    if (index > cursor) content.push(text.slice(cursor, index));
    const [, image, label, href, code, bold] = match;
    if (code) content.push(<code key={index}>{code}</code>);
    else if (bold) content.push(<strong key={index}>{bold}</strong>);
    else {
      const url = !image && href ? releaseNoteLink(href, baseUrl, repository) : null;
      content.push(
        url ? (
          <a key={index} href={url} target="_blank" rel="noreferrer">
            {label}
          </a>
        ) : (
          label
        ),
      );
    }
    cursor = index + match[0].length;
  }
  if (cursor < text.length) content.push(text.slice(cursor));
  return content;
}

function releaseNoteLink(href: string, baseUrl: string, repository: string): string | null {
  try {
    const url = new URL(href, baseUrl);
    return url.origin === 'https://github.com' && !url.username && !url.password && url.pathname.toLowerCase().startsWith(`/${repository.toLowerCase()}/`) ? url.href : null;
  } catch {
    return null;
  }
}

function formatByteRate(bytesPerSecond: number): string {
  const normalized = Math.max(0, bytesPerSecond);
  if (normalized >= 1024 ** 2) return `${formatRateNumber(normalized / 1024 ** 2)} MiB/s`;
  if (normalized >= 1024) return `${formatRateNumber(normalized / 1024)} KiB/s`;
  return `${Math.round(normalized)} B/s`;
}

function formatRateNumber(value: number): string {
  return value >= 10 ? String(Math.round(value)) : value.toFixed(1);
}
