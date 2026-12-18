import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { ContactSearchResult, DingTalkContact, DingTalkContactPage, DingTalkDepartment, DingTalkDepartmentMember } from '@astra/shared';

const exec = promisify(execFile);

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('钉钉响应格式无效');
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function runCli(cli: string, args: string[], signal?: AbortSignal, maxBuffer = 4 * 1024 * 1024) {
  return exec(cli, args, { signal, timeout: 15_000, maxBuffer, windowsHide: true, cwd: homedir() });
}

/**
 * 开放钉钉号是否解析为通讯录里的真实人。机器人/系统通知通常只返回 `{"success":true}`，
 * 没有可反查的 user_id；真人才带 `user_id`。兼容个别版本把结果放在 `result[].userId`。
 */
export async function isDingTalkRealContact(cli: string, profile: string, openDingTalkId: string, signal?: AbortSignal): Promise<boolean> {
  if (!openDingTalkId) return false;
  const { stdout } = await runCli(cli, ['--profile', profile, 'contact', 'user', 'get-by-open-dingtalk-id', '--id', openDingTalkId, '--format', 'json'], signal);
  const parsed = JSON.parse(stdout) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const response = parsed as Record<string, unknown>;
  if (response.success !== true) return false;
  if (text(response.user_id) || text(response.userId)) return true;
  if (Array.isArray(response.result)) {
    return response.result.some((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
      const item = row as Record<string, unknown>;
      return Boolean(text(item.user_id) || text(item.userId));
    });
  }
  return false;
}

/** 解析搜索结果里的单个用户；只保留真实可达的收件人身份。 */
function parseContact(value: unknown): DingTalkContact | null {
  const row = record(value);
  const openDingTalkId = text(row.openDingTalkId);
  // 伪身份或无身份的候选不能用于发送。
  if (!openDingTalkId || openDingTalkId.startsWith('direct:')) return null;
  const name = text(row.name) || text(row.nick);
  if (!name) return null;
  const contact: DingTalkContact = { name, userId: text(row.userId), openDingTalkId };
  const nick = text(row.nick);
  const title = text(row.title);
  if (nick) contact.nick = nick;
  if (title) contact.title = title;
  return contact;
}

/**
 * 按姓名/花名搜索钉钉通讯录，返回当前登录用户视角下带真实 openDingTalkId 的候选人。
 * 多人同名时不做默认选择，交由界面让用户逐一确认。
 */
export async function searchDingTalkContacts(cli: string, profile: string, query: string, signal?: AbortSignal): Promise<ContactSearchResult> {
  const { stdout } = await runCli(cli, ['--profile', profile, 'contact', 'user', 'search', '--query', query, '--format', 'json'], signal);
  const response = record(JSON.parse(stdout) as unknown);
  if (response.success !== true || !Array.isArray(response.result)) throw new Error('联系人搜索结果无效');
  const items = response.result.flatMap((value) => {
    const contact = parseContact(value);
    return contact ? [contact] : [];
  });
  return { items };
}

/** 分页读取当前登录用户的好友列表。好友条目自带真实 openDingTalkId，可直接发起私聊。 */
export async function listDingTalkFriends(cli: string, profile: string, cursor?: string, signal?: AbortSignal): Promise<DingTalkContactPage> {
  const args = ['--profile', profile, 'contact', '+friend-list', '--size', '100', ...(cursor ? ['--cursor', cursor] : []), '--format', 'json'];
  const { stdout } = await runCli(cli, args, signal, 8 * 1024 * 1024);
  const response = record(JSON.parse(stdout) as unknown);
  const data = record(response.data);
  if (!Array.isArray(data.friends)) throw new Error('好友列表响应无效');
  const seen = new Set<string>();
  const items: DingTalkContact[] = [];
  for (const value of data.friends) {
    const row = record(value);
    const openDingTalkId = text(row.openDingTalkId);
    if (!openDingTalkId || openDingTalkId.startsWith('direct:') || seen.has(openDingTalkId)) continue;
    const nick = text(row.nick) || text(row.name);
    if (!nick) continue;
    seen.add(openDingTalkId);
    items.push({ name: nick, nick, userId: text(row.userId), openDingTalkId });
  }
  const rawCursor = data.cursor;
  const nextCursor = data.hasMore === true && typeof rawCursor === 'number' ? String(rawCursor) : undefined;
  return nextCursor ? { items, nextCursor } : { items };
}

/** 列出指定部门的直属子部门；根部门 ID 为 1。 */
export async function listDingTalkDepartments(cli: string, profile: string, parentId: string, signal?: AbortSignal): Promise<{ items: DingTalkDepartment[] }> {
  const { stdout } = await runCli(cli, ['--profile', profile, 'contact', 'dept', 'list-children', '--dept', parentId, '--format', 'json'], signal);
  const response = record(JSON.parse(stdout) as unknown);
  const raw = Array.isArray(response.result) ? response.result : Array.isArray(response.data) ? response.data : null;
  if (!raw) throw new Error('部门列表响应无效');
  const seen = new Set<string>();
  const items: DingTalkDepartment[] = [];
  for (const value of raw) {
    const row = record(value);
    const deptId = row.deptId === undefined || row.deptId === null ? '' : String(row.deptId).trim();
    const name = text(row.deptName) || text(row.name);
    if (!/^\d{1,20}$/.test(deptId) || !name || seen.has(deptId)) continue;
    seen.add(deptId);
    items.push({ deptId, name });
  }
  return { items };
}

/** 列出指定部门的直属成员；成员返回 userId 与姓名，发消息前需再解析 openDingTalkId。 */
export async function listDingTalkDepartmentMembers(cli: string, profile: string, deptId: string, signal?: AbortSignal): Promise<{ items: DingTalkDepartmentMember[] }> {
  const { stdout } = await runCli(cli, ['--profile', profile, 'contact', 'dept', 'list-members', '--depts', deptId, '--format', 'json'], signal);
  const response = record(JSON.parse(stdout) as unknown);
  const data = response.data && typeof response.data === 'object' && !Array.isArray(response.data) ? record(response.data) : response;
  if (data.success !== undefined && data.success !== true) throw new Error('部门成员响应失败');
  if (!Array.isArray(data.deptUserList)) throw new Error('部门成员响应无效');
  const seen = new Set<string>();
  const items: DingTalkDepartmentMember[] = [];
  for (const value of data.deptUserList) {
    const info = record(record(value).userInfo);
    const name = text(info.name);
    const userId = info.userId === undefined || info.userId === null ? '' : String(info.userId).trim();
    if (!name || !userId || seen.has(userId)) continue;
    seen.add(userId);
    items.push({ name, userId });
  }
  return { items };
}

/** 部门成员没有 openDingTalkId 时，按姓名搜索并精确匹配 userId 解析出真实收件人身份。 */
export async function resolveDingTalkContactByUserId(cli: string, profile: string, name: string, userId: string, signal?: AbortSignal): Promise<DingTalkContact | null> {
  const result = await searchDingTalkContacts(cli, profile, name, signal);
  return result.items.find((item) => item.userId === userId) ?? null;
}
