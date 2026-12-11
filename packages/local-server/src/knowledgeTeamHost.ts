import { knowledgeDocumentTextLimit, type KnowledgeTeamDocument, type KnowledgeTeamDocumentPreview, type KnowledgeTeamLibrary, type KnowledgeTeamMember } from '@astra/shared';
import type { KnowledgeRepository, KnowledgeTeamRepository } from '@astra/storage';
import Fastify, { type FastifyRequest } from 'fastify';
import { retrieveKnowledge } from './knowledgeRetrieval.js';
import { knowledgeTeamProtocol, teamError, teamTokenHash, validTeamToken } from './knowledgeTeamTransport.js';

export function teamFields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw teamError('团队请求格式不正确。');
  return value as Record<string, unknown>;
}

export function teamText(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length > maximum || !value.trim() || value.includes('\0')) throw teamError('请填写有效的团队参数。');
  return value.trim();
}

export function teamResourceId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,70}$/u.test(value)) throw teamError('团队资源编号无效。');
  return value;
}

type LibraryParams = { libraryId: string };
type DocumentParams = LibraryParams & { documentId: string };

export function createKnowledgeTeamHost(options: { name: string; certificate: string; key: string; repository: KnowledgeRepository; teams: KnowledgeTeamRepository; requireWritable(): void; refreshVectors(id: string): void }) {
  const { repository, teams, requireWritable, refreshVectors } = options;
  const host = Fastify({ https: { cert: options.certificate, key: options.key, minVersion: 'TLSv1.2' }, logger: false, bodyLimit: 4 * 1024 * 1024, requestTimeout: 20_000, keepAliveTimeout: 5000, forceCloseConnections: true });
  const base = knowledgeTeamProtocol;

  function identity(request: FastifyRequest, join = false): KnowledgeTeamMember {
    const token = request.headers.authorization?.match(/^Bearer (\S+)$/u)?.[1];
    if (!validTeamToken(token)) throw teamError('团队凭据无效。', 401);
    const hash = teamTokenHash(token);
    const member = teams.memberForToken(hash);
    if (!member) throw teamError('团队凭据无效。', 401);
    if (member.joinedAt) return member;
    const now = new Date().toISOString();
    if (!join || member.expiresAt <= now) throw teamError('团队邀请尚未接受或已过期。', 401);
    requireWritable();
    const joined = teams.join(member, hash, now);
    if (!joined?.joinedAt) throw teamError('团队邀请已撤销。', 401);
    return joined;
  }

  function access(request: FastifyRequest, libraryId: string) {
    const member = identity(request);
    const role = teams.role(member.id, teamResourceId(libraryId));
    if (!role) throw teamError('当前成员无法访问此知识库。', 403);
    return role;
  }

  function summary(document: KnowledgeTeamDocument): KnowledgeTeamDocument {
    return { id: document.id, title: document.title, kind: document.kind, revision: document.revision };
  }

  function preview(libraryId: string, documentId: string, mayEdit: boolean): KnowledgeTeamDocumentPreview {
    const doc = repository.getDocument(libraryId, teamResourceId(documentId));
    return { ...summary(doc), text: doc.content, editable: mayEdit && !doc.directoryFile };
  }

  function revision(value: unknown): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw teamError('资料版本无效。');
    return value;
  }

  host.setErrorHandler((error, _request, reply) => {
    // 对端回执只返回已定义的操作错误，避免泄露存储和本地路径细节。
    const details = error instanceof Error ? (error as Error & { statusCode?: number; code?: string }) : undefined;
    const code = details?.statusCode ?? 500;
    const status = code >= 400 && code < 600 ? code : 500;
    return reply.code(status).send({ message: status < 500 && details?.code?.startsWith('ASTRA_KNOWLEDGE') ? details.message : '团队主机无法完成请求。' });
  });
  host.addHook('onRequest', (_request, reply, done) => {
    reply.header('Cache-Control', 'no-store');
    done();
  });
  host.post(`${base}/join`, (request) => {
    const member = identity(request, true);
    return { name: options.name, memberName: member.name };
  });
  host.get(`${base}/libraries`, (request): KnowledgeTeamLibrary[] => {
    const member = identity(request);
    const grants = new Map(teams.listGrants(member.id).map(({ libraryId, role }) => [libraryId, role]));
    return repository.listLibraries().flatMap(({ id, name, description, documentCount }) => {
      const role = grants.get(id);
      return role ? [{ id, name, description, documentCount, role }] : [];
    });
  });
  host.get<{ Params: LibraryParams }>(`${base}/libraries/:libraryId/documents`, (request) => {
    const { libraryId } = request.params;
    access(request, libraryId);
    return repository.listDocuments(libraryId).map(summary);
  });
  host.get<{ Params: DocumentParams }>(`${base}/libraries/:libraryId/documents/:documentId`, (request) => {
    const { libraryId, documentId } = request.params;
    return preview(libraryId, documentId, access(request, libraryId) !== 'viewer');
  });
  host.get<{ Params: LibraryParams; Querystring: { q?: string } }>(`${base}/libraries/:libraryId/search`, async (request) => {
    const { libraryId } = request.params;
    access(request, libraryId);
    const matches = await retrieveKnowledge(repository, libraryId, teamText(request.query.q, 300), 'hybrid', 20, AbortSignal.timeout(13_000));
    access(request, libraryId);
    return matches.map(({ documentId, title, excerpt, passage }) => ({ documentId, title, excerpt, passage }));
  });
  host.put<{ Params: DocumentParams }>(`${base}/libraries/:libraryId/documents/:documentId`, (request) => {
    const { libraryId, documentId } = request.params;
    if (access(request, libraryId) === 'viewer') throw teamError('此知识库仅授予只读权限。', 403);
    requireWritable();
    const data = teamFields(request.body);
    const original = repository.getDocument(libraryId, teamResourceId(documentId));
    repository.updateDocument(libraryId, documentId, revision(data.revision), {
      title: original.title,
      content: teamText(data.text, knowledgeDocumentTextLimit),
      kind: original.kind,
      tags: original.tags,
      sourceName: original.sourceName,
    });
    refreshVectors(libraryId);
    return preview(libraryId, documentId, true);
  });
  host.post<{ Params: LibraryParams }>(`${base}/libraries/:libraryId/documents`, (request) => {
    const { libraryId } = request.params;
    if (access(request, libraryId) === 'viewer') throw teamError('此知识库仅授予只读权限。', 403);
    requireWritable();
    const data = teamFields(request.body);
    repository.addDocuments(libraryId, [{ title: teamText(data.title, 160), content: teamText(data.text, knowledgeDocumentTextLimit), kind: 'document', tags: [], sourceName: null }]);
    refreshVectors(libraryId);
    return { ok: true };
  });
  host.delete<{ Params: DocumentParams; Querystring: { revision?: string } }>(`${base}/libraries/:libraryId/documents/:documentId`, (request) => {
    const { libraryId, documentId } = request.params;
    if (access(request, libraryId) !== 'admin') throw teamError('只有知识库管理员可以删除资料。', 403);
    requireWritable();
    repository.deleteDocument(libraryId, teamResourceId(documentId), revision(Number(request.query.revision)));
    return { ok: true };
  });
  return host;
}
