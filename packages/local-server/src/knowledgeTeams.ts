import { knowledgeShareRoles, type KnowledgeShareRole, type KnowledgeTeamConnection, type KnowledgeTeamHostSettings, type KnowledgeTeamHostStatus } from '@astra/shared';
import type { KnowledgeRepository, KnowledgeTeamRepository } from '@astra/storage';
import type { FastifyInstance } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { createKnowledgeTeamHost, teamFields, teamResourceId, teamText } from './knowledgeTeamHost.js';
import {
  createKnowledgeTeamIdentity,
  formatKnowledgeTeamInvite,
  knowledgeTeamAddresses,
  parseKnowledgeTeamInvite,
  readKnowledgeTeamCertificates,
  requestKnowledgeTeam,
  teamConnectionId,
  teamError,
  teamInvitePort,
  teamTokenHash,
} from './knowledgeTeamTransport.js';
import type { SecretStore } from './securityCore.js';

type SavedHost = NonNullable<ReturnType<KnowledgeTeamRepository['readHost']>>;
type ActiveHost = { settings: SavedHost; listener: ReturnType<typeof createKnowledgeTeamHost> };
type TeamConnectOptions = {
  server: FastifyInstance;
  repository: KnowledgeRepository;
  teams: KnowledgeTeamRepository;
  secrets: SecretStore;
  requireWritable(): void;
  refreshVectors(id: string): void;
};

function shareRole(value: unknown): KnowledgeShareRole | null {
  if (value === null) return null;
  if (knowledgeShareRoles.some((role) => role === value)) return value as KnowledgeShareRole;
  throw teamError('团队共享权限无效。');
}

function settings(value: unknown): KnowledgeTeamHostSettings {
  const input = teamFields(value);
  const name = teamText(input.name, 80);
  const address = teamText(input.address, 45);
  if (!knowledgeTeamAddresses().some((item) => item.address === address) || !teamInvitePort(input.port)) throw teamError('请选择此电脑上的私有网络地址和 1024–65535 的端口。');
  return { name, address, port: input.port };
}

function reusableIdentity(host: SavedHost, address: string): boolean {
  if (host.address !== address) return false;
  try {
    const { leaf, authority } = readKnowledgeTeamCertificates(host.certificate, address);
    return Math.min(Date.parse(leaf.validTo), Date.parse(authority.validTo)) > Date.now() + 7 * 86400_000;
  } catch {
    return false;
  }
}

