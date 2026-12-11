import type {
  KnowledgeAnswer,
  KnowledgeDirectoryCreateResult,
  KnowledgeDirectoryProgress,
  KnowledgeDirectorySync,
  KnowledgeDocument,
  KnowledgeDocumentInput,
  KnowledgeDocumentSummary,
  KnowledgeGraphStatus,
  KnowledgeLibrary,
  KnowledgeLibraryInput,
  KnowledgeMatch,
  KnowledgeModelOption,
  KnowledgeSearchMode,
  KnowledgeShareRole,
  KnowledgeTeamConnection,
  KnowledgeTeamDocument,
  KnowledgeTeamDocumentPreview,
  KnowledgeTeamHostSettings,
  KnowledgeTeamHostStatus,
  KnowledgeTeamLibrary,
  KnowledgeTeamMatch,
  KnowledgeTeamMember,
  KnowledgeVectorStatus,
} from '@astra/shared';
import { jsonRequest, type LocalApiTransport } from '../../transport/localApiTransport.js';

export function createKnowledgeApiClient(transport: LocalApiTransport) {
  const base = '/api/knowledge';
  const library = (id: string) => `${base}/libraries/${encodeURIComponent(id)}`;
  const documents = (id: string) => `${library(id)}/documents`;
  const document = (libraryId: string, id: string) => `${documents(libraryId)}/${encodeURIComponent(id)}`;
  const team = `${base}/teams`;
  const teamRequest = <T>(path: string, connectionId: string, input: Record<string, unknown> = {}) => transport.request<T>(`${team}/${path}`, jsonRequest('POST', { connectionId, ...input }));
  return {
    listLibraries: () => transport.request<KnowledgeLibrary[]>(`${base}/libraries`),
    createLibrary: (input: KnowledgeLibraryInput) => transport.request<{ id: string }>(`${base}/libraries`, jsonRequest('POST', input)),
    createDirectoryLibrary: (input: KnowledgeLibraryInput, directoryPath: string) => transport.request<KnowledgeDirectoryCreateResult>(`${base}/directory-libraries`, jsonRequest('POST', { ...input, directoryPath })),
    refreshDirectory: (id: string, revision: number) => transport.request<KnowledgeDirectorySync>(`${library(id)}/refresh-directory`, jsonRequest('POST', { revision })),
    getDirectoryProgress: (id: string) => transport.request<KnowledgeDirectoryProgress>(`${library(id)}/directory-progress`),
    updateLibrary: (id: string, revision: number, input: KnowledgeLibraryInput) => transport.request<{ id: string }>(library(id), jsonRequest('PUT', { ...input, revision })),
    deleteLibrary: (id: string, revision: number) => transport.request<void>(`${library(id)}?revision=${revision}`, { method: 'DELETE' }),
    listDocuments: (id: string) => transport.request<KnowledgeDocumentSummary[]>(documents(id)),
    getDocument: (libraryId: string, id: string) => transport.request<KnowledgeDocument>(document(libraryId, id)),
    addDocuments: (id: string, values: KnowledgeDocumentInput[]) => transport.request<void>(documents(id), jsonRequest('POST', { documents: values })),
    updateDocument: (libraryId: string, id: string, revision: number, input: KnowledgeDocumentInput) => transport.request<void>(document(libraryId, id), jsonRequest('PUT', { ...input, revision })),
    deleteDocument: (libraryId: string, id: string, revision: number) => transport.request<void>(`${document(libraryId, id)}?revision=${revision}`, { method: 'DELETE' }),
    extractFile: (name: string, base64: string) => transport.request<{ text: string }>(`${base}/extract-file`, jsonRequest('POST', { name, base64 })),
    search: (q: string, libraryId: string | null, mode: KnowledgeSearchMode, signal: AbortSignal) => transport.request<KnowledgeMatch[]>(`${base}/search?${new URLSearchParams({ q, mode, ...(libraryId ? { libraryId } : {}) })}`, { signal }),
    listModels: () => transport.request<KnowledgeModelOption[]>(`${base}/models`),
    ask: (question: string, libraryId: string | null, modelId: string, mode: KnowledgeSearchMode, signal: AbortSignal) =>
      transport.request<KnowledgeAnswer>(`${base}/ask`, { ...jsonRequest('POST', { question, libraryId, modelId, mode }), signal }),
    listEmbeddingModels: () => transport.request<string[]>(`${base}/embedding-models`),
    getVectorStatus: (id: string) => transport.request<KnowledgeVectorStatus>(`${library(id)}/vector`),
    startVectorIndex: (id: string, model: string) => transport.request<{ running: boolean }>(`${library(id)}/vector`, jsonRequest('POST', { model })),
    getGraph: (id: string, query: string) => transport.request<KnowledgeGraphStatus>(`${library(id)}/graph?${new URLSearchParams({ q: query })}`),
    startGraphIndex: (id: string, model: string) => transport.request<{ running: boolean }>(`${library(id)}/graph`, jsonRequest('POST', { model })),
    getTeamHost: () => transport.request<KnowledgeTeamHostStatus>(`${team}/host`),
    startTeamHost: (input: KnowledgeTeamHostSettings) => transport.request<KnowledgeTeamHostStatus>(`${team}/host/start`, jsonRequest('POST', input)),
    stopTeamHost: () => transport.request<KnowledgeTeamHostStatus>(`${team}/host/stop`, jsonRequest('POST', {})),
    inviteTeamMember: (name: string) => transport.request<{ member: KnowledgeTeamMember; code: string }>(`${team}/host/invite`, jsonRequest('POST', { name })),
    revokeTeamMember: (id: string) => transport.request(`${team}/host/members/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    setTeamGrant: (memberId: string, libraryId: string, role: KnowledgeShareRole | null) => transport.request(`${team}/host/grants`, jsonRequest('PUT', { memberId, libraryId, role })),
    listTeamConnections: () => transport.request<KnowledgeTeamConnection[]>(`${team}/connections`),
    connectTeam: (code: string) => transport.request<KnowledgeTeamConnection>(`${team}/connect`, jsonRequest('POST', { code })),
    forgetTeam: (id: string) => transport.request(`${team}/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    listTeamLibraries: (connectionId: string) => teamRequest<KnowledgeTeamLibrary[]>('libraries', connectionId),
    listTeamDocuments: (connectionId: string, remoteLibraryId: string) => teamRequest<KnowledgeTeamDocument[]>('documents', connectionId, { remoteLibraryId }),
    searchTeamLibrary: (connectionId: string, remoteLibraryId: string, query: string) => teamRequest<KnowledgeTeamMatch[]>('search', connectionId, { remoteLibraryId, query }),
    getTeamDocument: (connectionId: string, remoteLibraryId: string, documentId: string) => teamRequest<KnowledgeTeamDocumentPreview>('document', connectionId, { remoteLibraryId, documentId }),
    editTeamDocument: (connectionId: string, remoteLibraryId: string, documentId: string, revision: number, text: string) =>
      teamRequest<KnowledgeTeamDocumentPreview>('edit-document', connectionId, { remoteLibraryId, documentId, revision, text }),
    addTeamDocument: (connectionId: string, remoteLibraryId: string, title: string, text: string) => teamRequest('add-document', connectionId, { remoteLibraryId, title, text }),
    removeTeamDocument: (connectionId: string, remoteLibraryId: string, documentId: string, revision: number) => teamRequest('remove-document', connectionId, { remoteLibraryId, documentId, revision }),
  };
}

export type KnowledgeApiClient = ReturnType<typeof createKnowledgeApiClient>;
