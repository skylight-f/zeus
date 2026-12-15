import { taskAttachmentLimit, type MessageEntry } from '@astra/shared';
import type { TaskAttachmentCandidate, TaskResourcePayload } from '../../task/taskAttachments.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';

export type MessageTaskDraft = { title: string; description: string; attachments: TaskAttachmentCandidate[] };
export type SaveMessageImages = (images: TaskResourcePayload[]) => Promise<TaskAttachmentCandidate[]>;

export function messageDeliveryLabels(zh: boolean) {
  return zh ? { sending: '发送中…', unknown: '投递待核实', sent: '已发送', local: '仅本机' } : { sending: 'Sending…', unknown: 'Unverified', sent: 'Sent', local: 'Local only' };
}

/** 只读取选中消息的图片。用附件名对应原文中的位置，部分导入失败时也不会错配。 */
export async function buildMessageTaskDraft(entries: MessageEntry[], zh: boolean, client: MessageAssistantApiClient, id: string, saveImages: SaveMessageImages, signal: AbortSignal): Promise<MessageTaskDraft> {
  const images: TaskResourcePayload[] = [];
  const names: string[] = [];
  for (const entry of entries) {
    for (let index = 0; index < (entry.imageParts?.length ?? 0) - 1; index++) {
      signal.throwIfAborted();
      const number = names.push('');
      if (number > taskAttachmentLimit) continue;
      try {
        const { dataUrl } = await client.loadMessageImage(id, entry.sequence, index, signal);
        const match = /^data:image\/(\w+);base64,/.exec(dataUrl);
        if (!match) continue;
        const name = `message-${number}.${match[1]}`;
        const binary = atob(dataUrl.slice(match[0].length));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        images.push({ name, kind: 'image', type: 'image/' + match[1], data: bytes.buffer });
        names[number - 1] = name;
      } catch {
        signal.throwIfAborted();
      }
    }
  }
  signal.throwIfAborted();
  const attachments = images.length ? await saveImages(images) : [];
  const saved = new Set(attachments.map((attachment) => attachment.name));
  let nextImage = 0;
  const date = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const labels = messageDeliveryLabels(zh);
  const description = entries
    .map((entry) => {
      const from = entry.delivery ? (zh ? '我' : 'Me') : entry.sender;
      const direct = entry.delivery ? (zh ? `与${entry.sender}私聊` : `Chat with ${entry.sender}`) : zh ? '私聊' : 'Direct';
      const source = entry.group || direct;
      const header = [date.format(entry.createdAt), source, from, entry.delivery && labels[entry.delivery]].filter(Boolean).join(' · ');
      const text =
        entry.imageParts
          ?.map((part, index) => {
            if (!index) return part;
            const name = names[nextImage++]!;
            return (saved.has(name) ? `[${name}]` : zh ? '[图片未附加]' : '[Image not attached]') + part;
          })
          .join('') ?? entry.text;
      return header + '\n' + text;
    })
    .join('\n\n');
  const firstLine = entries
    .map((entry) => (entry.imageParts?.join(' ') ?? entry.text).trim())
    .find(Boolean)
    ?.split(/\r?\n/)[0];
  const title = firstLine ? Array.from(firstLine).slice(0, 60).join('') : zh ? '图片消息' : 'Image message';
  return { title, description, attachments };
}
