import { useEffect, useRef, useState } from 'react';
import type { DingTalkContact } from '@astra/shared';
import { FormDialog } from '../../ui/FormDialog.js';
import { Button } from '../../ui/Button.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import type { AppShellSettings } from '../settings/settingsContracts.js';
import { ContactDirectory } from './ContactDirectory.js';
import { MessageAvatar } from './MessageAvatar.js';

type Props = {
  zh: boolean;
  client: MessageAssistantApiClient;
  profile: string;
  appearance: AppShellSettings['appearance'];
  /** 传入时进入「转到私聊回复」模式：按群消息解析默认收件人，并预填草稿。 */
  source?: { threadId: string; sequence: number; sender: string } | null;
  initialDraft?: string;
  onClose(): void;
  onStart(contact: DingTalkContact, draft: string): Promise<boolean>;
};

/** 搜索钉钉通讯录并选定唯一收件人；同名候选不自动选择，必须由用户点选。 */
export function StartConversation({ zh, client, profile, appearance, source, initialDraft, onClose, onStart }: Props) {
  const [query, setQuery] = useState(source?.sender ?? '');
  const [items, setItems] = useState<DingTalkContact[]>([]);
  const [selected, setSelected] = useState<DingTalkContact | null>(null);
  const [draft, setDraft] = useState(initialDraft ?? '');
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState(false);
  const [resolveFailed, setResolveFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const touched = useRef(false);

  useEffect(() => {
    abort.current?.abort();
    const term = query.trim();
    setItems([]);
    setSelected(null);
    setError(false);
    if (!term) {
      setSearching(false);
      setSearched(false);
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setSearching(true);
    setSearched(false);
    const timer = setTimeout(() => {
      client
        .searchMessageContacts(term, profile, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return;
          setItems(result.items);
          setSearched(true);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setError(true);
          setSearched(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, client, profile]);

  // 私聊回复模式：按群来信序号解析真实发件人身份作为默认收件人。
  // 用独立 controller，避免与通讯录搜索共用 abort 而互相取消；用户一旦改选就不再覆盖。
  const sourceThreadId = source?.threadId;
  const sourceSequence = source?.sequence;
  useEffect(() => {
    if (!sourceThreadId || !sourceSequence) return;
    const controller = new AbortController();
    setResolveFailed(false);
    client
      .resolveMessageRecipient(sourceThreadId, profile, sourceSequence, controller.signal)
      .then((contact) => {
        if (controller.signal.aborted || touched.current || !contact) {
          if (!controller.signal.aborted && !contact) setResolveFailed(true);
          return;
        }
        setSelected(contact);
      })
      .catch(() => {
        if (!controller.signal.aborted) setResolveFailed(true);
      });
    return () => controller.abort();
  }, [sourceThreadId, sourceSequence, profile, client]);

  const privateMode = Boolean(source);
  return (
    <FormDialog
      className="ma-dialog ma-start-dialog"
      zh={zh}
      title={privateMode ? (zh ? '转到私聊回复' : 'Reply privately') : zh ? '发起会话' : 'Start a chat'}
      description={
        privateMode
          ? zh
            ? '默认发给群里这条消息的发送人，也可搜索或从通讯录改选其他联系人。'
            : 'Defaults to the sender of this group message. Search or browse the directory to pick another contact.'
          : zh
            ? '搜索钉钉联系人，或从钉钉通讯录中选择对方发起私聊。'
            : 'Search DingTalk contacts or choose someone from the directory to start a direct chat.'
      }
      busy={busy}
      submitLabel={zh ? '建立会话' : 'Start chat'}
      submitDisabled={!selected || !draft.trim()}
      onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        if (!selected || !draft.trim()) return;
        setBusy(true);
        try {
          await onStart(selected, draft.trim());
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        {zh ? '搜索钉钉联系人' : 'Search contacts'}
        <input
          type="search"
          autoFocus
          maxLength={80}
          placeholder={zh ? '输入姓名或花名' : 'Name or nickname'}
          value={query}
          onChange={(event) => {
            touched.current = true;
            setQuery(event.target.value);
          }}
        />
      </label>
      {!query.trim() && (
        <ContactDirectory
          zh={zh}
          client={client}
          profile={profile}
          appearance={appearance}
          selected={selected}
          onSelect={(contact) => {
            touched.current = true;
            setSelected(contact);
          }}
        />
      )}
      {query.trim() && (
        <div className="ma-contact-list" role="listbox" aria-label={zh ? '联系人结果' : 'Contacts'}>
          {searching && <p className="ma-contact-empty">{zh ? '搜索中…' : 'Searching…'}</p>}
          {error && (
            <p className="ma-contact-empty" role="alert">
              {zh ? '无法搜索钉钉通讯录，请稍后重试。' : 'Contact search unavailable. Try again.'}
            </p>
          )}
          {!searching && !error && searched && !items.length && <p className="ma-contact-empty">{zh ? '未找到联系人' : 'No contacts found'}</p>}
          {items.map((item) => (
            <Button
              unstyled
              type="button"
              role="option"
              aria-selected={selected?.openDingTalkId === item.openDingTalkId}
              data-selected={selected?.openDingTalkId === item.openDingTalkId ? 'true' : undefined}
              key={item.openDingTalkId}
              className="ma-contact-item"
              onClick={() => {
                touched.current = true;
                setSelected(item);
              }}
            >
              <MessageAvatar name={item.name} />
              <span className="ma-contact-meta">
                <strong>
                  {item.name}
                  {item.nick && item.nick !== item.name ? ` · ${item.nick}` : ''}
                </strong>
                <small>{[item.title, item.userId].filter(Boolean).join(' · ')}</small>
              </span>
            </Button>
          ))}
        </div>
      )}
      {privateMode && resolveFailed && !selected && (
        <p className="ma-hint" role="status">
          {zh ? '未能识别这条群消息的发送人，请搜索选择联系人。' : 'Could not identify this group message sender. Search for a contact.'}
        </p>
      )}
      {selected && (
        <div className="ma-start-note">
          <p>{zh ? `将向 ${selected.name} 发起私聊。` : `Start a direct chat with ${selected.name}.`}</p>
          <label>
            {zh ? '首条消息' : 'First message'}
            <textarea rows={4} maxLength={16000} placeholder={zh ? '输入要发送的内容…' : 'Type your message…'} value={draft} onChange={(event) => setDraft(event.target.value)} />
          </label>
          <p className="ma-hint">{zh ? '建立后进入会话，首条消息已填入输入框，点击发送即可发出。' : 'The chat opens with your first message in the input box. Press Send to deliver it.'}</p>
        </div>
      )}
    </FormDialog>
  );
}
