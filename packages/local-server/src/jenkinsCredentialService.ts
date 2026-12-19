import { randomUUID } from 'node:crypto';
import {
  jenkinsSecretAccount,
  parseJenkinsInstanceBaseUrl,
  userFacingErrorCause,
  type JenkinsInstanceRecord,
  type JenkinsInstanceVerifyResult,
  type JenkinsJobParameterDefinition,
  type JenkinsJobParameterSchema,
  type SaveJenkinsInstanceRequest,
} from '@astra/shared';
import type { SettingRepository } from '@astra/storage';
import type { SecretStore } from './securityCore.js';

/** 实例元数据的持久化键，不保存 API Token。 */
const jenkinsInstancesSettingKey = 'jenkins.instances';
const jenkinsAccountMaxLength = 200;
const jenkinsTokenMaxLength = 4_096;
const jenkinsVerifyTimeoutMs = 12_000;

export interface JenkinsCommandConnection {
  instanceId: string;
  baseUrl: string;
  account: string;
  token: string;
}

export interface JenkinsCredentialService {
  list(): Promise<JenkinsInstanceRecord[]>;
  get(id: string): Promise<JenkinsInstanceRecord | undefined>;
  create(input: SaveJenkinsInstanceRequest): Promise<JenkinsInstanceRecord>;
  createWithId(id: string, input: SaveJenkinsInstanceRequest): Promise<JenkinsInstanceRecord>;
  update(id: string, input: SaveJenkinsInstanceRequest): Promise<JenkinsInstanceRecord>;
  remove(id: string): Promise<void>;
  clearToken(id: string): Promise<JenkinsInstanceRecord>;
  /** 仅供用户主动查看单个已配置实例，列表始终只返回存在状态。 */
  revealToken(id: string): Promise<string | null>;
  verify(id: string): Promise<JenkinsInstanceVerifyResult>;
  /** 仅供内置 Jenkins 命令读取；API Token 通过运行环境注入并在日志中脱敏。 */
  resolveCommandConnection(selector?: string): Promise<JenkinsCommandConnection>;
  /** 根据 Jenkins 页面链接读取 Job 的构建参数定义与可选值；凭据只在服务端使用。 */
  inspectJobParameters(jobUrl: string): Promise<JenkinsJobParameterSchema>;
}