export function registerKnowledgeTeamRoutes({ server, repository, teams, secrets, requireWritable, refreshVectors }: TeamConnectOptions): void {
  const prefix = '/api/knowledge/teams';
  let active: ActiveHost | undefined;
  let transition: Promise<void> | undefined;
  let closing = false;
  const connectionMutations = new Set<string>();

  function hostStatus(): KnowledgeTeamHostStatus {
    const saved = active?.settings ?? teams.readHost();
    return {
      running: Boolean(active),
      settings: saved ? { name: saved.name, address: saved.address, port: saved.port } : null,
      addresses: knowledgeTeamAddresses(),
      members: teams.listMembers(),
      grants: teams.listGrants(),
    };
  }

  async function changeConnection<T>(id: string, action: () => Promise<T>): Promise<T> {
    if (connectionMutations.has(id)) throw teamError('团队连接正在更新，请稍后重试。', 409);
    connectionMutations.add(id);
    try {
      return await action();
    } finally {
      connectionMutations.delete(id);
    }
  }

  async function start(input: KnowledgeTeamHostSettings) {
    const previous = teams.readHost();
    const previousKey =
      previous && reusableIdentity(previous, input.address)
        ? await secrets.getSecret(previous.keyRef).catch(() => {
            throw teamError('无法读取系统凭据中的主机证书密钥。', 503);
          })
        : undefined;
    const generated = previousKey && previous ? null : await createKnowledgeTeamIdentity(input.address);
    const key = generated?.key ?? previousKey;
    const certificate = generated?.certificate ?? previous?.certificate;
    if (!key || !certificate || closing) throw teamError('无法初始化团队主机证书。', 503);
    const keyRef = generated ? `knowledge.team.host.${randomUUID()}` : previous!.keyRef;
    if (generated)
      await secrets.setSecret(keyRef, key).catch(() => {
        throw teamError('无法在系统凭据中保存主机证书密钥。', 503);
      });
    const listener = createKnowledgeTeamHost({ name: input.name, certificate, key, repository, teams, requireWritable, refreshVectors });
    try {
      requireWritable();
      await listener.listen({ host: input.address, port: input.port }).catch(() => {
        throw teamError('无法监听所选地址。请检查端口占用或网络状态。', 409);
      });
      if (closing) throw teamError('Astra 正在退出。', 503);
      requireWritable();
      const saved: SavedHost = { ...input, certificate, keyRef };
      teams.saveHost(saved);
      active = { settings: saved, listener };
    } catch (error) {
      await listener.close().catch(() => undefined);
      if (generated) await secrets.deleteSecret(keyRef).catch(() => undefined);
      throw error;
    }
    if (generated && previous) await secrets.deleteSecret(previous.keyRef).catch(() => undefined);
  }

  async function stop() {
    if (!active) return;
    await active.listener.close();
    active = undefined;
  }

  async function changeHost(action: () => Promise<void>) {
    if (transition || closing) throw teamError('主机状态正在变更，请稍后重试。', 409);
    transition = action();
    try {
      await transition;
      return hostStatus();
    } finally {
      transition = undefined;
    }
  }

  server.addHook('onClose', async () => {
    closing = true;
    await transition?.catch(() => undefined);
    await stop();
  });

  const memberSecret = (id: string) => `knowledge.team.remote.${id}`;
  async function connection(value: unknown) {
    const id = teamResourceId(value);
    if (!teams.listConnections().some((entry) => entry.id === id)) throw teamError('团队连接已移除。', 404);
    const code = await secrets.getSecret(memberSecret(id)).catch(() => {
      throw teamError('无法读取系统凭据中的团队邀请。', 503);
    });
    if (!code) throw teamError('此连接需要重新粘贴团队邀请。', 409);
    return parseKnowledgeTeamInvite(code);
  }

  const libraryPath = (payload: Record<string, unknown>) => `/libraries/${teamResourceId(payload.remoteLibraryId)}`;
  const documentPath = (payload: Record<string, unknown>) => `${libraryPath(payload)}/documents/${teamResourceId(payload.documentId)}`;

  server.get(`${prefix}/host`, hostStatus);
  server.post(`${prefix}/host/start`, (request) => {
    requireWritable();
    if (active) throw teamError('请先停止当前托管。', 409);
    const input = settings(request.body);
    return changeHost(() => start(input));
  });
  server.post(`${prefix}/host/stop`, () => changeHost(stop));
  server.post(`${prefix}/host/invite`, (request) => {
    requireWritable();
    if (!active || transition) throw teamError('请先启动 Astra 托管。', 409);
    const name = teamText(teamFields(request.body).name, 80);
    const { address, port, certificate } = active.settings;
    const token = randomBytes(32).toString('base64url');
    const member = teams.invite(name, teamTokenHash(token), new Date(Date.now() + 86400_000).toISOString());
    return { member, code: formatKnowledgeTeamInvite({ address, port, certificate, token }) };
  });
  server.delete<{ Params: { memberId: string } }>(`${prefix}/host/members/:memberId`, (request) => {
    requireWritable();
    teams.revokeMember(teamResourceId(request.params.memberId));
    return { ok: true };
  });
  server.put(`${prefix}/host/grants`, (request) => {
    requireWritable();
    const input = teamFields(request.body);
    if (!teams.setGrant(teamResourceId(input.memberId), teamResourceId(input.libraryId), shareRole(input.role))) throw teamError('成员或知识库已不存在。', 404);
    return { ok: true };
  });

  server.get(`${prefix}/connections`, () => teams.listConnections());
  server.post(`${prefix}/connect`, async (request): Promise<KnowledgeTeamConnection> => {
    requireWritable();
    const code = teamText(teamFields(request.body).code, 8000);
    const invite = parseKnowledgeTeamInvite(code);
    const id = teamConnectionId(invite);
    return changeConnection(id, async () => {
      const identity = await requestKnowledgeTeam<{ name: string; memberName: string }>(invite, 'POST', '/join');
      const record = { id, name: teamText(identity?.name, 80), memberName: teamText(identity?.memberName, 80), address: `${invite.address}:${invite.port}` };
      requireWritable();
      await secrets.setSecret(memberSecret(id), code).catch(() => {
        throw teamError('无法在系统凭据中保存团队邀请。', 503);
      });
      try {
        requireWritable();
        teams.saveConnection(record);
      } catch (error) {
        if (!teams.listConnections().some((entry) => entry.id === id)) await secrets.deleteSecret(memberSecret(id)).catch(() => undefined);
        throw error;
      }
      return record;
    });
  });
  server.delete<{ Params: { connectionId: string } }>(`${prefix}/connections/:connectionId`, async (request) => {
    requireWritable();
    const id = teamResourceId(request.params.connectionId);
    return changeConnection(id, async () => {
      teams.removeConnection(id);
      await secrets.deleteSecret(memberSecret(id)).catch(() => {
        throw teamError('本机连接已移除，系统凭据清理未完成。', 503);
      });
      return { ok: true };
    });
  });
  server.post(`${prefix}/libraries`, async (request) => requestKnowledgeTeam(await connection(teamFields(request.body).connectionId), 'GET', '/libraries'));
  server.post(`${prefix}/documents`, async (request) => {
    const payload = teamFields(request.body);
    return requestKnowledgeTeam(await connection(payload.connectionId), 'GET', `${libraryPath(payload)}/documents`);
  });
  server.post(`${prefix}/search`, async (request) => {
    const payload = teamFields(request.body);
    return requestKnowledgeTeam(await connection(payload.connectionId), 'GET', `${libraryPath(payload)}/search?${new URLSearchParams({ q: teamText(payload.query, 300) })}`);
  });
  server.post(`${prefix}/document`, async (request) => {
    const payload = teamFields(request.body);
    return requestKnowledgeTeam(await connection(payload.connectionId), 'GET', documentPath(payload));
  });
  server.post(`${prefix}/edit-document`, { bodyLimit: 4 * 1024 * 1024 }, async (request) => {
    requireWritable();
    const payload = teamFields(request.body);
    return requestKnowledgeTeam(await connection(payload.connectionId), 'PUT', documentPath(payload), { revision: payload.revision, text: payload.text });
  });
  server.post(`${prefix}/add-document`, { bodyLimit: 4 * 1024 * 1024 }, async (request) => {
    requireWritable();
    const payload = teamFields(request.body);
    return requestKnowledgeTeam(await connection(payload.connectionId), 'POST', `${libraryPath(payload)}/documents`, { title: payload.title, text: payload.text });
  });
  server.post(`${prefix}/remove-document`, async (request) => {
    requireWritable();
    const payload = teamFields(request.body);
    const revision = Number(payload.revision);
    if (!Number.isSafeInteger(revision) || revision < 1) throw teamError('资料版本无效。');
    return requestKnowledgeTeam(await connection(payload.connectionId), 'DELETE', `${documentPath(payload)}?revision=${revision}`);
  });
}
