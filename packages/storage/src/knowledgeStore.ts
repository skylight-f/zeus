import { createHash, randomUUID } from 'node:crypto';
import type { KnowledgeDocument, KnowledgeDocumentInput, KnowledgeDocumentSummary, KnowledgeGraphEdge, KnowledgeLibrary, KnowledgeLibraryInput, KnowledgeMatch, KnowledgeRelation } from '@astra/shared';
import type { AstraDatabasePort } from './databasePort.js';

const migrationId = '20261211_local_knowledge';
const schema = `
  CREATE TABLE knowledge_libraries (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    description TEXT NOT NULL,
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE knowledge_documents (
    id TEXT PRIMARY KEY NOT NULL,
    library_id TEXT NOT NULL REFERENCES knowledge_libraries(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('document','faq')),
    content TEXT NOT NULL,
    tags_json TEXT NOT NULL CHECK(json_valid(tags_json)),
    source_name TEXT,
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX knowledge_documents_library ON knowledge_documents(library_id, updated_at DESC, id);
  CREATE VIRTUAL TABLE knowledge_passages USING fts5(
    title, body, tags, library_id UNINDEXED, document_id UNINDEXED, ordinal UNINDEXED, tokenize='trigram'
  );
`;
const directorySchema = `
  ALTER TABLE knowledge_libraries ADD COLUMN directory_path TEXT;
  CREATE UNIQUE INDEX knowledge_libraries_directory ON knowledge_libraries(directory_path) WHERE directory_path IS NOT NULL;
  ALTER TABLE knowledge_documents ADD COLUMN directory_file TEXT;
  CREATE UNIQUE INDEX knowledge_documents_directory_file ON knowledge_documents(library_id, directory_file) WHERE directory_file IS NOT NULL;
`;
const retrievalSchema = `
  CREATE TABLE knowledge_vector_models (
    library_id TEXT PRIMARY KEY REFERENCES knowledge_libraries(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    digest TEXT NOT NULL
  );
  CREATE TABLE knowledge_vectors (
    document_id TEXT NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    embedding BLOB NOT NULL,
    PRIMARY KEY (document_id, ordinal)
  );
  CREATE TABLE knowledge_graph_passages (
    document_id TEXT NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    relations TEXT NOT NULL CHECK (json_valid(relations)),
    PRIMARY KEY (document_id, ordinal)
  );
`;
const teamSchema = `
  CREATE TABLE knowledge_team_host (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    name TEXT NOT NULL,
    address TEXT NOT NULL,
    port INTEGER NOT NULL,
    certificate TEXT NOT NULL,
    key_ref TEXT NOT NULL
  );
  CREATE TABLE knowledge_team_members (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    joined_at TEXT
  );
  CREATE TABLE knowledge_team_grants (
    member_id TEXT NOT NULL REFERENCES knowledge_team_members(id) ON DELETE CASCADE,
    library_id TEXT NOT NULL REFERENCES knowledge_libraries(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('viewer', 'editor', 'admin')),
    PRIMARY KEY (member_id, library_id)
  );
  CREATE INDEX knowledge_team_grants_library ON knowledge_team_grants(library_id);
  CREATE TABLE knowledge_team_connections (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    address TEXT NOT NULL,
    member_name TEXT NOT NULL
  );
`;

export function migrateKnowledgeSchema(db: AstraDatabasePort): void {
  for (const [id, sql, description] of [
    [migrationId, schema, '本地知识库、文档和全文索引'],
    ['20261211_knowledge_directories', directorySchema, '本地知识库目录关联'],
    ['20261211_knowledge_retrieval', retrievalSchema, '本地向量索引与知识图谱'],
    ['20261211_knowledge_native_teams', teamSchema, 'Astra 知识库成员、授权和主机连接'],
    ['20261213_knowledge_directory_digest', 'ALTER TABLE knowledge_documents ADD COLUMN directory_digest TEXT;', '复用已成功提取的目录文件正文'],
  ] as const) {
    const checksum = `sha256:${createHash('sha256').update(sql).digest('hex')}`;
    db.transaction(() => {
      const previous = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id = ?', [id]);
      if (previous) {
        if (previous.checksum !== checksum) throw new Error('本地知识库迁移定义与账本不一致。');
        return;
      }
      db.execute(sql);
      db.execute('INSERT INTO schema_migrations(migration_id, description, checksum, applied_at) VALUES (?, ?, ?, ?)', [id, description, checksum, new Date().toISOString()]);
    });
  }
}

