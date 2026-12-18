import { useCallback, useEffect, useRef, useState } from 'react';
import type { MessageAiSettings, MessageInbox, MessageDraftImage, MessageEdits, MessageInput, MessageThread, MessageSourceSettings, DingTalkContact } from '@astra/shared';
import type { WorkspacePageProps } from '../workspace/workspaceContracts.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';

export type InboxController = ReturnType<typeof useMessageInbox>;

export function useMessageInbox(client: MessageAssistantApiClient | null, subscribe: WorkspacePageProps['onSubscribeRealtimeEvents'], visible: boolean) {
  const [data, setData] = useState<MessageInbox | null>(null);
  const [error, setError] = useState<'load' | 'write' | null>(null);
  const revision = useRef(0);
  const showing = useRef(visible);
  useEffect(() => {
    showing.current = visible;
  }, [visible]);
  const savedRevision = useRef(0);
  const edits = useRef(new Map<string, Partial<MessageEdits>>());
  const pending = useRef(Promise.resolve());
  const refresh = useCallback(async () => {
    if (!client) return;
    const token = ++revision.current;
    const atSave = savedRevision.current;
    try {
      const next: MessageInbox = showing.current ? await client.loadMessageInbox() : { ...(await client.loadMessageSource()), libraries: [], threads: [] };
      if (token !== revision.current) return;
      // 列表请求在编辑回执之前发出时，保留刚保存的草稿，不能让旧快照覆盖输入。
      const dirty = new Map(edits.current);
      const stale = atSave !== savedRevision.current;
      setData((prev) => {
        const existing = stale ? new Map(prev?.threads.map((thread) => [thread.id, thread])) : null;
        return {
          ...next,
          threads: next.threads.map((item) => {
            const recent = existing?.get(item.id);
            return { ...item, ...(recent ? { draft: recent.draft, notes: recent.notes, replyModel: recent.replyModel, replyStyle: recent.replyStyle } : {}), ...dirty.get(item.id) };
          }),
        };
      });
      setError((prev) => (prev === 'load' ? null : prev));
    } catch {
      if (token === revision.current) setError('load');
    }
  }, [client]);

  useEffect(() => {
    void refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 80);
    };
    const unsubscribe = subscribe?.(
      (event) => {
        if (event.type === 'message-assistant.changed') schedule();
      },
      (state) => {
        if (state === 'connected') schedule();
      },
    );
    window.addEventListener('focus', schedule);
    return () => {
      revision.current++;
      clearTimeout(timer);
      unsubscribe?.();
      window.removeEventListener('focus', schedule);
    };
  }, [refresh, subscribe, visible]);

  // 同一字段在请求进行期间的多次输入合并为最后的内容。服务端只接受局部修改。
  function save(item: MessageThread, patch: Partial<MessageEdits>) {
    if (!data || !client) return;
    const { id, lastSequence } = item;
    const profile = data.settings.profile;
    edits.current.set(id, { ...edits.current.get(id), ...patch });
    setData((prev) => prev && { ...prev, threads: prev.threads.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
    pending.current = pending.current.then(async () => {
      const delta = edits.current.get(id);
      if (!delta) return;
      try {
        await client.editMessageThread(id, profile, lastSequence, delta);
        savedRevision.current++;
        if (edits.current.get(id) === delta) edits.current.delete(id);
        setError(null);
        if (delta.status !== undefined || delta.replyModel !== undefined || delta.replyStyle !== undefined) await refresh();
      } catch {
        // 发送失败的草稿留在编辑器，状态冲突则重新读取，避免误覆盖新消息。
        if (edits.current.get(id) === delta) {
          edits.current.delete(id);
          if (delta.notes !== undefined || delta.draft !== undefined) edits.current.set(id, { notes: delta.notes ?? item.notes, draft: delta.draft ?? item.draft });
        }
        setError('write');
        await refresh();
      }
    });
  }
  async function remove(item: MessageThread) {
    if (!data || !client) return false;
    await pending.current;
    try {
      await client.editMessageThread(item.id, data.settings.profile, item.lastSequence, null);
      edits.current.delete(item.id);
      setError(null);
      await refresh();
      return true;
    } catch {
      setError('write');
      await refresh();
      return false;
    }
  }
  async function add(item: MessageInput & { id: string }) {
    if (!data || !client) return null;
    try {
      const { id } = await client.addInboxMessage({ ...item, profile: data.settings.profile });
      setError(null);
      await refresh();
      return id;
    } catch {
      setError('write');
      return null;
    }
  }
  async function startChat(contact: DingTalkContact, draft: string) {
    if (!data || !client) return null;
    await pending.current;
    try {
      const { id } = await client.createOutboundThread(data.settings.profile, contact, draft);
      setError(null);
      await refresh();
      return id;
    } catch {
      setError('write');
      return null;
    }
  }
  async function analyze(item: MessageThread, silent = false, quotedSequence: number | null = null) {
    if (!client || !data) return;
    await pending.current;
    if (edits.current.has(item.id)) {
      if (!silent) setError('write');
      return;
    }
    try {
      await client.analyzeMessageThread(item.id, data.settings.profile, item.lastSequence, quotedSequence);
      setError(null);
    } catch {
      if (!silent) setError('write');
    }
    await refresh();
  }
  async function setPriority(item: MessageThread, sequence: number, priority: NonNullable<MessageThread['analysis']>['priority']) {
    if (!client || !data) return;
    await pending.current;
    try {
      await client.setMessagePriority(item.id, data.settings.profile, sequence, priority);
      setError(null);
    } catch {
      setError('write');
    }
    await refresh();
  }
  async function configure(input: MessageSourceSettings & { ai: MessageAiSettings }) {
    if (!client) throw new Error('消息服务未连接');
    await pending.current;
    const source = await client.configureMessageSource(input);
    revision.current++;
    setData((prev) => ({ ...source, libraries: prev?.libraries ?? [], threads: prev?.settings.profile === source.settings.profile ? prev.threads : [] }));
    setError(null);
    await refresh();
  }
  async function recover() {
    if (!data || !client) return;
    try {
      await client.recoverMessages(data.settings.profile);
      setError(null);
    } catch {
      setError('load');
    }
    await refresh();
  }
  const flush = useCallback(async (id: string) => {
    await pending.current;
    if (edits.current.has(id)) throw new Error('请先保存草稿');
  }, []);
  async function addImages(item: MessageThread, images: Array<{ name: string; base64: string }>): Promise<MessageDraftImage[]> {
    if (!data || !client) throw new Error('消息服务未连接');
    await pending.current;
    const result = await client.addDraftImages(item.id, data.settings.profile, images);
    setData((prev) => prev && { ...prev, threads: prev.threads.map((thread) => (thread.id === item.id ? { ...thread, draftImages: result.images } : thread)) });
    await refresh();
    return result.images;
  }
  // 发送成功后服务端已清空该草稿；本地立即同步清空，避免刷新往返期间输入框残留已发送内容。
  function clearSentDraft(id: string, sentDraft: string) {
    const pendingEdit = edits.current.get(id);
    if (pendingEdit && pendingEdit.draft === sentDraft) {
      const rest = { ...pendingEdit };
      delete rest.draft;
      if (Object.keys(rest).length) edits.current.set(id, rest);
      else edits.current.delete(id);
    }
    setData(
      (prev) =>
        prev && {
          ...prev,
          threads: prev.threads.map((thread) => (thread.id === id && thread.draft === sentDraft ? { ...thread, draft: '', draftImages: [] } : thread)),
        },
    );
  }
  async function removeImage(item: MessageThread, imageId: string): Promise<MessageDraftImage[]> {
    if (!data || !client) throw new Error('消息服务未连接');
    const result = await client.removeDraftImage(item.id, data.settings.profile, imageId);
    setData((prev) => prev && { ...prev, threads: prev.threads.map((thread) => (thread.id === item.id ? { ...thread, draftImages: result.images } : thread)) });
    await refresh();
    return result.images;
  }
  return { flush, clearSentDraft, data, error, analyze, save, remove, refresh, add, startChat, configure, recover, addImages, removeImage, setPriority };
}
