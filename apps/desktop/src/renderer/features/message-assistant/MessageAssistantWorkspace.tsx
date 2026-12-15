import { MessageSources } from './MessageSources.js';
import { MessageReplyActions } from './MessageReplyActions.js';
import type { MessageInput, MessageEdits } from '@astra/shared';
import { MessageTimeline } from './MessageTimeline.js';
import type { InboxController } from './useMessageInbox.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import { useState, useEffect } from 'react';
import { TrayIcon } from '@phosphor-icons/react/dist/csr/Tray';
import { GearSixIcon } from '@phosphor-icons/react/dist/csr/GearSix';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { SparkleIcon } from '@phosphor-icons/react/dist/csr/Sparkle';
import { ArrowLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowLeft';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { MessageAssistantSettings, type AccountReader, type SettingsSection } from './MessageAssistantSettings.js';
import { sourceLabel, buildReplyRequest, readPreferences, type InboxMessage } from './messageAssistantModel.js';

type Props = {
  target: { id: string } | null;
  clearTarget(value: null): void;
  client: (AccountReader & MessageAssistantApiClient) | null;
  zh: boolean;
  projects: readonly { id: string; name: string }[];
  inbox: InboxController;
  onCreateTask(message: InboxMessage): void;
};
type Filter = InboxMessage['status'] | 'all';

function AddMessage({ zh, onAdd, onClose }: { zh: boolean; onAdd(message: MessageInput & { id: string }): Promise<boolean>; onClose(): void }) {
  const [failure, setFailure] = useState(false);
  const [sender, setSender] = useState('');
  const [group, setGroup] = useState('');
  const [text, setText] = useState('');
  const [mention, setMention] = useState(false);
  return (
    <FormDialog
      className="ma-dialog"
      zh={zh}
      title={zh ? '添加消息' : 'Add message'}
      description={zh ? '保存到当前账号的本机收件箱。同名手动消息合并，与钉钉自动接收的消息分开。' : 'Manual messages with the same sender share a local thread, separate from synced messages.'}
      busy={false}
      submitLabel={zh ? '加入收件箱' : 'Add to inbox'}
      submitDisabled={!sender.trim() || !text.trim() || (mention && !group.trim())}
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        return onAdd({
          id: crypto.randomUUID(),

          sender: sender.trim(),
          text: text.trim(),
          group: mention ? group.trim() : '',
          kind: mention ? 'mention' : 'direct',
        }).then((ok) => {
          if (!ok) setFailure(true);
        });
      }}
    >
      {failure && <p role="alert">{zh ? '保存失败，请刷新再试。' : 'Could not save. Refresh and retry.'}</p>}
      <div className="ma-segments">
        <Button type="button" unstyled aria-pressed={!mention} onClick={() => setMention(false)}>
          {zh ? '私聊' : 'Direct'}
        </Button>
        <Button type="button" unstyled aria-pressed={mention} onClick={() => setMention(true)}>
          {zh ? '群聊 @ 我' : 'Mention'}
        </Button>
      </div>
      <label>
        {zh ? '发送人' : 'Sender'}
        <input required maxLength={80} value={sender} onChange={(event) => setSender(event.target.value)} />
      </label>
      {mention && (
        <label>
          {zh ? '群名称' : 'Group'}
          <input required maxLength={120} value={group} onChange={(event) => setGroup(event.target.value)} />
        </label>
      )}
      <label>
        {zh ? '消息内容' : 'Message'}
        <textarea required rows={6} maxLength={16000} placeholder={zh ? '粘贴对方的消息…' : 'Paste a message…'} value={text} onChange={(event) => setText(event.target.value)} />
      </label>
    </FormDialog>
  );
}

