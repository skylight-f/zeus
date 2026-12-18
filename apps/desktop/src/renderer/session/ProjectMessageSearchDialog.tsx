import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { CircleNotchIcon as CircleNotch } from '@phosphor-icons/react/dist/csr/CircleNotch';
import type { DashboardClient, ProjectRecord } from '../apiClient.js';
import type { NativeConversationChoice } from './sessionTypes.js';
import type { ProjectConversationGroup } from './ProjectConversationTree.js';
import { conversationDisplayTitle } from './conversationDisplayTitle.js';
import { Button } from '../ui/Button.js';
import { ModalPortal } from '../ui/ModalPortal.js';
import { MotionPresence } from '../ui/MotionPresence.js';
import './projectMessageSearch.css';

/** 单条命中保留会话身份与用户发言摘录，跳转仍使用原生会话。 */
interface MessageSearchSelection {
  conversation: NativeConversationChoice;
  taskTitle: string;
  preview: string;
}

/** 异步回执只在关键词和项目一致时显示。 */
interface MessageSearchResponse {
  key: string;
  matches: Array<{ conversationId: string; preview: string }>;
  skipped: boolean;
  error: string | null;
}

export interface ProjectMessageSearchDialogProps {
  open: boolean;
  /** 搜索范围固定为当前项目；无项目时不展示弹窗。 */
  project: ProjectRecord | null;
  conversationGroups: ProjectConversationGroup[];
  searchUserMessages?: DashboardClient['conversations']['searchUserMessages'];
  language: 'zh-CN' | 'en-US';
  onClose(): void;
  onOpenConversation(conversation: NativeConversationChoice): void;
}

const messageSearchResultLimit = 100;