export class KnowledgeStoreError extends Error {
  constructor(
    readonly statusCode: 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type DocumentRow = Omit<KnowledgeDocumentSummary, 'tags'> & { tagsJson: string };
const documentColumns = 'id, library_id AS libraryId, title, kind, tags_json AS tagsJson, source_name AS sourceName, directory_file AS directoryFile, revision, updated_at AS updatedAt';
const passageFields = 'p.document_id AS documentId, p.library_id AS libraryId, p.title, d.kind, p.ordinal AS passage, p.body AS excerpt';
const passageFrom = 'FROM knowledge_passages p JOIN knowledge_documents d ON d.id = p.document_id';

export interface KnowledgeVectorModel {
  model: string;
  digest: string;
}

type IndexType = 'vector' | 'graph';
const indexTables = { vector: 'knowledge_vectors', graph: 'knowledge_graph_passages' } as const;
type IndexPassage = KnowledgeMatch & { revision: number };
type IndexValue<T> = Pick<IndexPassage, 'documentId' | 'passage' | 'revision'> & { value: T };

function readDocument<Row extends DocumentRow>({ tagsJson, ...row }: Row) {
  return { ...row, tags: JSON.parse(tagsJson) as string[] };
}

const stopWords = new Set(['a', 'an', 'and', 'are', 'can', 'do', 'does', 'how', 'is', 'of', 'the', 'to', 'what', 'when', 'where', 'which', 'with', '如何', '怎么', '什么', '哪些', '是否', '可以', '请问']);
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

function queryTerms(text: string): string[] {
  const words = [...segmenter.segment(text.toLowerCase())].filter(({ isWordLike, segment }) => isWordLike && segment.length >= 2 && !stopWords.has(segment)).map(({ segment }) => segment);
  return words.length ? [...new Set(words)].slice(0, 10) : [text.toLowerCase()];
}

function makePassages(content: string): string[] {
  const characters = Array.from(content);
  const passages: string[] = [];
  for (let i = 0; i < characters.length; i += 840) {
    const passage = characters
      .slice(i, i + 1000)
      .join('')
      .trim();
    if (passage) passages.push(passage);
    if (i + 1000 >= characters.length) break;
  }
  return passages;
}

export class KnowledgeRepository {
  constructor(private readonly db: AstraDatabasePort) {}

  listLibraries(): KnowledgeLibrary[] {
    return this.db.select<KnowledgeLibrary>(`SELECT l.id, l.name, l.description, l.directory_path AS directoryPath, l.revision, l.updated_at AS updatedAt,
      (SELECT count(*) FROM knowledge_documents WHERE library_id = l.id) AS documentCount
      FROM knowledge_libraries l ORDER BY l.name COLLATE NOCASE, l.id`);
  }

  private requireLibrary(id: string, revision?: number) {
    const found = this.db.get<{ revision: number; directoryPath: string | null }>('SELECT revision, directory_path AS directoryPath FROM knowledge_libraries WHERE id = ?', [id]);
    if (!found) throw new KnowledgeStoreError(404, 'ASTRA_KNOWLEDGE_LIBRARY_NOT_FOUND', '知识库不存在。');
    if (revision !== undefined && found.revision !== revision) throw new KnowledgeStoreError(409, 'ASTRA_KNOWLEDGE_REVISION_CHANGED', '知识库已修改，请刷新后重试。');
    return found;
  }

  requireDirectory(id: string, revision: number): string {
    const { directoryPath } = this.requireLibrary(id, revision);
    if (!directoryPath) throw new KnowledgeStoreError(409, 'ASTRA_KNOWLEDGE_NO_DIRECTORY', '这个知识库没有关联本地目录。');
    return directoryPath;
  }

  saveLibrary(input: KnowledgeLibraryInput, existing?: { id: string; revision: number }): string {
    return this.db.durableTransactionSync(() => {
      if (existing) this.requireLibrary(existing.id, existing.revision);
      const id = existing?.id ?? randomUUID();
      this.writeLibrary(id, input);
      return id;
    });
  }

  /** 只创建目录库元数据，文档由后台分批写入。 */
  createDirectoryLibrary(input: KnowledgeLibraryInput, directoryPath: string): string {
    return this.db.durableTransactionSync(() => {
      if (this.db.get('SELECT id FROM knowledge_libraries WHERE directory_path = ?', [directoryPath])) {
        throw new KnowledgeStoreError(409, 'ASTRA_KNOWLEDGE_DUPLICATE_DIRECTORY', '这个目录已经关联到知识库。');
      }
      const id = randomUUID();
      this.writeLibrary(id, input, directoryPath);
      return id;
    });
  }

  private writeLibrary(id: string, input: KnowledgeLibraryInput, directoryPath: string | null = null) {
    if (this.db.get('SELECT id FROM knowledge_libraries WHERE name = ? AND id <> ?', [input.name, id])) {
      throw new KnowledgeStoreError(409, 'ASTRA_KNOWLEDGE_DUPLICATE_LIBRARY', '已经有同名知识库。');
    }
    this.db.execute(
      `INSERT INTO knowledge_libraries(id, name, description, directory_path, revision, updated_at) VALUES (?, ?, ?, ?, 1, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, revision = revision + 1, updated_at = excluded.updated_at`,
      [id, input.name, input.description, directoryPath, new Date().toISOString()],
    );
  }

  directoryDigests(id: string, revision: number) {
    this.requireDirectory(id, revision);
    const rows = this.db.select<{ path: string; digest: string }>('SELECT directory_file AS path, directory_digest AS digest FROM knowledge_documents WHERE library_id = ? AND directory_file IS NOT NULL AND directory_digest IS NOT NULL', [
      id,
    ]);
    return new Map(rows.map(({ path, digest }) => [path, digest]));
  }

  saveDirectoryBatch(id: string, revision: number, batch: ReadonlyMap<string, { input: KnowledgeDocumentInput; digest: string }>): number {
    return this.db.durableTransactionSync(() => {
      this.requireDirectory(id, revision);
      const now = new Date().toISOString();
      for (const [path, { input, digest }] of batch) {
        const current = this.db.get<{ id: string; content: string }>('SELECT id, content FROM knowledge_documents WHERE library_id = ? AND directory_file = ?', [id, path]);
        if (!current) {
          this.insertDocument(id, input, now, path, digest);
          continue;
        }
        if (current.content !== input.content) this.writeDocument(id, current.id, input, now);
        this.db.execute('UPDATE knowledge_documents SET directory_digest = ? WHERE id = ?', [digest, current.id]);
      }
      this.db.execute('UPDATE knowledge_libraries SET revision = revision + 1, updated_at = ? WHERE id = ?', [now, id]);
      return revision + 1;
    });
  }

  /** 只有完整扫描成功才能清理失效路径。提取失败的文件仍在清单内，保留原文和索引。 */
  finishDirectorySync(id: string, revision: number, paths: ReadonlySet<string>): number {
    return this.db.durableTransactionSync(() => {
      this.requireDirectory(id, revision);
      const current = this.db.select<{ id: string; path: string }>('SELECT id, directory_file AS path FROM knowledge_documents WHERE library_id = ? AND directory_file IS NOT NULL', [id]);
      const removed = current.filter((file) => !paths.has(file.path));
      if (!removed.length) return revision;
      // 全文表的 document_id 没有索引，合并清理避免每移除一份资料都扫描整张表。
      const ids = JSON.stringify(removed.map((file) => file.id));
      this.db.execute('DELETE FROM knowledge_passages WHERE library_id = ? AND document_id IN (SELECT value FROM json_each(?))', [id, ids]);
      this.db.execute('DELETE FROM knowledge_documents WHERE library_id = ? AND id IN (SELECT value FROM json_each(?))', [id, ids]);
      this.db.execute('UPDATE knowledge_libraries SET revision = revision + 1, updated_at = ? WHERE id = ?', [new Date().toISOString(), id]);
      return revision + 1;
    });
  }

  deleteLibrary(id: string, revision: number): void {
    this.db.durableTransactionSync(() => {
      this.requireLibrary(id, revision);
      this.db.execute('DELETE FROM knowledge_passages WHERE library_id = ?', [id]);
      this.db.execute('DELETE FROM knowledge_libraries WHERE id = ?', [id]);
    });
  }

  listDocuments(libraryId: string): KnowledgeDocumentSummary[] {
    this.requireLibrary(libraryId);
    return this.db.select<DocumentRow>(`SELECT ${documentColumns} FROM knowledge_documents WHERE library_id = ? ORDER BY updated_at DESC, id`, [libraryId]).map(readDocument);
  }

  getDocument(libraryId: string, id: string): KnowledgeDocument {
    const row = this.db.get<DocumentRow & { content: string }>(`SELECT ${documentColumns}, content FROM knowledge_documents WHERE library_id = ? AND id = ?`, [libraryId, id]);
    if (!row) throw new KnowledgeStoreError(404, 'ASTRA_KNOWLEDGE_DOCUMENT_NOT_FOUND', '资料不存在。');
    return readDocument(row);
  }

  private insertPassages(libraryId: string, id: string, input: KnowledgeDocumentInput): void {
    const tags = input.tags.join(' ');
    makePassages(input.content).forEach((passage, ordinal) => {
      this.db.execute('INSERT INTO knowledge_passages(title, body, tags, library_id, document_id, ordinal) VALUES (?, ?, ?, ?, ?, ?)', [input.title, passage, tags, libraryId, id, ordinal + 1]);
    });
  }

  addDocuments(libraryId: string, inputs: readonly KnowledgeDocumentInput[]): void {
    this.db.durableTransactionSync(() => {
      this.requireLibrary(libraryId);
      const now = new Date().toISOString();
      for (const input of inputs) this.insertDocument(libraryId, input, now);
    });
  }

  private insertDocument(libraryId: string, input: KnowledgeDocumentInput, now: string, directoryFile: string | null = null, digest: string | null = null) {
    const id = randomUUID();
    this.db.execute(
      `INSERT INTO knowledge_documents(id, library_id, title, kind, content, tags_json, source_name, directory_file, directory_digest, revision, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [id, libraryId, input.title, input.kind, input.content, JSON.stringify(input.tags), input.sourceName, directoryFile, digest, now],
    );
    this.insertPassages(libraryId, id, input);
  }

  updateDocument(libraryId: string, id: string, revision: number, input: KnowledgeDocumentInput): void {
    this.db.durableTransactionSync(() => {
      this.requireEditableDocument(libraryId, id, revision);
      this.writeDocument(libraryId, id, input, new Date().toISOString());
    });
  }

  private writeDocument(libraryId: string, id: string, input: KnowledgeDocumentInput, now: string) {
    this.db.execute(
      `UPDATE knowledge_documents SET title = ?, kind = ?, content = ?, tags_json = ?, source_name = ?, revision = revision + 1, updated_at = ?
      WHERE id = ? AND library_id = ?`,
      [input.title, input.kind, input.content, JSON.stringify(input.tags), input.sourceName, now, id, libraryId],
    );
    this.db.execute('DELETE FROM knowledge_passages WHERE document_id = ?', [id]);
    this.db.execute('DELETE FROM knowledge_vectors WHERE document_id = ?', [id]);
    this.db.execute('DELETE FROM knowledge_graph_passages WHERE document_id = ?', [id]);
    this.insertPassages(libraryId, id, input);
  }

  private requireEditableDocument(libraryId: string, id: string, revision: number) {
    const document = this.getDocument(libraryId, id);
    if (document.revision !== revision) throw new KnowledgeStoreError(409, 'ASTRA_KNOWLEDGE_REVISION_CHANGED', '资料已修改，请刷新后重试。');
    if (document.directoryFile) throw new KnowledgeStoreError(409, 'ASTRA_KNOWLEDGE_DIRECTORY_DOCUMENT', '请修改源目录中的文件，再刷新知识库。');
  }

  deleteDocument(libraryId: string, id: string, revision: number): void {
    this.db.durableTransactionSync(() => {
      this.requireEditableDocument(libraryId, id, revision);
      this.removeDocument(libraryId, id);
    });
  }

  private removeDocument(libraryId: string, id: string) {
    this.db.execute('DELETE FROM knowledge_passages WHERE document_id = ?', [id]);
    this.db.execute('DELETE FROM knowledge_documents WHERE id = ? AND library_id = ?', [id, libraryId]);
  }

  vectorModels(libraryId: string | null): Array<KnowledgeVectorModel & { libraryId: string }> {
    return this.db.select(`SELECT library_id AS libraryId, model, digest FROM knowledge_vector_models${libraryId ? ' WHERE library_id = ?' : ''}`, libraryId ? [libraryId] : []);
  }

  setVectorModel(libraryId: string, spec: KnowledgeVectorModel): void {
    this.db.durableTransactionSync(() => {
      this.requireLibrary(libraryId);
      const existing = this.vectorModels(libraryId)[0];
      if (existing?.model === spec.model && existing.digest === spec.digest) return;
      this.db.execute('DELETE FROM knowledge_vectors WHERE document_id IN (SELECT id FROM knowledge_documents WHERE library_id = ?)', [libraryId]);
      this.db.execute('INSERT INTO knowledge_vector_models (library_id, model, digest) VALUES (?, ?, ?) ON CONFLICT(library_id) DO UPDATE SET model = excluded.model, digest = excluded.digest', [libraryId, spec.model, spec.digest]);
    });
  }

  indexCounts(libraryId: string, type: IndexType): { indexed: number; total: number } {
    this.requireLibrary(libraryId);
    return (
      this.db.get<{ indexed: number; total: number }>(
        `SELECT count(i.document_id) AS indexed, count(*) AS total ${passageFrom}
       LEFT JOIN ${indexTables[type]} i ON i.document_id = d.id AND i.ordinal = p.ordinal AND i.revision = d.revision
       WHERE p.library_id = ?`,
        [libraryId],
      ) ?? { indexed: 0, total: 0 }
    );
  }

  unindexedPassages(libraryId: string, type: IndexType, limit: number): IndexPassage[] {
    return this.db.select<IndexPassage>(
      `SELECT ${passageFields}, d.revision ${passageFrom} LEFT JOIN ${indexTables[type]} i
       ON i.document_id = d.id AND i.ordinal = p.ordinal AND i.revision = d.revision
       WHERE p.library_id = ? AND i.document_id IS NULL ORDER BY d.updated_at DESC, d.id, p.ordinal LIMIT ?`,
      [libraryId, limit],
    );
  }

  writeVectors(libraryId: string, values: IndexValue<Uint8Array>[]): void {
    this.writeDerivedIndex(libraryId, 'vector', 'embedding', values);
  }

  writeGraph(libraryId: string, values: IndexValue<KnowledgeRelation[]>[]): void {
    this.writeDerivedIndex(
      libraryId,
      'graph',
      'relations',
      values.map(({ value, ...position }) => ({ ...position, value: JSON.stringify(value) })),
    );
  }

  private writeDerivedIndex(libraryId: string, type: IndexType, column: 'embedding' | 'relations', values: IndexValue<Uint8Array | string>[]): void {
    this.db.durableTransactionSync(() => {
      this.requireLibrary(libraryId);
      for (const { documentId, passage, revision, value } of values) {
        this.db.execute(
          `INSERT OR IGNORE INTO ${indexTables[type]} (document_id, ordinal, revision, ${column})
          SELECT id, ?, revision, ? FROM knowledge_documents WHERE library_id = ? AND id = ? AND revision = ?`,
          [passage, value, libraryId, documentId, revision],
        );
      }
    });
  }

  vectorMatches(libraryIds: readonly string[], vector: Float32Array, limit: number): KnowledgeMatch[] {
    if (!libraryIds.length) return [];
    type VectorRow = { rowId: number; documentId: string; passage: number; embedding: Uint8Array };
    let cursor = 0;
    let best: Array<{ documentId: string; passage: number; score: number }> = [];
    for (;;) {
      const rows = this.db.select<VectorRow>(
        `SELECT v.rowid AS rowId, v.document_id AS documentId, v.ordinal AS passage, v.embedding
        FROM knowledge_vectors v JOIN knowledge_documents d ON d.id = v.document_id AND d.revision = v.revision
        WHERE v.rowid > ? AND d.library_id IN (${libraryIds.map(() => '?').join(',')}) ORDER BY v.rowid LIMIT 500`,
        [cursor, ...libraryIds],
      );
      if (!rows.length) break;
      cursor = rows[rows.length - 1].rowId;
      for (const { documentId, passage, embedding } of rows) {
        if (embedding.byteLength !== vector.byteLength) continue;
        const stored = new DataView(embedding.buffer, embedding.byteOffset, embedding.byteLength);
        let score = 0;
        for (let index = 0; index < vector.length; index++) score += vector[index] * stored.getFloat32(index * 4, true);
        if (score > 0.35) best.push({ documentId, passage, score });
      }
      best = best.sort((left, right) => right.score - left.score || left.documentId.localeCompare(right.documentId) || left.passage - right.passage).slice(0, limit);
    }
    return best.flatMap(({ documentId, passage }) => {
      const match = this.db.get<KnowledgeMatch>(`SELECT ${passageFields} ${passageFrom} WHERE p.document_id = ? AND p.ordinal = ?`, [documentId, passage]);
      return match ? [match] : [];
    });
  }

  graphEdges(libraryId: string, query: string, limit: number): KnowledgeGraphEdge[] {
    this.requireLibrary(libraryId);
    return this.db.select<KnowledgeGraphEdge>(
      `SELECT d.id AS documentId, d.library_id AS libraryId, d.title, g.ordinal AS passage,
      value ->> '$.subject' AS subject, value ->> '$.relation' AS relation, value ->> '$.object' AS object, value ->> '$.evidence' AS evidence
      FROM knowledge_graph_passages g JOIN knowledge_documents d ON g.document_id = d.id AND g.revision = d.revision, json_each(g.relations)
      WHERE d.library_id = ? AND instr(lower((value ->> '$.subject') || ' ' || (value ->> '$.relation') || ' ' || (value ->> '$.object')), lower(?)) > 0
      ORDER BY d.updated_at DESC, d.id, g.ordinal, json_each.key LIMIT ?`,
      [libraryId, query, limit],
    );
  }

  search(libraryId: string | null, query: string, limit: number): KnowledgeMatch[] {
    if (libraryId) this.requireLibrary(libraryId);
    const terms = queryTerms(query);
    const long = terms.filter((term) => [...term].length >= 3);
    const short = terms.filter((term) => [...term].length < 3);
    const scope = libraryId ? ' AND p.library_id = ?' : '';
    const scopeArgs = libraryId ? [libraryId] : [];
    const matches = new Map<string, KnowledgeMatch>();
    const append = (rows: KnowledgeMatch[]) => rows.forEach((row) => matches.set(`${row.documentId}:${row.passage}`, row));
    if (long.length) {
      const expression = long.map((term) => `"${term.replaceAll('"', '""')}"`).join(' OR ');
      append(
        this.db.select<KnowledgeMatch>(
          `SELECT ${passageFields} ${passageFrom} WHERE knowledge_passages MATCH ?${scope}
        ORDER BY bm25(knowledge_passages, 3.0, 1.0, 2.0), p.document_id, p.ordinal LIMIT ?`,
          [expression, ...scopeArgs, limit],
        ),
      );
    }
    if (short.length) {
      // trigram 不能召回两字词。匹配和排名使用绑定参数，不解释查询里的 SQL 或 FTS 运算符。
      const score = short.map(() => '(3 * (instr(lower(p.title), ?) > 0) + (instr(lower(p.body), ?) > 0) + 2 * (instr(lower(p.tags), ?) > 0))').join(' + ');
      append(
        this.db.select<KnowledgeMatch>(
          `SELECT documentId, libraryId, title, kind, passage, excerpt FROM
        (SELECT ${passageFields}, ${score} AS score ${passageFrom} WHERE 1 = 1${scope})
        WHERE score > 0 ORDER BY score DESC, documentId, passage LIMIT ?`,
          [...short.flatMap((term) => [term, term, term]), ...scopeArgs, limit],
        ),
      );
    }
    return [...matches.values()].slice(0, limit);
  }
}
