import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { ContactSearchResult, DingTalkContact } from '@astra/shared';

const exec = promisify(execFile);

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('钉钉响应格式无效');
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 按姓名/花名搜索钉钉通讯录，返回当前登录用户视角下带真实 openDingTalkId 的候选人。
 * 多人同名时不做默认选择，交由界面让用户逐一确认。
 */
export async function searchDingTalkContacts(cli: string, profile: string, query: string, signal?: AbortSignal): Promise<ContactSearchResult> {
  const { stdout } = await exec(
    cli,
    ['--profile', profile, 'contact', 'user', 'search', '--query', query, '--format', 'json'],
    { signal, timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, cwd: homedir() },
  );
  const response = record(JSON.parse(stdout) as unknown);
  if (response.success !== true || !Array.isArray(response.result)) throw new Error('联系人搜索结果无效');
  const items: DingTalkContact[] = response.result.flatMap((value) => {
    const row = record(value);
    const openDingTalkId = text(row.openDingTalkId);
    // 只保留真实可达的收件人身份：伪身份或无身份的候选不能用于发送。
    if (!openDingTalkId || openDingTalkId.startsWith('direct:')) return [];
    const name = text(row.name) || text(row.nick);
    if (!name) return [];
    const contact: DingTalkContact = { name, userId: text(row.userId), openDingTalkId };
    const nick = text(row.nick);
    const title = text(row.title);
    if (nick) contact.nick = nick;
    if (title) contact.title = title;
    return [contact];
  });
  return { items };
}
