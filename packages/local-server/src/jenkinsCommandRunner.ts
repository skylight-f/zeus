/** 触发 Jenkins 构建并转发队列与控制台日志；凭据只从运行环境读取，不写入日志或命令快照。 */
import { Buffer } from 'node:buffer';

interface JenkinsContext {
  baseUrl: string;
  authHeader?: string;
  cookies: Map<string, string>;
  crumb?: { field: string; value: string };
}

interface RunState {
  /** 当前正在跟踪的 Jenkins 构建地址。 */
  buildUrl?: string;
  /** 当前排队项地址与编号。 */
  queueId?: string;
  stopping: boolean;
}

const requestTimeoutMs = 30_000;
const pollIntervalMs = 2_000;
const logPollIntervalMs = 1_500;

function requiredValue(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`缺少 ${name} 参数。`);
  return value;
}

function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('JENKINS_URL 必须是有效的 http(s) 地址。');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('JENKINS_URL 只支持 http 或 https 地址。');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/u, '');
}

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** 支持填写 Job 名称、文件夹路径或 Jenkins 页面地址，统一转换成 job 路径段。 */
function parseJobNames(input: string): string[] {
  const trimmed = input.trim();
  if (/^https?:\/\//u.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error('JENKINS_JOB 不是有效的 Jenkins 地址。');
    }
    const segments = url.pathname.split('/').filter(Boolean).map(decodePathSegment);
    const names: string[] = [];
    for (let index = 0; index < segments.length; index += 1) {
      if (segments[index] === 'job' && segments[index + 1]) {
        names.push(segments[index + 1]);
        index += 1;
      }
    }
    if (names.length > 0) return names;
    throw new Error('无法从 JENKINS_JOB 地址中识别 Job 路径，请直接填写 Job 名称。');
  }
  const names = trimmed
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean);
  if (names.length === 0) throw new Error('JENKINS_JOB 不能为空。');
  return names;
}

function jobUrlFor(baseUrl: string, names: string[]): string {
  return `${baseUrl}/${names.map((name) => `job/${encodeURIComponent(name)}`).join('/')}`;
}

function rememberCookies(cookies: Map<string, string>, response: Response): void {
  const values = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const value of values) {
    const [pair] = value.split(';');
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const content = pair.slice(index + 1).trim();
    if (name) cookies.set(name, content);
  }
}

function cookieHeader(cookies: Map<string, string>): string | undefined {
  if (cookies.size === 0) return undefined;
  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
}

