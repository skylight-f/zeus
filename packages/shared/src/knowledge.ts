export const knowledgeDocumentKinds = ['document', 'faq'] as const;
export type KnowledgeDocumentKind = (typeof knowledgeDocumentKinds)[number];

export const knowledgeTextExtensions = ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'log'] as const;
export const knowledgeImageExtensions = ['png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff', 'bmp', 'heic'] as const;
export const knowledgeFileExtensions = [...knowledgeTextExtensions, ...knowledgeImageExtensions, 'pdf', 'docx'] as const;
export const knowledgeDocumentTextLimit = 500_000;
export const knowledgeImportBatchLimit = 10;
export const knowledgeFileByteLimit = 2 * 1024 * 1024;
export const knowledgeScanByteLimit = 20 * 1024 * 1024;

export interface KnowledgeLibraryInput {
  name: string;
  description: string;
}

export interface KnowledgeLibrary extends KnowledgeLibraryInput {
  id: string;
  directoryPath: string | null;
  revision: number;
  documentCount: number;
  updatedAt: string;
}

export interface KnowledgeDocumentInput {
  title: string;
  kind: KnowledgeDocumentKind;
  content: string;
  tags: string[];
  sourceName: string | null;
}

export interface KnowledgeDocumentSummary extends Omit<KnowledgeDocumentInput, 'content'> {
  id: string;
  directoryFile: string | null;
  libraryId: string;
  revision: number;
  updatedAt: string;
}

export interface KnowledgeDocument extends KnowledgeDocumentSummary {
  content: string;
}

export interface KnowledgeMatch {
  documentId: string;
  libraryId: string;
  title: string;
  kind: KnowledgeDocumentKind;
  passage: number;
  excerpt: string;
}

export const knowledgeSearchModes = ['hybrid', 'semantic', 'keyword'] as const;
export type KnowledgeSearchMode = (typeof knowledgeSearchModes)[number];

export interface KnowledgeIndexProgress {
  indexed: number;
  total: number;
  running: boolean;
  error?: string;
}

export interface KnowledgeVectorStatus extends KnowledgeIndexProgress {
  model: string | null;
}

export interface KnowledgeRelation {
  subject: string;
  relation: string;
  object: string;
  evidence: string;
}

export interface KnowledgeGraphEdge extends KnowledgeRelation {
  documentId: string;
  libraryId: string;
  title: string;
  passage: number;
}

export interface KnowledgeGraphStatus extends KnowledgeIndexProgress {
  edges: KnowledgeGraphEdge[];
}

export const knowledgeShareRoles = ['viewer', 'editor', 'admin'] as const;
export type KnowledgeShareRole = (typeof knowledgeShareRoles)[number];

export interface KnowledgeTeamConnection {
  id: string;
  name: string;
  address: string;
  memberName: string;
}

export interface KnowledgeTeamHostSettings {
  name: string;
  address: string;
  port: number;
}

export interface KnowledgeTeamMember {
  id: string;
  name: string;
  expiresAt: string;
  joinedAt: string | null;
}

export interface KnowledgeTeamGrant {
  memberId: string;
  libraryId: string;
  role: KnowledgeShareRole;
}

export interface KnowledgeTeamHostStatus {
  running: boolean;
  settings: KnowledgeTeamHostSettings | null;
  addresses: Array<{ address: string; name: string }>;
  members: KnowledgeTeamMember[];
  grants: KnowledgeTeamGrant[];
}

export interface KnowledgeTeamLibrary {
  id: string;
  name: string;
  description: string;
  documentCount: number;
  role: KnowledgeShareRole;
}

export interface KnowledgeTeamDocument {
  id: string;
  title: string;
  kind: KnowledgeDocumentKind;
  revision: number;
}

export interface KnowledgeTeamDocumentPreview extends KnowledgeTeamDocument {
  text: string;
  editable: boolean;
}

export interface KnowledgeTeamMatch {
  documentId: string;
  title: string;
  excerpt: string;
  passage: number;
}

export interface KnowledgeAnswer {
  answer: string | null;
  sources: KnowledgeMatch[];
}

export interface KnowledgeModelOption {
  id: string;
  label: string;
}

/** 建库请求只返回库编号，目录扫描与落库在后台进行。 */
export interface KnowledgeDirectoryCreateResult {
  id: string;
}

/** 目录后台扫描的进度，供界面轮询并决定何时刷新资料列表。 */
export interface KnowledgeDirectoryProgress {
  running: boolean;
  indexed?: number;
  skipped?: number;
  error?: string;
}

export interface KnowledgeDirectorySync {
  id: string;
  indexed: number;
  skipped: number;
}
