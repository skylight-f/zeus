import type { DwsCliStatus } from '@astra/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { findDingTalkCli } from './dingTalkCalendarSource.js';
import { installManagedDws } from './dwsCliInstallation.js';

/** DWS CLI 的检测与受管安装状态；安装过程可被取消，状态供界面轮询。 */
export function registerDwsCliRoutes(options: { server: FastifyInstance; dataRoot: string; enabled: boolean }): void {
  const { server, dataRoot, enabled } = options;
  let status: DwsCliStatus = { status: 'missing' };
  let abort: AbortController | null = null;
  let operation: Promise<void> | null = null;
  /** 取消和过期回调用同一版本号判定，避免旧安装覆盖新状态。 */
  let revision = 0;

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

  server.addHook('preClose', async () => {
    revision += 1;
    abort?.abort();
    abort = null;
    const pending = operation;
    if (pending) await pending;
  });
}