async function jenkinsRequest(context: JenkinsContext, url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (context.authHeader) headers.set('authorization', context.authHeader);
  const cookie = cookieHeader(context.cookies);
  if (cookie && !headers.has('cookie')) headers.set('cookie', cookie);
  const response = await fetch(url, {
    ...init,
    headers,
    redirect: init.redirect ?? 'follow',
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  rememberCookies(context.cookies, response);
  return response;
}

async function responseError(action: string, response: Response): Promise<Error> {
  if (response.status === 401 || response.status === 403) {
    return new Error(`${action}（HTTP ${response.status}）：Jenkins 拒绝了访问，请检查 JENKINS_USER、JENKINS_TOKEN 以及该账号对 Job 的构建权限。`);
  }
  const body = (await response.text().catch(() => ''))
    .replace(/<[^>]+>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 200);
  return new Error(`${action}（HTTP ${response.status}）${body ? `：${body}` : ''}`);
}

async function fetchCrumb(context: JenkinsContext): Promise<{ field: string; value: string } | undefined> {
  const response = await jenkinsRequest(context, `${context.baseUrl}/crumbIssuer/api/json`, { headers: { accept: 'application/json' } });
  if (response.status === 404) return undefined;
  if (!response.ok) throw await responseError('获取 Jenkins CSRF 凭据失败', response);
  const payload = (await response.json()) as { crumb?: unknown; crumbRequestField?: unknown };
  if (typeof payload.crumb !== 'string' || typeof payload.crumbRequestField !== 'string' || !payload.crumb || !payload.crumbRequestField) {
    throw new Error('Jenkins CSRF 接口返回格式异常。');
  }
  return { field: payload.crumbRequestField, value: payload.crumb };
}

function collectParameters(): Array<[string, string]> {
  const values = new Map<string, string[]>();
  const raw = process.env.JENKINS_PARAMETERS?.trim();
  if (raw) {
    if (raw.startsWith('{')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error('JENKINS_PARAMETERS 的 JSON 格式无效。');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('JENKINS_PARAMETERS JSON 必须是参数对象。');
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        const name = key.trim();
        if (!name || value === undefined || value === null) continue;
        values.set(name, Array.isArray(value) ? value.map((item) => (typeof item === 'boolean' ? String(item) : String(item ?? ''))) : [typeof value === 'boolean' ? String(value) : String(value)]);
      }
    } else {
      for (const entry of raw.split(/[\n;]+/u)) {
        const trimmed = entry.trim();
        if (!trimmed) continue;
        const separator = trimmed.indexOf('=');
        if (separator <= 0) throw new Error('JENKINS_PARAMETERS 必须使用 key=value 格式，多个参数用分号或换行分隔。');
        values.set(trimmed.slice(0, separator).trim(), [trimmed.slice(separator + 1)]);
      }
    }
  }
  const baseVersion = process.env.BASE_VERSION?.trim();
  const appVersion = process.env.APP_VERSION?.trim();
  if (baseVersion) values.set('base_version', [baseVersion]);
  if (appVersion) values.set('app_version', [appVersion]);
  const pairs: Array<[string, string]> = [];
  for (const [key, list] of values) {
    if (list.length === 0) pairs.push([key, '']);
    else for (const value of list) pairs.push([key, value]);
  }
  return pairs;
}

function describeParameters(parameters: ReadonlyArray<[string, string]>): string {
  if (parameters.length === 0) return '';
  const grouped = new Map<string, string[]>();
  for (const [key, value] of parameters) {
    const list = grouped.get(key) ?? [];
    list.push(value);
    grouped.set(key, list);
  }
  return [...grouped].map(([key, list]) => `${key}=${/(?:token|password|passwd|secret)/iu.test(key) ? '[已隐藏]' : list.join(',')}`).join('、');
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds));
}

function resolveJenkinsUrl(baseUrl: string, value: string): string {
  return /^https?:\/\//u.test(value) ? value : new URL(value, `${baseUrl}/`).toString();
}

async function waitForBuild(context: JenkinsContext, queueUrl: string, state: RunState): Promise<{ number: number; url: string }> {
  const queueId = queueUrl.match(/\/queue\/item\/(\d+)/u)?.[1] ?? queueUrl.replace(/\/+$/u, '').split('/').pop() ?? '';
  state.queueId = queueId || undefined;
  process.stdout.write(`已加入构建队列：${queueUrl}\n`);
  const queueApiUrl = `${queueUrl.replace(/\/+$/u, '')}/api/json`;
  let lastWhy = '';
  while (true) {
    const response = await jenkinsRequest(context, queueApiUrl, { headers: { accept: 'application/json' } });
    if (!response.ok) throw await responseError('读取 Jenkins 构建队列失败', response);
    const item = (await response.json()) as {
      executable?: { number?: unknown; url?: unknown } | null;
      cancelled?: unknown;
      why?: unknown;
    };
    if (item.cancelled) throw new Error('Jenkins 构建在执行前已被取消。');
    if (item.executable && typeof item.executable.number === 'number' && typeof item.executable.url === 'string') {
      return { number: item.executable.number, url: resolveJenkinsUrl(context.baseUrl, item.executable.url) };
    }
    const why = typeof item.why === 'string' ? item.why.trim() : '';
    if (why && why !== lastWhy) {
      lastWhy = why;
      process.stdout.write(`排队中：${why}\n`);
    }
    await sleep(pollIntervalMs);
  }
}

async function readBuildResult(context: JenkinsContext, buildUrl: string): Promise<{ result: string | null; building: boolean }> {
  const response = await jenkinsRequest(context, `${buildUrl.replace(/\/+$/u, '')}/api/json`, { headers: { accept: 'application/json' } });
  if (!response.ok) throw await responseError('读取 Jenkins 构建结果失败', response);
  const payload = (await response.json()) as { result?: unknown; building?: unknown };
  return { result: typeof payload.result === 'string' ? payload.result : null, building: payload.building === true };
}