/** Jenkins 实例元数据进 SQLite settings，API Token 只进 SecretStore。 */
export function createJenkinsCredentialService(options: { settings: SettingRepository; secretStore: SecretStore; save: () => Promise<void>; now?: () => string; fetch?: typeof fetch }): JenkinsCredentialService {
  const now = options.now ?? (() => new Date().toISOString());
  const fetcher = options.fetch ?? fetch;
  /** 连接验证结果只在当前宿主内有效，重启后重新验证。 */
  const authentication = new Map<string, JenkinsInstanceVerifyResult>();
  /** 凭据修订阻止旧请求恢复已经清除或替换的 Token 状态。 */
  const generations = new Map<string, number>();
  /** 同一实例的并发验证共享同一个远端请求。 */
  const verifications = new Map<string, Promise<JenkinsInstanceVerifyResult>>();

  function invalidateAuthentication(id: string): void {
    generations.set(id, (generations.get(id) ?? 0) + 1);
    authentication.delete(id);
    verifications.delete(id);
  }

  function rememberAuthentication(id: string, generation: number, result: JenkinsInstanceVerifyResult): void {
    if ((generations.get(id) ?? 0) !== generation) return;
    if (result.code === 'network_failed' && authentication.get(id)?.ok) return;
    authentication.set(id, result);
  }

  function readStored(): JenkinsInstanceRecord[] {
    return normalizeStoredJenkinsInstances(options.settings.getJson<unknown>(jenkinsInstancesSettingKey));
  }

  async function hydrate(records = readStored()): Promise<JenkinsInstanceRecord[]> {
    return Promise.all(
      records.map(async (record) => {
        const tokenConfigured = Boolean(await options.secretStore.getSecret(jenkinsSecretAccount(record.id)));
        const result = authentication.get(record.id);
        return {
          ...record,
          tokenConfigured,
          authenticationStatus: result?.ok ? 'authenticated' : result?.code === 'network_failed' ? 'unavailable' : 'unauthenticated',
        } as JenkinsInstanceRecord;
      }),
    );
  }

  async function write(records: readonly JenkinsInstanceRecord[]): Promise<void> {
    options.settings.setJson(
      jenkinsInstancesSettingKey,
      records.map((record) => ({ ...record, tokenConfigured: false })),
    );
    await options.save();
  }

  async function requireInstance(id: string): Promise<JenkinsInstanceRecord> {
    const record = readStored().find((candidate) => candidate.id === id);
    if (!record) throw serviceError('ASTRA_JENKINS_INSTANCE_NOT_FOUND', 'Jenkins 实例不存在。', 404);
    return (await hydrate([record]))[0]!;
  }

  function normalizeInput(input: SaveJenkinsInstanceRequest): { baseUrl: string; account: string; token: string | undefined } {
    const baseUrl = parseJenkinsInstanceBaseUrl(typeof input.baseUrl === 'string' ? input.baseUrl : '');
    if (!baseUrl) throw serviceError('ASTRA_JENKINS_BASE_URL_INVALID', '实例地址必须是有效的 http/https 地址，且不包含账号、查询参数或片段。', 400);
    const account = typeof input.account === 'string' ? input.account.trim() : '';
    if (account.length > jenkinsAccountMaxLength) throw serviceError('ASTRA_JENKINS_ACCOUNT_INVALID', `用户名长度不能超过 ${jenkinsAccountMaxLength} 个字符。`, 400);
    const rawToken = account && typeof input.token === 'string' && input.token.trim() ? input.token.trim() : undefined;
    if (rawToken && rawToken.length > jenkinsTokenMaxLength) throw serviceError('ASTRA_JENKINS_TOKEN_INVALID', `API Token 长度不能超过 ${jenkinsTokenMaxLength} 个字符。`, 400);
    return { baseUrl, account, token: rawToken };
  }

  async function saveInstance(id: string, input: SaveJenkinsInstanceRequest, existing?: JenkinsInstanceRecord): Promise<JenkinsInstanceRecord> {
    const timestamp = now();
    const normalized = normalizeInput(input);
    const records = readStored();
    const duplicate = records.find((candidate) => candidate.baseUrl === normalized.baseUrl && candidate.id !== id);
    if (duplicate) throw serviceError('ASTRA_JENKINS_DUPLICATE_BASE_URL', `实例地址 ${normalized.baseUrl} 已配置。`, 409);
    const record: JenkinsInstanceRecord = {
      id,
      baseUrl: normalized.baseUrl,
      account: normalized.account,
      tokenConfigured: Boolean(normalized.token || (normalized.account ? existing?.tokenConfigured : false)),
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    const index = records.findIndex((candidate) => candidate.id === id);
    if (index >= 0) records[index] = record;
    else records.push(record);
    if (normalized.token) await options.secretStore.setSecret(jenkinsSecretAccount(id), normalized.token);
    else if (!normalized.account) await options.secretStore.deleteSecret(jenkinsSecretAccount(id));
    invalidateAuthentication(id);
    await write(records);
    await verify(id);
    return requireInstance(id);
  }

  async function probe(record: JenkinsInstanceRecord, account: string, token: string | undefined): Promise<JenkinsInstanceVerifyResult> {
    const checkedAt = now();
    if (account && !token) return { ok: false, code: 'token_missing', checkedAt, message: '请先为该实例保存 API Token。' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), jenkinsVerifyTimeoutMs);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (account && token) headers.Authorization = `Basic ${Buffer.from(`${account}:${token}`, 'utf8').toString('base64')}`;
      const response = await fetcher(`${record.baseUrl}/api/json`, { headers, signal: controller.signal });
      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          code: 'auth_failed',
          checkedAt,
          message: account && token ? '用户名或 API Token 不正确，无法访问 Jenkins。' : 'Jenkins 需要登录，请为该实例填写用户名和 API Token。',
        };
      }
      if (response.status === 404) return { ok: false, code: 'api_unavailable', checkedAt, message: 'Jenkins API 不存在（HTTP 404），请检查实例地址是否包含正确的上下文路径。' };
      if (!response.ok) return { ok: false, code: 'network_failed', checkedAt, message: `连接 Jenkins 失败，HTTP ${response.status}。` };
      const payload = (await response.json().catch(() => null)) as unknown;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { ok: false, code: 'api_unavailable', checkedAt, message: 'Jenkins 返回了非 API 内容，请检查实例地址是否正确。' };
      }
      return { ok: true, code: 'verified', checkedAt, message: 'Jenkins 连接验证通过。' };
    } catch (error) {
      const message = error instanceof Error && error.name === 'AbortError' ? '连接 Jenkins 实例超时，请检查地址与网络。' : '无法连接 Jenkins 实例，请检查地址与网络。';
      return {
        ok: false,
        code: 'network_failed',
        checkedAt,
        message,
        cause:
          error instanceof Error && error.name === 'AbortError' ? { code: 'ASTRA_JENKINS_TIMEOUT', message: 'Request timed out' } : { code: 'ASTRA_JENKINS_CONNECT_FAILED', message: 'Connection failed', cause: userFacingErrorCause(error) },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function verify(id: string): Promise<JenkinsInstanceVerifyResult> {
    const existing = verifications.get(id);
    if (existing) return existing;
    const generation = generations.get(id) ?? 0;
    const pending = (async (): Promise<JenkinsInstanceVerifyResult> => {
      const instance = await requireInstance(id);
      const token = (await options.secretStore.getSecret(jenkinsSecretAccount(id))) ?? undefined;
      const result = await probe(instance, instance.account, instance.account ? token : undefined);
      rememberAuthentication(id, generation, result);
      return result;
    })();
    verifications.set(id, pending);
    try {
      return await pending;
    } finally {
      if (verifications.get(id) === pending) verifications.delete(id);
    }
  }

  function matchesSelector(record: JenkinsInstanceRecord, selector: string): boolean {
    if (record.id === selector) return true;
    const normalized = parseJenkinsInstanceBaseUrl(selector) ?? selector.replace(/\/+$/u, '');
    return record.baseUrl === normalized;
  }

  return {
    async list() {
      await Promise.all(
        readStored()
          .filter((record) => !authentication.has(record.id))
          .map((record) => verify(record.id)),
      );
      return hydrate();
    },
    async get(id) {
      const record = readStored().find((candidate) => candidate.id === id);
      return record ? (await hydrate([record]))[0] : undefined;
    },
    async create(input) {
      return saveInstance(`jenkins_instance_${randomUUID().replace(/-/gu, '')}`, input);
    },
    async createWithId(id, input) {
      if (!/^jenkins_instance_[a-zA-Z0-9_-]{8,200}$/u.test(id)) throw serviceError('ASTRA_JENKINS_INSTANCE_ID_INVALID', 'Jenkins 实例身份无效。', 400);
      if (readStored().some((candidate) => candidate.id === id)) throw serviceError('ASTRA_JENKINS_INSTANCE_ALREADY_EXISTS', 'Jenkins 实例已存在。', 409);
      return saveInstance(id, input);
    },
    async update(id, input) {
      const existing = await requireInstance(id);
      return saveInstance(id, input, existing);
    },
    async remove(id) {
      await requireInstance(id);
      await options.secretStore.deleteSecret(jenkinsSecretAccount(id));
      invalidateAuthentication(id);
      await write(readStored().filter((candidate) => candidate.id !== id));
    },
    async clearToken(id) {
      const existing = await requireInstance(id);
      await options.secretStore.deleteSecret(jenkinsSecretAccount(id));
      invalidateAuthentication(id);
      return { ...existing, tokenConfigured: false, authenticationStatus: 'unauthenticated', updatedAt: now() };
    },
    async revealToken(id) {
      await requireInstance(id);
      return (await options.secretStore.getSecret(jenkinsSecretAccount(id))) ?? null;
    },
    async resolveCommandConnection(selector) {
      const records = readStored();
      if (records.length === 0) throw serviceError('ASTRA_JENKINS_INSTANCE_MISSING', '尚未配置 Jenkins 实例，请先在 设置 → 第三方接入 中保存 Jenkins 实例。', 400);
      const requested = selector?.trim() ?? '';
      let record: JenkinsInstanceRecord | undefined;
      if (!requested) {
        if (records.length > 1) {
          throw serviceError('ASTRA_JENKINS_INSTANCE_REQUIRED', `已配置多个 Jenkins 实例，请填写 JENKINS_INSTANCE：${records.map((item) => item.baseUrl).join('、')}。`, 400);
        }
        record = records[0];
      } else {
        record = records.find((item) => matchesSelector(item, requested));
        if (!record) throw serviceError('ASTRA_JENKINS_INSTANCE_NOT_FOUND', `未找到 Jenkins 实例「${requested}」，请检查 设置 → 第三方接入 中的配置。`, 404);
      }
      const token = (await options.secretStore.getSecret(jenkinsSecretAccount(record.id))) ?? '';
      if (record.account && !token) throw serviceError('ASTRA_JENKINS_CREDENTIALS_MISSING', `Jenkins 实例 ${record.baseUrl} 尚未保存 API Token，请先在 设置 → 第三方接入 中配置。`, 400);
      return { instanceId: record.id, baseUrl: record.baseUrl, account: record.account, token: record.account ? token : '' };
    },
    async inspectJobParameters(jobUrl) {
      const parsed = parseJenkinsJobUrl(jobUrl);
      const record = readStored()
        .filter((candidate) => {
          try {
            const base = new URL(candidate.baseUrl);
            if (base.origin !== parsed.url.origin) return false;
            const basePath = base.pathname.replace(/\/+$/u, '');
            return basePath === '' || parsed.url.pathname === basePath || parsed.url.pathname.startsWith(`${basePath}/`);
          } catch {
            return false;
          }
        })
        .sort((left, right) => right.baseUrl.length - left.baseUrl.length)[0];
      if (!record) throw serviceError('ASTRA_JENKINS_INSTANCE_NOT_FOUND', '未找到与该链接匹配的已保存 Jenkins 实例，请先在 设置 → 第三方接入 中保存该地址的实例。', 404);
      const token = (await options.secretStore.getSecret(jenkinsSecretAccount(record.id))) ?? '';
      if (record.account && !token) throw serviceError('ASTRA_JENKINS_CREDENTIALS_MISSING', `Jenkins 实例 ${record.baseUrl} 尚未保存 API Token，请先在 设置 → 第三方接入 中配置。`, 400);
      const jobPath = parsed.names.map((name) => `job/${encodeURIComponent(name)}`).join('/');
      const jobBaseUrl = `${record.baseUrl}/${jobPath}`;
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (record.account && token) headers.Authorization = `Basic ${Buffer.from(`${record.account}:${token}`, 'utf8').toString('base64')}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), jenkinsVerifyTimeoutMs);
      try {
        const response = await fetcher(`${jobBaseUrl}/api/json?tree=property[parameterDefinitions[_class,name,type,description,choices,defaultValue,value,defaultParameterValue[value],allValueItems[values[value]]]]`, {
          headers,
          signal: controller.signal,
        });
        if (response.status === 401 || response.status === 403) throw serviceError('ASTRA_JENKINS_AUTH_FAILED', 'Jenkins 拒绝了访问，请检查该实例的用户名、API Token 和 Job 读取权限。', 403);
        if (response.status === 404) throw serviceError('ASTRA_JENKINS_JOB_NOT_FOUND', `Jenkins 中未找到 Job「${parsed.names.join('/')}」，请检查链接是否正确。`, 404);
        if (!response.ok) throw serviceError('ASTRA_JENKINS_JOB_PARAMETERS_FAILED', `读取 Jenkins 构建参数失败，HTTP ${response.status}。`, 502);
        const payload = (await response.json().catch(() => null)) as unknown;
        if (!isRecord(payload)) throw serviceError('ASTRA_JENKINS_JOB_PARAMETERS_FAILED', 'Jenkins 返回了无法解析的 Job 信息。', 502);
        const properties = Array.isArray(payload.property) ? payload.property : [];
        const definitions = properties.flatMap((property) => (isRecord(property) && Array.isArray(property.parameterDefinitions) ? property.parameterDefinitions : []));
        const parameters = definitions.map(normalizeJenkinsJobParameter).filter((parameter): parameter is JenkinsJobParameterDefinition => parameter !== null);
        return { instanceId: record.id, baseUrl: record.baseUrl, jobPath: parsed.names.join('/'), jobUrl: `${jobBaseUrl}/`, parameters } satisfies JenkinsJobParameterSchema;
      } catch (error) {
        if (isRecord(error) && typeof error.statusCode === 'number') throw error;
        if (error instanceof Error && error.name === 'AbortError') throw serviceError('ASTRA_JENKINS_TIMEOUT', '读取 Jenkins 构建参数超时，请检查地址与网络。', 504);
        throw serviceError('ASTRA_JENKINS_NETWORK_FAILED', '无法连接 Jenkins 实例，请检查地址与网络。', 502);
      } finally {
        clearTimeout(timer);
      }
    },
    verify,
  };
}

function parseJenkinsJobUrl(rawJobUrl: string): { url: URL; names: string[] } {
  const trimmed = typeof rawJobUrl === 'string' ? rawJobUrl.trim() : '';
  if (!trimmed) throw serviceError('ASTRA_JENKINS_JOB_URL_REQUIRED', '请粘贴 Jenkins 流水线链接。', 400);
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw serviceError('ASTRA_JENKINS_JOB_URL_INVALID', 'Jenkins 链接格式无效。', 400);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw serviceError('ASTRA_JENKINS_JOB_URL_INVALID', 'Jenkins 链接只支持 http 或 https 地址。', 400);
  if (url.username || url.password) throw serviceError('ASTRA_JENKINS_JOB_URL_INVALID', 'Jenkins 链接不能包含账号或密码，请使用已保存的 Jenkins 实例凭据。', 400);
  const names: string[] = [];
  const segments = url.pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  for (let index = 0; index < segments.length; index += 1) {
    if (segments[index] === 'job' && segments[index + 1]) {
      names.push(segments[index + 1]!);
      index += 1;
    }
  }
  if (names.length === 0) throw serviceError('ASTRA_JENKINS_JOB_URL_INVALID', '无法从链接中识别 Jenkins Job 路径，请粘贴 Job 页面或构建页面地址。', 400);
  return { url, names };
}

function normalizeJenkinsJobParameter(input: unknown): JenkinsJobParameterDefinition | null {
  if (!isRecord(input)) return null;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) return null;
  const rawType = typeof input.type === 'string' ? input.type : '';
  const className = typeof input._class === 'string' ? input._class : '';
  const typeText = `${rawType} ${className}`.toLowerCase();
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  // Git Parameter 插件把动态分支放在 allValueItems 中，提交时使用选项原值。
  const gitItems = typeText.includes('gitparameterdefinition') && isRecord(input.allValueItems) ? input.allValueItems.values : undefined;
  const rawChoices = Array.isArray(gitItems) ? gitItems.flatMap((item) => (isRecord(item) && typeof item.value === 'string' ? [item.value] : [])) : Array.isArray(input.choices) ? input.choices : [];
  const choices = rawChoices.map((value) => (typeof value === 'string' ? value : String(value ?? '')));
  const multiple = typeText.includes('multi');
  let type: JenkinsJobParameterDefinition['type'];
  if (choices.length > 0 || typeText.includes('choice')) type = 'choice';
  else if (typeText.includes('boolean')) type = 'boolean';
  else if (typeText.includes('password')) type = 'password';
  else if (typeText.includes('text')) type = 'text';
  else type = 'string';
  let rawDefault: unknown;
  if (isRecord(input.defaultParameterValue)) rawDefault = input.defaultParameterValue.value;
  if (rawDefault === undefined && input.defaultValue !== undefined) rawDefault = input.defaultValue;
  if (rawDefault === undefined && input.value !== undefined) rawDefault = input.value;
  // 插件默认值可能省略远程仓库前缀，优先精确匹配，避免误选列表第一项。
  if (Array.isArray(gitItems) && typeof rawDefault === 'string' && rawDefault && !choices.includes(rawDefault) && choices.includes(`origin/${rawDefault}`)) {
    rawDefault = `origin/${rawDefault}`;
  }
  if (type === 'choice' && typeof rawDefault === 'string' && choices.length > 0 && !choices.includes(rawDefault)) rawDefault = undefined;
  let defaultValue: string | undefined;
  let defaultValues: string[] | undefined;
  if (type === 'boolean') {
    defaultValue = rawDefault === true || rawDefault === 'true' ? 'true' : 'false';
  } else if (Array.isArray(rawDefault)) {
    defaultValues = rawDefault.map((value) => String(value ?? ''));
    defaultValue = defaultValues[0];
  } else if (rawDefault !== undefined && rawDefault !== null) {
    defaultValue = String(rawDefault);
  } else if (type === 'choice' && choices.length > 0) {
    defaultValue = choices[0];
  }
  if (type === 'choice' && choices.length === 0) type = 'string';
  if (type === 'choice' && multiple && !defaultValues && defaultValue !== undefined) defaultValues = [defaultValue];
  return {
    name,
    type,
    description,
    ...(defaultValue !== undefined ? { defaultValue } : {}),
    ...(defaultValues ? { defaultValues } : {}),
    choices: type === 'choice' ? choices : [],
    multiple: type === 'choice' ? multiple : false,
  };
}

function normalizeStoredJenkinsInstances(value: unknown): JenkinsInstanceRecord[] {
  if (!Array.isArray(value)) return [];
  const instances: JenkinsInstanceRecord[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate)) continue;
    const id = typeof candidate.id === 'string' && candidate.id ? candidate.id : '';
    const baseUrl = typeof candidate.baseUrl === 'string' ? candidate.baseUrl.trim() : '';
    const account = typeof candidate.account === 'string' ? candidate.account : '';
    const createdAt = typeof candidate.createdAt === 'string' ? candidate.createdAt : '';
    const updatedAt = typeof candidate.updatedAt === 'string' ? candidate.updatedAt : '';
    if (!id || !baseUrl) continue;
    instances.push({ id, baseUrl, account, tokenConfigured: false, createdAt, updatedAt });
  }
  return instances;
}

function serviceError(code: string, message: string, statusCode: number): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(message), { code, statusCode });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
