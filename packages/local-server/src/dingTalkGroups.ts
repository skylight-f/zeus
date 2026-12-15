import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { isPlaceholderGroupName } from '@astra/shared';

const exec = promisify(execFile);

/** 实时事件偶尔只有会话 ID 没有群名；通过会话信息补齐真实群名。 */
export async function readDingTalkGroupName(cli: string, profile: string, conversationId: string, signal?: AbortSignal): Promise<string> {
  const { stdout } = await exec(cli, ['--profile', profile, 'chat', '+conversation-info', '--group', conversationId, '--format', 'json'], {
    signal,
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    cwd: homedir(),
  });
  const response = JSON.parse(stdout) as { success?: unknown; result?: { conversationInfo?: { singleChat?: unknown; title?: unknown } } };
  const info = response.result?.conversationInfo;
  if (response.success !== true || !info || info.singleChat === true || typeof info.title !== 'string') throw new Error('群信息无效');
  const title = info.title.trim();
  if (isPlaceholderGroupName(title)) throw new Error('群名无效');
  return title;
}