async function streamBuildLog(context: JenkinsContext, buildUrl: string): Promise<string | null> {
  let offset = 0;
  while (true) {
    const response = await jenkinsRequest(context, `${buildUrl.replace(/\/+$/u, '')}/logText/progressiveText?start=${offset}`, {
      headers: { accept: 'text/plain' },
    });
    if (!response.ok) throw await responseError('读取 Jenkins 构建日志失败', response);
    const chunk = await response.text();
    if (chunk) process.stdout.write(chunk);
    const textSize = Number.parseInt(response.headers.get('x-text-size') ?? '', 10);
    offset = Number.isFinite(textSize) ? textSize : offset + Buffer.byteLength(chunk, 'utf8');
    const moreData = (response.headers.get('x-more-data') ?? '').trim().toLowerCase() === 'true';
    if (moreData) {
      await sleep(logPollIntervalMs);
      continue;
    }
    const build = await readBuildResult(context, buildUrl);
    if (build.building || !build.result) {
      await sleep(logPollIntervalMs);
      continue;
    }
    return build.result;
  }
}

async function cancelRemoteBuild(context: JenkinsContext, state: RunState): Promise<void> {
  if (state.stopping) return;
  state.stopping = true;
  process.stdout.write('\n收到停止信号，正在取消 Jenkins 构建…\n');
  try {
    const crumb = context.crumb ?? (await fetchCrumb(context));
    const headers: Record<string, string> = crumb ? { [crumb.field]: crumb.value } : {};
    if (state.buildUrl) {
      await jenkinsRequest(context, `${state.buildUrl.replace(/\/+$/u, '')}/stop`, { method: 'POST', headers, redirect: 'manual' });
    } else if (state.queueId) {
      await jenkinsRequest(context, `${context.baseUrl}/queue/cancelItem?id=${encodeURIComponent(state.queueId)}`, { method: 'POST', headers, redirect: 'manual' });
    }
  } catch (error) {
    process.stderr.write(`取消 Jenkins 构建失败：${error instanceof Error ? error.message : String(error)}\n`);
  }
  process.exit(130);
}

async function main(): Promise<void> {
  const baseUrl = normalizeBaseUrl(requiredValue('JENKINS_URL'));
  const jobNames = parseJobNames(requiredValue('JENKINS_JOB'));
  const user = process.env.JENKINS_USER?.trim() ?? '';
  const token = process.env.JENKINS_TOKEN?.trim() ?? '';
  if (Boolean(user) !== Boolean(token)) throw new Error('JENKINS_USER 与 JENKINS_TOKEN 需要同时填写；匿名访问时两者都留空。');
  const context: JenkinsContext = {
    baseUrl,
    ...(user && token ? { authHeader: `Basic ${Buffer.from(`${user}:${token}`, 'utf8').toString('base64')}` } : {}),
    cookies: new Map(),
  };
  const state: RunState = { stopping: false };
  const stop = (): void => {
    void cancelRemoteBuild(context, state);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);

  const jobUrl = jobUrlFor(baseUrl, jobNames);
  const parameters = collectParameters();
  process.stdout.write(`Jenkins 任务：${jobNames.join('/')}\n`);
  const parameterSummary = describeParameters(parameters);
  if (parameterSummary) process.stdout.write(`构建参数：${parameterSummary}\n`);
  context.crumb = await fetchCrumb(context);
  const form = new URLSearchParams();
  for (const [key, value] of parameters) form.append(key, value);
  const triggerResponse = await jenkinsRequest(context, `${jobUrl}/buildWithParameters?delay=0sec`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(context.crumb ? { [context.crumb.field]: context.crumb.value } : {}),
    },
    body: form.toString(),
    redirect: 'manual',
  });
  if (![200, 201, 202, 302, 303].includes(triggerResponse.status)) throw await responseError('触发 Jenkins 构建失败', triggerResponse);
  const location = triggerResponse.headers.get('location');
  if (!location) throw new Error('Jenkins 已接受请求但未返回构建队列地址，请检查该 Job 是否为参数化构建任务。');
  const queueUrl = resolveJenkinsUrl(baseUrl, location);
  const build = await waitForBuild(context, queueUrl, state);
  state.buildUrl = build.url;
  process.stdout.write(`构建 #${build.number} 已开始：${build.url}\n`);
  const result = await streamBuildLog(context, build.url);
  process.stdout.write(`\n构建结果：${result ?? 'UNKNOWN'}\n`);
  if (result !== 'SUCCESS') process.exitCode = 1;
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
