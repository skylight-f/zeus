import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { findDingTalkCli } from './dingTalkCalendarSource.js';
import { readNetworkProxyRuntimeStartedAt } from './networkProxyRuntime.js';

const exec = promisify(execFile);
const statusTimeoutMs = 8000;
const stopWaitMs = 3000;

interface DwsEventBusStatus {
  pid: number;
  startedAt: number;
  reconnecting: boolean;
  consumers: number[];
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function positiveInteger(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** 读取当前身份下 dws 事件总线的运行状态；无法确认时返回 null。 */
async function readDwsEventBusStatus(profile: string): Promise<DwsEventBusStatus | null> {
  const cli = findDingTalkCli();
  if (!cli) return null;
  try {
    const { stdout } = await exec(cli, ['--profile', profile, 'event', 'status', '--format', 'json'], {
      cwd: homedir(),
      timeout: statusTimeoutMs,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    const root = record(JSON.parse(stdout));
    const bus = record(root?.bus);
    const entry = record(bus?.entry);
    const live = record(bus?.live);
    const meta = record(entry?.meta);
    const liveBus = record(live?.bus);
    if (text(entry?.state) !== 'running') return null;
    const pid = positiveInteger(liveBus?.pid) || positiveInteger(entry?.holder_pid) || positiveInteger(meta?.bus_pid);
    if (!pid || pid === process.pid) return null;
    const startedAt = Date.parse(text(meta?.started_at));
    const sourceState = record(live?.source_state);
    const state = text(sourceState?.state);
    return {
      pid,
      startedAt: Number.isFinite(startedAt) ? startedAt : 0,
      reconnecting: state === 'reconnecting' || state === 'disconnected',
      consumers: Array.isArray(live?.consumers)
        ? live.consumers.flatMap((value) => {
            const pid = positiveInteger(record(value)?.pid);
            return pid ? [pid] : [];
          })
        : [],
    };
  } catch {
    return null;
  }
}

/** 优雅结束事件总线并等待退出；它只承载本机事件转发，订阅身份保留在个人订阅记录中。 */
async function stopDwsEventBus(pid: number, wait: boolean): Promise<void> {
  if (!positiveInteger(pid) || pid === process.pid) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  if (!wait) return;
  const deadline = Date.now() + stopWaitMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * dws 事件总线是跨宿主存活的共享进程，会一直保留首次启动时的代理环境。
 * Astra 每次启动都会重建带随机凭据的回环代理，因此本宿主启动前遗留的总线必须停止后重建。
 */
export async function stopStaleDwsEventBus(profile: string): Promise<void> {
  const runtimeStartedAt = readNetworkProxyRuntimeStartedAt();
  if (!runtimeStartedAt) return;
  const bus = await readDwsEventBusStatus(profile);
  if (!bus || !bus.startedAt || bus.startedAt >= runtimeStartedAt) return;
  await stopDwsEventBus(bus.pid, true);
}

/** 消费进程仍附着在持续重连的总线上时，重启总线让新进程继承当前宿主的代理入口。 */
export async function restartDwsEventBusForConsumer(profile: string, consumerPid: number): Promise<boolean> {
  if (!positiveInteger(consumerPid)) return false;
  const bus = await readDwsEventBusStatus(profile);
  if (!bus || !bus.reconnecting || !bus.consumers.includes(consumerPid)) return false;
  await stopDwsEventBus(bus.pid, false);
  return true;
}