/** 侧栏的独立搜索：只在当前项目内按用户发言关键词检索。 */
export function ProjectMessageSearchDialog(props: ProjectMessageSearchDialogProps) {
  const zh = props.language === 'zh-CN';
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  /** 关闭保留检索词，重新打开可继续 refinement。 */
  const [query, setQuery] = useState('');
  const [response, setResponse] = useState<MessageSearchResponse | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const hasQuery = normalizedQuery.length > 0;
  const requestKey = JSON.stringify([props.project?.id, normalizedQuery]);
  const current = response?.key === requestKey ? response : null;
  const loading = props.open && hasQuery && !current;

  /** 目录里的会话身份用于把服务端命中映射回可跳转的原生会话。 */
  const conversationById = useMemo(() => {
    const map = new Map<string, { conversation: NativeConversationChoice; taskTitle: string }>();
    for (const group of props.conversationGroups) {
      for (const conversation of group.conversations ?? []) map.set(conversation.id, { conversation, taskTitle: '' });
      for (const task of group.tasks) for (const conversation of task.conversations) map.set(conversation.id, { conversation, taskTitle: task.taskTitle });
    }
    return map;
  }, [props.conversationGroups]);

  useEffect(() => {
    if (!props.open || !hasQuery || !props.project || !props.searchUserMessages) return;
    const controller = new AbortController();
    /** 输入停顿后才检索持久正文。 */
    const timer = window.setTimeout(async () => {
      try {
        const payload = await props.searchUserMessages!(props.project!.id, normalizedQuery, { signal: controller.signal });
        if (!controller.signal.aborted) setResponse({ key: requestKey, matches: payload.matches, skipped: payload.skipped, error: null });
      } catch (error) {
        if (controller.signal.aborted) return;
        setResponse({ key: requestKey, matches: [], skipped: false, error: error instanceof Error ? error.message : zh ? '搜索失败。' : 'Search failed.' });
      }
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [props.open, props.project, props.searchUserMessages, hasQuery, normalizedQuery, requestKey, zh]);

  /** 命中按服务端顺序展示，身份不在当前目录中的条目直接丢弃。 */
  const selections = useMemo<MessageSearchSelection[]>(() => {
    if (!current) return [];
    const result: MessageSearchSelection[] = [];
    for (const match of current.matches) {
      const entry = conversationById.get(match.conversationId);
      if (entry) result.push({ ...entry, preview: match.preview });
      if (result.length >= messageSearchResultLimit) break;
    }
    return result;
  }, [current, conversationById]);

  useEffect(() => setActiveIndex(0), [requestKey, props.open]);
  useEffect(() => {
    if (props.open) document.getElementById(`${id}-message-match-${Math.min(activeIndex, selections.length - 1)}`)?.scrollIntoView({ block: 'nearest' });
  }, [id, activeIndex, props.open, selections.length]);

  /** 所有跳转先关闭弹窗，再沿用原来的未保存保护与导航。 */
  function openSelection(selection: MessageSearchSelection): void {
    props.onClose();
    props.onOpenConversation(selection.conversation);
  }

  function handleResultKeys(event: KeyboardEvent<HTMLElement>): void {
    if (event.nativeEvent.isComposing || !selections.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => (index + (event.key === 'ArrowDown' ? 1 : -1) + selections.length) % selections.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      openSelection(selections[Math.min(activeIndex, selections.length - 1)]!);
    }
  }

  return (
    <MotionPresence>
      {props.open && props.project ? (
        <ModalPortal role="dialog" aria-labelledby={`${id}-title`} rootClassName="project-message-search-portal" onDismiss={props.onClose}>
          <section className="project-message-search-dialog astra-solid-form-surface" data-modal-surface="dialog">
            <header className="project-message-search-heading">
              <strong id={`${id}-title`}>{zh ? '搜索我的消息' : 'Search my messages'}</strong>
              <small>{props.project.name}</small>
              <Button unstyled type="button" className="project-message-search-close" aria-label={zh ? '关闭搜索' : 'Close search'} onClick={props.onClose}>
                <XIcon aria-hidden="true" />
              </Button>
            </header>
            <div className="project-message-search-field">
              <MagnifyingGlassIcon aria-hidden="true" />
              <input
                ref={(input) => {
                  inputRef.current = input;
                  input?.setAttribute('autofocus', '');
                }}
                type="text"
                role="combobox"
                aria-label={zh ? '搜索我发送的消息关键词' : 'Search keywords in my messages'}
                aria-autocomplete="list"
                aria-expanded={selections.length > 0}
                aria-controls={`${id}-results`}
                aria-activedescendant={selections.length ? `${id}-message-match-${Math.min(activeIndex, selections.length - 1)}` : undefined}
                placeholder={zh ? '搜索我发送的消息关键词…' : 'Search keywords in my messages…'}
                value={query}
                maxLength={256}
                spellCheck={false}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={handleResultKeys}
              />
              {loading ? <CircleNotch className="project-message-search-spinner" aria-hidden="true" /> : null}
              {query ? (
                <Button
                  unstyled
                  type="button"
                  aria-label={zh ? '清空搜索' : 'Clear search'}
                  onClick={() => {
                    setQuery('');
                    inputRef.current?.focus();
                  }}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              ) : null}
            </div>
            <div className="project-message-search-status" role="status" aria-live="polite">
              {!hasQuery
                ? zh
                  ? '输入关键词，搜索当前项目内我发送的消息。'
                  : 'Enter a query to search messages you sent in this project.'
                : loading
                  ? zh
                    ? '正在搜索…'
                    : 'Searching…'
                  : current?.error
                    ? current.error
                    : selections.length
                      ? zh
                        ? `显示 ${selections.length} 条结果`
                        : `${selections.length} results shown`
                      : current?.skipped
                        ? zh
                          ? '历史较大，未执行全文检索，请缩小关键词后重试。'
                          : 'History is too large for a full scan. Refine the query and retry.'
                        : zh
                          ? '没有找到匹配的消息。'
                          : 'No matching messages found.'}
            </div>
            <div id={`${id}-results`} className="project-message-search-results" role="listbox" aria-label={zh ? '搜索结果' : 'Search results'} aria-busy={loading} onKeyDown={handleResultKeys}>
              {selections.map((selection, index) => (
                <Button
                  unstyled
                  key={`${selection.conversation.id}:${index}`}
                  type="button"
                  id={`${id}-message-match-${index}`}
                  className="project-message-search-match"
                  role="option"
                  aria-selected={index === Math.min(activeIndex, selections.length - 1)}
                  tabIndex={-1}
                  onFocus={() => setActiveIndex(index)}
                  onClick={() => openSelection(selection)}
                >
                  <strong>{conversationDisplayTitle(selection.conversation.title, selection.taskTitle, props.language)}</strong>
                  <span className="project-message-search-preview">
                    <MessagePreview preview={selection.preview} query={normalizedQuery} />
                  </span>
                </Button>
              ))}
            </div>
            <footer className="project-message-search-footer">
              {current?.skipped && selections.length ? <p role="status">{zh ? '部分历史未参与检索，请缩小关键词后重试。' : 'Some history was not searched. Refine the query and retry.'}</p> : null}
              {selections.length < (current?.matches.length ?? 0) ? <p role="status">{zh ? `每类最多显示 ${messageSearchResultLimit} 条，请细化关键词。` : `Up to ${messageSearchResultLimit} results shown. Refine the query.`}</p> : null}
              <span>{zh ? '↑ ↓ 选择 · Enter 打开 · Esc 关闭' : '↑ ↓ Select · Enter Open · Esc Close'}</span>
            </footer>
          </section>
        </ModalPortal>
      ) : null}
    </MotionPresence>
  );
}

/** 用服务端给出的关键词位置高亮，不重新猜测大小写或单词边界。 */
function MessagePreview({ preview, query }: { preview: string; query: string }) {
  const index = preview.toLocaleLowerCase().indexOf(query);
  if (index < 0) return <>{preview}</>;
  return (
    <>
      {preview.slice(0, index)}
      <mark>{preview.slice(index, index + query.length)}</mark>
      {preview.slice(index + query.length)}
    </>
  );
}
