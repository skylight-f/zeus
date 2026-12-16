import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import type { DwsCliAuthStatus, DwsCliStatus } from '@astra/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { findDingTalkCli } from './dingTalkCalendarSource.js';
import { installManagedDws } from './dwsCliInstallation.js';

/** 去掉终端颜色控制序列，避免把 TUI 样式写入状态或错误提示。 */
const ansiEscape = new RegExp(String.fromCharCode(27) + '\\[[0-?]*[ -/]*[@-~]', 'gu');
function plainText(value: string): string {
  return value.replace(ansiEscape, '');
}

/** 从 CLI 输出中读取浏览器授权链接，供浏览器未自动打开时兜底展示。 */
function authorizationUrl(value: string): string | undefined {
  const match = plainText(value).match(/https?:\/\/[^\s"'<>]+/u);
  if (!match) return undefined;
  try {
    const url = new URL(match[0].replace(/[),.;，。]+$/u, ''));
    return url.protocol === 'https:' || url.hostname === '127.0.0.1' || url.hostname === 'localhost' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** 优先取 CLI 错误 JSON 的可读信息，否则取最后一行非空诊断。 */
function cliFailure(stderr: string, fallback: string): string {
  const text = plainText(stderr).trim();
  if (!text) return fallback;
  const parsed = (() => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  })();
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as { message?: unknown; error?: unknown; msg?: unknown };
    for (const value of [record.message, record.error, record.msg]) {
      if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 400);
    }
  }
  const line = text
    .split(/\r?\n/u)
    .map((item) => item.trim())
    .filter(Boolean)
    .at(-1);
  return line ? line.replace(/^error:\s*/iu, '').slice(0, 400) : fallback;
}

/** 解析授权成功回执中的账号名称，仅用于界面提示。 */
function authorizationSummary(stdout: string): string | undefined {
  try {
    const result = JSON.parse(stdout.trim()) as { userName?: unknown; corpName?: unknown };
    const parts = [typeof result.userName === 'string' ? result.userName.trim() : '', typeof result.corpName === 'string' ? result.corpName.trim() : ''].filter(Boolean);
    return parts.length ? parts.join(' · ') : undefined;
  } catch {
    return undefined;
  }
}

