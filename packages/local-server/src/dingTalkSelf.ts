import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';

const exec = promisify(execFile);
type Result = { result?: { orgEmployeeModel?: { corpId: string; userId: string; openDingTalkId: string } }[] };

/** 读取当前钉钉账号自身的身份标识；单聊事件里发送人是这些标识时，代表用户自己发出的消息。 */
export async function readDingTalkSelfIds(cli: string, profile: string, signal?: AbortSignal): Promise<string[]> {
  const { stdout } = await exec(cli, ['--profile', profile, 'contact', 'user', 'get-self', '--format', 'json'], {
    cwd: homedir(),
    windowsHide: true,
    signal,
    timeout: 15000,
    maxBuffer: 1024 * 1024,
  });
  const parsed = JSON.parse(stdout) as Result;
  const rows = (parsed.result ?? []).flatMap((item) => {
    const model = item?.orgEmployeeModel;
    return model ? [model] : [];
  });
  const matched = rows.filter((model) => model.corpId + ':' + model.userId === profile);
  const ids = (matched.length ? matched : rows).flatMap((model) => [model.openDingTalkId, model.userId]).filter(Boolean);
  return [...new Set(ids)];
}