export function MessageAssistantWorkspace({ zh, client, projects, inbox, target, clearTarget, onCreateTask }: Props) {
  const { data } = inbox;
  const messages = data?.threads ?? [];
  const [prefs, setPrefs] = useState(readPreferences);
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [kind, setKind] = useState<'all' | InboxMessage['kind']>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showDetail, setShowDetail] = useState(false);
  const labels = zh ? { all: '全部', pending: '待处理', later: '稍后', done: '已处理', ignored: '忽略' } : { all: 'All', pending: 'Pending', later: 'Later', done: 'Done', ignored: 'Ignored' };
  const kinds = zh ? { all: '全部来源', direct: '私聊', mention: '群聊 @ 我' } : { all: 'All sources', direct: 'Direct', mention: 'Mention' };
  const results = messages.filter(
    (item) => (kind === 'all' || (kind === 'direct' ? item.hasDirect : item.hasMention)) && [item.sender, item.group, item.text, item.notes, item.draft].some((value) => value.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const visible = results.filter((item) => filter === 'all' || item.status === filter);
  const current = visible.find((item) => item.id === selectedId) ?? visible[0];
  const currentId = current?.id;
  useEffect(() => {
    if (currentId && currentId !== selectedId) setSelectedId(currentId);
  }, [currentId, selectedId]);
  useEffect(() => {
    if (!target || !messages.some((m) => m.id === target.id)) return;
    setQuery('');
    setKind('all');
    setFilter('all');
    setSelectedId(target.id);
    setShowDetail(true);
    clearTarget(null);
  }, [messages, target, clearTarget]);
  function open(id: string) {
    setSelectedId(id);
    setShowDetail(true);
  }
  function reset() {
    setQuery('');
    setKind('all');
    setFilter('all');
  }
  const addLabel = zh ? '添加消息' : 'Add message';
  return (
    <section className="ma-workspace" aria-label={zh ? '消息助理' : 'Message assistant'}>
      <header className="ma-header">
        <h1>{zh ? '消息助理' : 'Message assistant'}</h1>
        <Button unstyled className="ma-source" disabled={!data} onClick={() => setSettings('account')}>
          {zh ? '钉钉' : 'DingTalk'} · {data ? sourceLabel(data.state, zh) : '…'}
        </Button>
        <div className="ma-spacer" />
        {data?.settings.profile && (data.settings.mentions || data.settings.direct) && (
          <Button size="compact" disabled={data.recovery === 'running' || !client} onClick={() => setRecovering(true)}>
            {data.recovery === 'running' ? (zh ? '补收中…' : 'Syncing…') : zh ? '补收消息' : 'Catch up'}
          </Button>
        )}
        <Button size="compact" disabled={!data} onClick={() => setSettings('account')}>
          <GearSixIcon size={16} />
          {zh ? '设置' : 'Settings'}
        </Button>
        <Button size="compact" disabled={!data} variant="primary" onClick={() => setAdding(true)}>
          <PlusIcon size={16} />
          {addLabel}
        </Button>
      </header>
      {(!client || inbox.error) && (
        <div className="ma-warning" role="alert">
          {inbox.error === 'write' ? (zh ? '保存失败或有新消息，请检查会话后重试。' : 'Save failed. Check for new messages.') : zh ? '无法读取本机消息。' : 'Inbox unavailable.'}
          <Button size="compact" onClick={inbox.refresh}>
            {zh ? '刷新' : 'Refresh'}
          </Button>
        </div>
      )}
      <div className="ma-layout" data-detail={showDetail && !!current}>
        <aside className="ma-inbox" aria-label={zh ? '收件箱' : 'Inbox'}>
          <div className="ma-tools">
            <div className="ma-row">
              <label className="ma-search">
                <MagnifyingGlassIcon size={16} />
                <input type="search" aria-label={zh ? '搜索消息' : 'Search messages'} placeholder={zh ? '搜索人名、群或最新消息' : 'Search messages'} value={query} onChange={(event) => setQuery(event.target.value)} />
              </label>
              <select aria-label={zh ? '来源' : 'Source'} value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
                {(['all', 'direct', 'mention'] as const).map((key) => (
                  <option key={key} value={key}>
                    {kinds[key]}
                  </option>
                ))}
              </select>
            </div>
            <div className="ma-segments">
              {(['all', 'pending', 'later', 'done', 'ignored'] as const).map((key) => (
                <Button key={key} type="button" unstyled aria-pressed={filter === key} onClick={() => setFilter(key)}>
                  {labels[key]}
                </Button>
              ))}
            </div>
          </div>
          <div className="ma-list">
            {visible.map((item) => (
              <Button unstyled type="button" key={item.id} className="ma-item" aria-current={current === item ? 'true' : undefined} onClick={() => open(item.id)}>
                <span className="ma-avatar">{Array.from(item.sender)[0]}</span>
                <span className="ma-summary">
                  <span className="ma-row">
                    <strong>
                      {item.sender}
                      {item.count > 1 ? ' · ' + item.count : ''}
                    </strong>
                    <time>{new Date(item.createdAt).toLocaleTimeString(zh ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit' })}</time>
                  </span>
                  <span>{item.text}</span>
                  {item.analysisState === 'working' || item.analysisState === 'waiting' ? (
                    <small>{zh ? '分析中…' : 'Analyzing…'}</small>
                  ) : item.analysis ? (
                    <small>
                      {item.analysis.priority === 'important' ? (zh ? '重要 · ' : 'Important · ') : 'AI · '}
                      {item.analysis.intent}
                    </small>
                  ) : null}
                  <span className="ma-row">
                    <small>{item.group || kinds[item.kind]}</small>
                    <small data-status={item.status}>{labels[item.status]}</small>
                  </span>
                </span>
              </Button>
            ))}
            {!visible.length && (
              <div className="ma-no-results">
                <TrayIcon size={26} weight="duotone" />
                {messages.length ? (zh ? '没有匹配的消息' : 'No matches') : zh ? '收件箱为空' : 'Inbox is empty'}
                {messages.length ? (
                  <Button size="compact" className="ma-narrow-action" onClick={reset}>
                    {zh ? '清除筛选' : 'Reset filters'}
                  </Button>
                ) : (
                  <Button size="compact" className="ma-narrow-action" onClick={() => setAdding(true)}>
                    {addLabel}
                  </Button>
                )}
              </div>
            )}
          </div>
          <footer>
            {data?.state === 'reconnecting' && <div>{zh ? '实时连接恢复中，后台定期补收' : 'Stream reconnecting · Periodic catch-up'}</div>}
            {data?.lastCheck && data.recovery !== 'running' ? (
              <div role="status">
                {new Date(data.lastCheck).toLocaleTimeString(zh ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit' })} ·{' '}
                {data.recovery === 'failed'
                  ? zh
                    ? '补收失败，请检查授权'
                    : 'Retrieval failed'
                  : (zh ? '补收 ' + data.recovered + ' 条' : 'Retrieved ' + data.recovered) + (data.recovery === 'partial' ? (zh ? ' · 部分会话未能读取' : ' · Partial') : '')}
              </div>
            ) : null}
            {data?.account?.label ?? (zh ? '本机收件箱' : 'Local inbox')} · {zh ? '本机保存' : 'Local storage'}
          </footer>
        </aside>
        {current && client ? (
          <MessageDetail
            key={current.id}
            zh={zh}
            client={client}
            inbox={inbox}
            item={current}
            messages={messages}
            projects={projects}
            prefs={{ ...prefs, ...data?.ai }}
            onAnalyze={() => inbox.analyze(current)}
            onSettings={setSettings}
            onBack={() => setShowDetail(false)}
            onUpdate={(patch) => inbox.save(current, patch)}
            onSelect={(id) => {
              reset();
              open(id);
            }}
            onDelete={async () => {
              if (await inbox.remove(current)) setShowDetail(false);
            }}
            onCreateTask={onCreateTask}
          />
        ) : (
          <div className="ma-welcome">
            <div className="ma-emblem">
              <TrayIcon weight="duotone" size={38} />
            </div>
            <h2>{messages.length ? (zh ? '没有匹配的消息' : 'No matches') : zh ? '从一条消息开始' : 'Start with a message'}</h2>
            <p>
              {messages.length
                ? zh
                  ? '换个关键词或重置筛选条件。'
                  : 'Try a different search or filter.'
                : zh
                  ? '可在钉钉账号中开启实时监听，也可手动添加。来自同一人的消息会归入一个会话。'
                  : 'Enable live messages in DingTalk settings or add messages manually. Messages are grouped by sender.'}
            </p>
            <div className="ma-row">
              {messages.length ? (
                <Button onClick={reset}>{zh ? '清除筛选' : 'Reset filters'}</Button>
              ) : (
                <>
                  <Button variant="primary" onClick={() => setAdding(true)}>
                    {zh ? '粘贴消息' : 'Paste message'}
                  </Button>
                  <Button disabled={!data} onClick={() => setSettings('account')}>
                    {zh ? '钉钉账号' : 'DingTalk account'}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
      {recovering && client && data && (
        <FormDialog
          zh={zh}
          title={zh ? '补收最近 30 分钟的消息？' : 'Retrieve the last 30 minutes?'}
          busy={false}
          submitLabel={zh ? '补收' : 'Retrieve'}
          onClose={() => setRecovering(false)}
          onSubmit={async (event) => {
            event.preventDefault();
            await inbox.recover();
            setRecovering(false);
          }}
        >
          <p>
            {data.account?.label} · {[data.settings.direct && (zh ? '私聊' : 'Direct'), data.settings.mentions && (zh ? '群聊 @ 我' : 'Mentions')].filter(Boolean).join(' / ')}
          </p>
          <p>{zh ? '按当前范围查找并保存到本机。已有消息会跳过，不改变监听开关。' : 'Retrieve matching messages into this inbox. Duplicates are skipped. The live subscription setting will not change.'}</p>
        </FormDialog>
      )}
      {adding && (
        <AddMessage
          zh={zh}
          onClose={() => setAdding(false)}
          onAdd={async (item) => {
            const id = await inbox.add(item);
            if (!id) return false;
            reset();
            open(id);
            setAdding(false);
            return true;
          }}
        />
      )}
      {settings && (
        <MessageAssistantSettings
          zh={zh}
          client={client}
          first={settings}
          source={data}
          initial={{ ...prefs, ...data?.settings, ...data?.ai }}
          onClose={() => setSettings(null)}
          onSave={async (next) => {
            const { profile, listening, direct, mentions, mentionAll, skipBots } = next;
            const { automatic, model, style, instruction, mergeSeconds, alerts, hideContent, quiet, quietFrom, quietTo, linkThreads, sourceCode, knowledge, learnStyle } = next;
            await inbox.configure({
              profile,
              listening,
              direct,
              mentions,
              mentionAll,
              skipBots,
              ai: { automatic, model, style, instruction, mergeSeconds, alerts, hideContent, quiet, quietFrom, quietTo, linkThreads, sourceCode, knowledge, learnStyle },
            });
            setPrefs(next);
            setSettings(null);
          }}
        />
      )}
    </section>
  );
}

function MessageDetail({
  inbox,
  client,
  item,
  zh,
  projects,
  messages,
  prefs,
  onCreateTask,
  onSelect,
  onUpdate,
  onDelete,
  onBack,
  onSettings,
  onAnalyze,
}: Pick<Props, 'zh' | 'projects' | 'onCreateTask'> & {
  inbox: InboxController;
  messages: InboxMessage[];
  client: MessageAssistantApiClient;
  item: InboxMessage;
  prefs: ReturnType<typeof readPreferences>;
  onSelect(id: string): void;
  onUpdate(patch: Partial<MessageEdits>): void;
  onDelete(): Promise<void>;
  onBack(): void;
  onSettings(section: SettingsSection): void;
  onAnalyze(): Promise<void>;
}) {
  const busy = item.analysisState === 'waiting' || item.analysisState === 'working';
  const result = item.analysis;
  const [panel, setPanel] = useState<'analysis' | 'related'>('analysis');
  const [dialog, setDialog] = useState<'prompt' | 'delete' | null>(null);
  const [request, setRequest] = useState('');
  const [feedback, setFeedback] = useState('');
  const linked = messages.filter((other) => item.relatedIds.includes(other.id));
  const projectId = projects.some((project) => project.id === item.projectId) ? item.projectId : '';
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback(zh ? '已复制' : 'Copied');
      setDialog(null);
    } catch {
      setFeedback(zh ? '复制失败，请手动选择文本复制。' : 'Copy failed. Select and copy the text manually.');
    }
  }
  const clear = () => {
    setDialog(null);
    setFeedback('');
  };

  return (
    <article className="ma-detail">
      <header className="ma-row">
        <Button className="ma-back" aria-label={zh ? '返回收件箱' : 'Back to inbox'} size="compact" onClick={onBack}>
          <ArrowLeftIcon />
        </Button>
        <div className="ma-from">
          <h2>{item.sender}</h2>
          <small>
            {item.origin === 'manual' ? (zh ? '手动添加' : 'Manual') : zh ? '钉钉' : 'DingTalk'} · {item.count}
            {zh ? ' 条消息' : ' messages'}
          </small>
        </div>
        <div className="ma-spacer" />
        <Button size="compact" onClick={() => onCreateTask({ ...item, projectId })}>
          {zh ? '转为任务' : 'Create task'}
        </Button>
        <Button
          size="compact"
          onClick={() => {
            setFeedback('');
            setDialog('delete');
          }}
        >
          {zh ? '移除' : 'Remove'}
        </Button>
      </header>
      <div className="ma-scroll">
        <MessageTimeline item={item} client={client} zh={zh} />
        <div className="ma-row ma-tabs">
          <Button unstyled aria-pressed={panel === 'analysis'} onClick={() => setPanel('analysis')}>
            <SparkleIcon size={16} />
            {zh ? '分析与建议' : 'Analysis'}
          </Button>
          <Button unstyled aria-pressed={panel === 'related'} onClick={() => setPanel('related')}>
            {zh ? '关联资料' : 'Context'} · {linked.length + (projectId ? 1 : 0) + (item.libraryId ? 1 : 0)}
          </Button>
        </div>
        {panel === 'analysis' ? (
          <>
            <div className="ma-analysis">
              <div className="ma-row ma-wrap">
                <strong>{zh ? 'AI 分析' : 'AI analysis'}</strong>
                {result && <small>{result.priority === 'important' ? (zh ? '重要' : 'Important') : result.priority === 'ignore' ? (zh ? '无需回复' : 'No reply needed') : zh ? '一般' : 'Normal'}</small>}
                <div className="ma-spacer" />
                {prefs.model ? (
                  <Button size="compact" disabled={busy} onClick={onAnalyze}>
                    {busy ? (item.analysisState === 'waiting' ? (zh ? '等待合并…' : 'Waiting…') : zh ? '分析中…' : 'Analyzing…') : result ? (zh ? '重新生成' : 'Regenerate') : zh ? '分析并拟回复' : 'Analyze and draft'}
                  </Button>
                ) : (
                  <Button size="compact" onClick={() => onSettings('reply')}>
                    {zh ? '选择分析模型' : 'Choose a model'}
                  </Button>
                )}
              </div>
              {item.analysisState === 'failed' && <p role="alert">{zh ? '本次分析失败，请检查模型连接后重试。原有建议和草稿已保留。' : 'Analysis failed. Check your model and retry. Existing content was kept.'}</p>}
              {result ? (
                <>
                  <p>{result.intent}</p>
                  {result.verify && (
                    <p className="ma-hint">
                      {zh ? '待确认 · ' : 'Check · '}
                      {result.verify}
                    </p>
                  )}
                  {result.reply && (
                    <>
                      <strong>{zh ? '建议回复' : 'Suggested reply'}</strong>
                      <blockquote>{result.reply}</blockquote>
                      <div className="ma-row ma-wrap">
                        <Button size="compact" onClick={() => copy(result.reply)}>
                          {zh ? '复制建议' : 'Copy suggestion'}
                        </Button>
                        <Button
                          size="compact"
                          disabled={item.draft === result.reply || item.draft.endsWith('\n' + result.reply) || item.draft.length + result.reply.length + Number(!!item.draft) > 64000}
                          onClick={() => onUpdate({ draft: [item.draft, result.reply].filter(Boolean).join('\n') })}
                        >
                          {item.draft ? (zh ? '追加到草稿' : 'Append to draft') : zh ? '采用建议' : 'Use suggestion'}
                        </Button>
                      </div>
                    </>
                  )}
                  {result.sources?.length ? (
                    <details className="ma-evidence">
                      <summary>
                        {zh ? '本次参考资料' : 'Sources used'} · {result.sources.length}
                      </summary>
                      {result.sources.map((label, index) => (
                        <small key={index}>{label}</small>
                      ))}
                    </details>
                  ) : null}
                  <small>{result.model}</small>
                </>
              ) : (
                <p className="ma-hint">{zh ? '手动分析会将当前来源的来信、已开启的关联资料、备注和草稿发送给所选模型。' : 'Manual analysis includes messages, enabled context, notes and draft.'}</p>
              )}
              {result && <p className="ma-hint">{zh ? '重新生成会将当前备注和草稿一并发送给所选模型。' : 'Regeneration includes your notes and draft.'}</p>}
            </div>
            <textarea
              aria-label={zh ? '补充背景或追问' : 'Context or follow-up'}
              rows={3}
              placeholder={zh ? '补充背景、待确认事项，或写下追问…' : 'Add context or a follow-up…'}
              value={item.notes}
              maxLength={64000}
              onChange={(event) => onUpdate({ notes: event.target.value })}
            />
            <div className="ma-row ma-wrap">
              <Button
                size="compact"
                onClick={() => {
                  setRequest(buildReplyRequest(item, prefs, zh));
                  setFeedback('');
                  setDialog('prompt');
                }}
              >
                {zh ? '生成回复提示词' : 'Build reply prompt'}
              </Button>
              {item.draft.trim() && (
                <Button
                  size="compact"
                  onClick={() => {
                    setRequest([buildReplyRequest(item, prefs, zh), zh ? '请根据上述要求改写以下草稿。' : 'Rewrite this draft using the instructions above.', item.draft].join('\n\n'));
                    setFeedback('');
                    setDialog('prompt');
                  }}
                >
                  {zh ? '改写草稿提示词' : 'Rewrite prompt'}
                </Button>
              )}
              <Button size="compact" onClick={() => onSettings('reply')}>
                {zh ? '模型与风格' : 'Model & style'}
              </Button>
            </div>
          </>
        ) : (
          <>
            <label className="ma-option">
              {zh ? '关联项目' : 'Project'}
              <select value={projectId} onChange={(event) => onUpdate({ projectId: event.target.value })}>
                <option value="">{zh ? '未关联' : 'None'}</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="ma-row ma-wrap">
              <select disabled={item.relatedIds.length >= 5} aria-label={zh ? '添加关联消息' : 'Link message'} value="" onChange={(event) => onUpdate({ relatedIds: [...item.relatedIds, event.target.value] })}>
                <option value="" disabled>
                  {zh ? '添加关联消息' : 'Link message'}
                </option>
                {messages
                  .filter((other) => other.id !== item.id && !item.relatedIds.includes(other.id))
                  .map((other) => (
                    <option value={other.id} key={other.id}>
                      {other.sender} · {other.text.slice(0, 30)}
                    </option>
                  ))}
              </select>
              <Button size="compact" onClick={() => onSettings('sources')}>
                {zh ? '管理资料来源' : 'Manage sources'}
              </Button>
            </div>
            <p className="ma-hint">{zh ? '开启跨会话关联后使用前 5 个关联会话各自最新的一条来信，不含草稿或备注。' : 'When enabled, uses the latest incoming message from each of the first five links. Drafts and notes stay private.'}</p>
            {linked.map((other) => (
              <div key={other.id} className="ma-row ma-link">
                <Button unstyled onClick={() => onSelect(other.id)}>
                  {other.sender} · {other.text}
                </Button>
                <Button size="compact" onClick={() => onUpdate({ relatedIds: item.relatedIds.filter((id) => id !== other.id) })}>
                  {zh ? '解除' : 'Unlink'}
                </Button>
              </div>
            ))}
            <MessageSources {...{ zh, item, client, inbox, onUpdate }} />
          </>
        )}
        <div className="ma-composer">
          <strong>{zh ? '回复草稿' : 'Reply draft'}</strong>
          <textarea
            rows={4}
            aria-label={zh ? '回复草稿' : 'Reply draft'}
            placeholder={zh ? '在这里写回复，或粘贴 AI 建议…' : 'Write a reply or paste a suggestion…'}
            maxLength={64000}
            value={item.draft}
            onChange={(event) => {
              setFeedback('');
              onUpdate({ draft: event.target.value });
            }}
          />
          <div className="ma-row ma-wrap">
            <small role="status">{!dialog && feedback}</small>
            <div className="ma-spacer" />
            <MessageReplyActions key={item.sequence} {...{ zh, item, inbox, client }} />
            <Button size="compact" disabled={!item.draft.trim()} onClick={() => copy(item.draft)}>
              {zh ? '复制回复' : 'Copy reply'}
            </Button>
          </div>
        </div>
      </div>
      <footer className="ma-row ma-wrap">
        {item.status !== 'ignored' && (
          <Button size="compact" onClick={() => onUpdate({ status: 'ignored' })}>
            {zh ? '忽略' : 'Ignore'}
          </Button>
        )}
        {item.status !== 'later' && (
          <Button size="compact" onClick={() => onUpdate({ status: 'later' })}>
            {zh ? '稍后处理' : 'Later'}
          </Button>
        )}
        <div className="ma-spacer" />
        {item.status !== 'pending' && (
          <Button size="compact" onClick={() => onUpdate({ status: 'pending' })}>
            {zh ? '恢复待处理' : 'Reopen'}
          </Button>
        )}
        {item.status !== 'done' && (
          <Button size="compact" onClick={() => onUpdate({ status: 'done' })}>
            {zh ? '标为已处理' : 'Mark done'}
          </Button>
        )}
      </footer>
      {dialog === 'delete' ? (
        <FormDialog
          zh={zh}
          title={zh ? '移除整个会话？' : 'Remove this conversation?'}
          busy={false}
          danger
          description={zh ? '将清除本机会话中的全部消息、草稿和关联，不影响钉钉原消息。' : 'The draft and links will also be removed. DingTalk is unaffected.'}
          submitLabel={zh ? '移除' : 'Remove'}
          onClose={clear}
          onSubmit={(event) => {
            event.preventDefault();
            clear();
            return onDelete();
          }}
        />
      ) : dialog ? (
        <FormDialog
          className="ma-dialog"
          zh={zh}
          title={zh ? '回复提示词' : 'Reply prompt'}
          busy={false}
          submitLabel={zh ? '复制' : 'Copy'}
          submitDisabled={!request.trim()}
          onClose={clear}
          onSubmit={(event) => {
            event.preventDefault();
            return copy(request);
          }}
        >
          <p>{zh ? '可编辑后复制，不会自动提交给模型。' : 'Edit before copying. No model request will be sent.'}</p>
          <label>
            {zh ? '检查内容' : 'Review content'}
            <textarea rows={9} value={request} onChange={(event) => setRequest(event.target.value)} />
          </label>
          <div role="status">{feedback}</div>
        </FormDialog>
      ) : null}
    </article>
  );
}