/** DWS CLI 的检测与受管安装状态；安装过程可被取消，状态供界面轮询。 */
export function registerDwsCliRoutes(options: { server: FastifyInstance; dataRoot: string; enabled: boolean }): void {
  const { server, dataRoot, enabled } = options;
  let status: DwsCliStatus = { status: 'missing' };
  let abort: AbortController | null = null;
  let operation: Promise<void> | null = null;
  /** 取消和过期回调用同一版本号判定，避免旧安装覆盖新状态。 */
  let revision = 0;
  let authStatus: DwsCliAuthStatus = { status: 'idle' };
  let authAbort: AbortController | null = null;
  let authOperation: Promise<void> | null = null;
  let authRevision = 0;

  const current = (): DwsCliStatus => {
    if (status.status === 'installing') return status;
    if (findDingTalkCli()) return { status: 'ready' };
    return status.status === 'error' ? status : { status: 'missing' };
  };

  server.get('/api/dws-cli/status', async () => current());

  server.post('/api/dws-cli/install', async (_, reply: FastifyReply) => {
    if (!enabled) return reply.code(403).send({ code: 'ASTRA_DWS_INSTALL_UNAVAILABLE', message: '此运行环境不可安装 DWS CLI。' });
    if (operation || findDingTalkCli()) return current();
    const controller = new AbortController();
    const currentRevision = ++revision;
    abort = controller;
    status = { status: 'installing', installation: { stage: 'preparing' } };
    const pending = (async () => {
      try {
        await installManagedDws(dataRoot, controller.signal, (installation) => {
          if (revision === currentRevision) status = { status: 'installing', installation };
        });
        if (revision === currentRevision) status = { status: 'ready' };
      } catch (cause) {
        if (revision !== currentRevision) return;
        status = controller.signal.aborted ? { status: 'missing' } : { status: 'error', message: cause instanceof Error ? cause.message : '安装 DWS CLI 失败。' };
      } finally {
        if (abort === controller) abort = null;
        operation = null;
      }
    })();
    operation = pending;
    return current();
  });

  server.post('/api/dws-cli/cancel', async () => {
    if (abort) {
      revision += 1;
      abort.abort();
      abort = null;
      status = { status: 'missing' };
    }
    return current();
  });

  server.get('/api/dws-cli/auth/status', async () => authStatus);

  server.post('/api/dws-cli/auth/start', async (_, reply: FastifyReply) => {
    if (!enabled) return reply.code(403).send({ code: 'ASTRA_DWS_AUTH_UNAVAILABLE', message: '此运行环境不可授权 DWS CLI。' });
    if (authOperation || authStatus.status === 'running') return authStatus;
    const cli = findDingTalkCli();
    if (!cli) return reply.code(409).send({ code: 'ASTRA_DWS_CLI_MISSING', message: '未找到 DWS CLI，请先安装。' });
    const controller = new AbortController();
    const currentRevision = ++authRevision;
    authAbort = controller;
    authStatus = { status: 'running' };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 7 * 60_000);
    timer.unref();
    /** 登录完成后无交互授予服务端推荐权限，只有一个浏览器授权步骤。 */
    const child = spawn(cli, ['auth', 'login', '--recommend', '--yes', '--format', 'json'], {
      cwd: homedir(),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: controller.signal,
    });
    let stdout = '';
    let stderr = '';
    const capture = (chunk: Buffer, fromStdout: boolean) => {
      const text = chunk.toString('utf8');
      if (fromStdout) {
        if (stdout.length < 64 * 1024) stdout += text.slice(0, 64 * 1024 - stdout.length);
        return;
      }
      if (stderr.length < 64 * 1024) stderr += text.slice(0, 64 * 1024 - stderr.length);
      const url = authorizationUrl(stderr);
      if (url && authRevision === currentRevision && authStatus.status === 'running' && authStatus.authorizationUrl !== url) {
        authStatus = { status: 'running', authorizationUrl: url };
      }
    };
    child.stdout?.on('data', (chunk: Buffer) => capture(chunk, true));
    child.stderr?.on('data', (chunk: Buffer) => capture(chunk, false));
    const pending = new Promise<void>((resolve) => {
      let settled = false;
      const finish = (next: DwsCliAuthStatus) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (authRevision === currentRevision) authStatus = next;
        resolve();
      };
      controller.signal.addEventListener(
        'abort',
        () => {
          if (authRevision !== currentRevision) return;
          finish(timedOut ? { status: 'error', message: '授权超时，请重试。' } : { status: 'idle' });
        },
        { once: true },
      );
      child.once('error', (cause) => {
        if (authRevision !== currentRevision) return resolve();
        finish({ status: 'error', message: cause instanceof Error && cause.message ? cause.message : '无法启动 DWS 授权。' });
      });
      child.once('close', (code) => {
        if (authRevision !== currentRevision) return resolve();
        if (code === 0) {
          const message = authorizationSummary(stdout);
          finish(message ? { status: 'succeeded', message } : { status: 'succeeded' });
          return;
        }
        finish({ status: 'error', message: cliFailure(stderr, 'DWS 授权失败，请重试。') });
      });
    });
    authOperation = pending;
    void pending.then(() => {
      if (authAbort === controller) authAbort = null;
      if (authOperation === pending) authOperation = null;
    });
    return authStatus;
  });

  server.post('/api/dws-cli/auth/cancel', async () => {
    if (authAbort) {
      authRevision += 1;
      authAbort.abort();
      authAbort = null;
      authStatus = { status: 'idle' };
      const pendingAuth = authOperation;
      if (pendingAuth) await pendingAuth;
    }
    return authStatus;
  });

  server.addHook('preClose', async () => {
    revision += 1;
    abort?.abort();
    abort = null;
    const pending = operation;
    if (pending) await pending;
    authRevision += 1;
    authAbort?.abort();
    authAbort = null;
    const pendingAuth = authOperation;
    if (pendingAuth) await pendingAuth;
  });
}
