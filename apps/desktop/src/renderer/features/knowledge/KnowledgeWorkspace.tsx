import type { KnowledgeAnswer, KnowledgeDirectoryProgress, KnowledgeDocument, KnowledgeDocumentInput, KnowledgeDocumentSummary, KnowledgeLibrary, KnowledgeMatch, KnowledgeModelOption, KnowledgeSearchMode } from '@astra/shared';
import { BookOpenIcon } from '@phosphor-icons/react/dist/csr/BookOpen';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText';
import { FolderOpenIcon } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { UploadSimpleIcon } from '@phosphor-icons/react/dist/csr/UploadSimple';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/Button.js';
import { ConfirmKnowledgeRemoval, DocumentEditor, DocumentPreview, ImportDocuments, LibraryEditor } from './KnowledgeDialogs.js';
import { KnowledgeGraph, KnowledgeVectorIndex } from './KnowledgeIndexes.js';
import { KnowledgeTeamsDialog } from './KnowledgeTeamsDialog.js';
import type { KnowledgeApiClient } from './knowledgeApiClient.js';
import './knowledge.css';

type View = 'documents' | 'search' | 'ask' | 'graph';
type Dialog =
  | { kind: 'library'; library?: KnowledgeLibrary }
  | { kind: 'teams' }
  | { kind: 'remove-library'; library: KnowledgeLibrary }
  | { kind: 'import'; libraryId: string }
  | { kind: 'document'; libraryId: string; document?: KnowledgeDocument }
  | { kind: 'remove-document'; document: KnowledgeDocument }
  | { kind: 'preview'; target: Pick<KnowledgeDocumentSummary, 'id' | 'libraryId' | 'title'> };

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function KnowledgeWorkspace({ client, language }: { client?: KnowledgeApiClient; language: 'zh-CN' | 'en-US' }) {
  if (client) return <KnowledgePanel client={client} language={language} />;
  return (
    <section className="knowledge-workspace">
      <h1>{language === 'zh-CN' ? '知识库' : 'Knowledge base'}</h1>
      <p role="status">{language === 'zh-CN' ? '正在打开知识库…' : 'Opening the knowledge base…'}</p>
    </section>
  );
}

function KnowledgePanel({ client, language }: { client: KnowledgeApiClient; language: 'zh-CN' | 'en-US' }) {
  const zh = language === 'zh-CN';
  const title = zh ? '知识库' : 'Knowledge base';
  const [revision, refresh] = useState(0);
  const [libraries, setLibraries] = useState<KnowledgeLibrary[]>();
  const [libraryId, setLibraryId] = useState('');
  const [listing, setListing] = useState<{ key: string; documents?: KnowledgeDocumentSummary[]; error?: string }>();
  const [view, setView] = useState<View>('documents');
  const [kind, setKind] = useState<'all' | KnowledgeDocumentSummary['kind']>('all');
  const [tag, setTag] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [listError, setListError] = useState('');
  const [directoryGeneration, checkDirectory] = useState(0);
  const [directoryProgress, setDirectoryProgress] = useState<{ key: string; progress?: KnowledgeDirectoryProgress; error?: string }>();
  const [librariesRevision, setLibrariesRevision] = useState(-1);
  const library = libraries?.find((entry) => entry.id === libraryId);
  const directoryId = library?.directoryPath ? library.id : undefined;
  const directoryKey = `${directoryId}:${directoryGeneration}`;
  const directoryState = directoryProgress?.key === directoryKey ? directoryProgress : undefined;
  const progress = directoryState?.progress;
  const directoryBusy = progress?.running === true;
  const libraryActionsDisabled = directoryBusy || librariesRevision !== revision;
  const docKey = `${libraryId}:${revision}`;
  const documentListing = listing?.key === docKey ? listing : undefined;
  const documents = documentListing?.documents;
  const tags = [...new Set(documents?.flatMap((document) => document.tags) ?? [])].sort((left, right) => left.localeCompare(right, language));
  const visibleDocuments = documents?.filter((document) => (kind === 'all' || kind === document.kind) && (!tags.includes(tag) || document.tags.includes(tag)));

  useEffect(() => {
    let active = true;
    void client
      .listLibraries()
      .then((rows) => {
        if (!active) return;
        setLibraries(rows);
        setLibrariesRevision(revision);
        setLibraryId((current) => (rows.some((entry) => entry.id === current) ? current : (rows[0]?.id ?? '')));
      })
      .catch((error: unknown) => {
        if (active) setListError(message(error, zh ? '无法读取知识库。' : 'Could not load libraries.'));
      });
    return () => {
      active = false;
    };
  }, [client, revision, zh]);

  useEffect(() => {
    if (!libraryId) return;
    let active = true;
    void client
      .listDocuments(libraryId)
      .then((rows) => {
        if (active) setListing({ key: docKey, documents: rows });
      })
      .catch((error: unknown) => {
        if (active) setListing({ key: docKey, error: message(error, zh ? '无法读取资料。' : 'Could not load documents.') });
      });
    return () => {
      active = false;
    };
  }, [client, docKey, libraryId, zh]);

  useEffect(() => {
    if (!directoryId) return;
    const id = directoryId;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const next = await client.getDirectoryProgress(id);
        if (!active) return;
        setDirectoryProgress({ key: directoryKey, progress: next });
        if (next.running) timer = setTimeout(() => void load(), 1600);
        else if (next.indexed !== undefined) refresh((value) => value + 1);
      } catch (error) {
        if (!active) return;
        setDirectoryProgress({ key: directoryKey, error: message(error, zh ? '无法读取索引进度。' : 'Could not read indexing progress.') });
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, directoryId, directoryKey, zh]);

  function reload() {
    setListError('');
    refresh((value) => value + 1);
  }

  function selectLibrary(id: string) {
    setLibraryId(id);
    setKind('all');
    setTag('');
    setListError('');
  }

  function openDocument(target: Pick<KnowledgeDocumentSummary, 'id' | 'libraryId' | 'title'>) {
    setDialog({ kind: 'preview', target });
  }

  async function saveLibrary(input: Parameters<KnowledgeApiClient['createLibrary']>[0], directoryPath: string, editing?: KnowledgeLibrary) {
    if (directoryPath) {
      const created = await client.createDirectoryLibrary(input, directoryPath);
      selectLibrary(created.id);
      setView('documents');
      reload();
      return;
    }
    const saved = editing ? await client.updateLibrary(editing.id, editing.revision, input) : await client.createLibrary(input);
    selectLibrary(saved.id);
    setView('documents');
    reload();
  }

  async function refreshDirectory(library: KnowledgeLibrary) {
    setListError('');
    try {
      const accepted = await client.refreshDirectory(library.id, library.revision);
      setDirectoryProgress({ key: `${library.id}:${directoryGeneration + 1}`, progress: accepted });
      checkDirectory((value) => value + 1);
    } catch (error) {
      setListError(message(error, zh ? '无法刷新目录。' : 'Could not refresh the folder.'));
      checkDirectory((value) => value + 1);
    }
  }

  async function saveDocuments(id: string, inputs: KnowledgeDocumentInput[]) {
    await client.addDocuments(id, inputs);
    reload();
  }

  const closeDialog = () => setDialog(null);
  const viewLabels: Record<View, string> = zh ? { documents: '资料', search: '检索', ask: '问答', graph: '知识图谱' } : { documents: 'Documents', search: 'Search', ask: 'Ask', graph: 'Knowledge graph' };
  return (
    <section className="knowledge-workspace" aria-label={title}>
      <header className="knowledge-heading">
        <h1>{title}</h1>
        <div className="knowledge-actions">
          <Button onClick={() => setDialog({ kind: 'teams' })}>{zh ? '团队共享' : 'Team sharing'}</Button>
          <Button variant="primary" onClick={() => setDialog({ kind: 'library' })}>
            <PlusIcon size={16} aria-hidden="true" />
            {zh ? '新建知识库' : 'New library'}
          </Button>
        </div>
      </header>
      {listError ? (
        <div className="knowledge-feedback" role="alert">
          <span>{listError}</span>
          <Button size="compact" onClick={reload}>
            {zh ? '重试' : 'Retry'}
          </Button>
        </div>
      ) : null}
      <div className="knowledge-layout">
        <nav className="knowledge-libraries" aria-label={zh ? '知识库列表' : 'Libraries'}>
          <div className="knowledge-library-label">{zh ? '本地知识库' : 'Local libraries'}</div>
          {libraries?.map((entry) => (
            <Button key={entry.id} unstyled aria-pressed={entry.id === libraryId} className="knowledge-library" onClick={() => selectLibrary(entry.id)}>
              {entry.directoryPath ? <FolderOpenIcon size={16} aria-hidden="true" /> : <BookOpenIcon size={16} aria-hidden="true" />}
              <span title={entry.name}>{entry.name}</span>
              <small>{entry.documentCount}</small>
            </Button>
          ))}
        </nav>
        <div className="knowledge-main">
          {!library ? (
            <div className="knowledge-empty" role="status">
              <BookOpenIcon size={35} aria-hidden="true" />
              <h2>{listError ? (zh ? '知识库暂时无法读取' : 'Libraries unavailable') : libraries?.length === 0 ? (zh ? '还没有知识库' : 'No libraries yet') : zh ? '正在读取知识库…' : 'Loading libraries…'}</h2>
              {libraries?.length === 0 ? <p>{zh ? '新建一个库，然后添加文档或常见问答。' : 'Create a library, then add documents or FAQs.'}</p> : null}
            </div>
          ) : (
            <>
              <header className="knowledge-library-heading">
                <div>
                  <h2>{library.name}</h2>
                  {library.description ? <p>{library.description}</p> : null}
                  {library.directoryPath ? (
                    <p className="knowledge-hint" title={library.directoryPath}>
                      {library.directoryPath}
                    </p>
                  ) : null}
                </div>
                <div className="knowledge-actions knowledge-library-controls">
                  {library.directoryPath ? (
                    <Button size="compact" disabled={libraryActionsDisabled || !directoryState} busyLabel={zh ? '正在提交…' : 'Starting…'} onClick={() => refreshDirectory(library)}>
                      {directoryBusy ? (zh ? '正在索引…' : 'Indexing…') : zh ? '刷新目录' : 'Refresh folder'}
                    </Button>
                  ) : null}
                  <details className="knowledge-library-menu">
                    <summary>
                      {zh ? '管理' : 'Manage'} <CaretDownIcon size={12} aria-hidden="true" />
                    </summary>
                    <div>
                      <Button
                        size="compact"
                        disabled={libraryActionsDisabled || Boolean(directoryId && !directoryState)}
                        onClick={(event) => {
                          event.currentTarget.closest('details')?.removeAttribute('open');
                          setDialog({ kind: 'library', library });
                        }}
                      >
                        {zh ? '编辑知识库' : 'Edit library'}
                      </Button>
                      <Button
                        size="compact"
                        variant="danger"
                        disabled={libraryActionsDisabled || Boolean(directoryId && !directoryState)}
                        onClick={(event) => {
                          event.currentTarget.closest('details')?.removeAttribute('open');
                          setDialog({ kind: 'remove-library', library });
                        }}
                      >
                        {zh ? '删除知识库' : 'Delete library'}
                      </Button>
                    </div>
                  </details>
                </div>
              </header>
              {directoryState?.error ? (
                <div className="knowledge-feedback" role="alert">
                  <span>{directoryState.error}</span>
                  <Button size="compact" onClick={() => checkDirectory((value) => value + 1)}>
                    {zh ? '重试读取进度' : 'Retry progress check'}
                  </Button>
                </div>
              ) : progress?.error ? (
                <p className="knowledge-error" role="alert">
                  {progress.error}
                </p>
              ) : progress?.running || progress?.indexed !== undefined ? (
                <p className="knowledge-directory-status knowledge-hint" role="status">
                  {progress.running ? (zh ? '正在扫描目录并提取文件内容。' : 'Scanning the folder and extracting file contents.') : zh ? `已索引 ${progress.indexed} 份文件` : `${progress.indexed} files indexed`}
                  {progress.skipped ? (zh ? `，${progress.skipped} 份无法提取，保留已有索引。` : `. Skipped ${progress.skipped} unreadable files and kept their existing entries.`) : null}
                </p>
              ) : null}
              <div className="knowledge-toolbar">
                <div className="knowledge-view-switch" role="group" aria-label={zh ? '知识库视图' : 'Library view'}>
                  {(Object.keys(viewLabels) as View[]).map((option) => (
                    <Button unstyled key={option} aria-pressed={view === option} onClick={() => setView(option)}>
                      {viewLabels[option]}
                    </Button>
                  ))}
                </div>
                {view === 'documents' ? (
                  <div className="knowledge-actions">
                    <Button onClick={() => setDialog({ kind: 'import', libraryId })}>
                      <UploadSimpleIcon size={15} aria-hidden="true" />
                      {zh ? '导入文件' : 'Import files'}
                    </Button>
                    <Button variant="primary" onClick={() => setDialog({ kind: 'document', libraryId })}>
                      <PlusIcon size={15} aria-hidden="true" />
                      {zh ? '新增资料' : 'Add document'}
                    </Button>
                  </div>
                ) : null}
              </div>
              {view === 'documents' ? (
                <section className="knowledge-documents" aria-label={viewLabels.documents}>
                  {documents?.length ? (
                    <div className="knowledge-filters">
                      <select
                        aria-label={zh ? '资料类型' : 'Document type'}
                        value={kind}
                        onChange={(event) => {
                          const value = event.target.value;
                          setKind(value === 'document' || value === 'faq' ? value : 'all');
                        }}
                      >
                        <option value="all">{zh ? '全部类型' : 'All types'}</option>
                        <option value="document">{zh ? '文档' : 'Document'}</option>
                        <option value="faq">FAQ</option>
                      </select>
                      {tags.length ? (
                        <select aria-label={zh ? '标签' : 'Tag'} value={tags.includes(tag) ? tag : ''} onChange={(event) => setTag(event.target.value)}>
                          <option value="">{zh ? '全部标签' : 'All tags'}</option>
                          {tags.map((entry) => (
                            <option key={entry}>{entry}</option>
                          ))}
                        </select>
                      ) : null}
                    </div>
                  ) : null}
                  {visibleDocuments?.length ? (
                    <ul className="knowledge-file-list">
                      {visibleDocuments.map((document) => (
                        <li key={document.id}>
                          <Button unstyled className="knowledge-file" aria-haspopup="dialog" onClick={() => openDocument(document)}>
                            <FileTextIcon size={20} aria-hidden="true" />
                            <span>
                              <strong>{document.title}</strong>
                              {document.sourceName ? <small>{document.sourceName}</small> : null}
                            </span>
                            <span className="knowledge-file-tags">{[document.kind === 'faq' ? 'FAQ' : zh ? '文档' : 'Document', ...document.tags].join(' · ')}</span>
                            <time dateTime={document.updatedAt}>{new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(new Date(document.updatedAt))}</time>
                          </Button>
                        </li>
                      ))}
                    </ul>
                  ) : documentListing?.error ? (
                    <div className="knowledge-empty" role="alert">
                      <p>{documentListing.error}</p>
                      <Button onClick={reload}>{zh ? '重试' : 'Retry'}</Button>
                    </div>
                  ) : directoryBusy || !documents ? (
                    <div className="knowledge-empty" role="status">
                      <p>{directoryBusy ? (zh ? '索引完成后将显示资料。' : 'Documents will appear after indexing.') : zh ? '正在读取资料…' : 'Loading documents…'}</p>
                    </div>
                  ) : documents.length ? (
                    <div className="knowledge-empty">
                      <p role="status">{zh ? '没有匹配的资料。' : 'No matching documents.'}</p>
                      <Button
                        onClick={() => {
                          setKind('all');
                          setTag('');
                        }}
                      >
                        {zh ? '清除筛选' : 'Clear filters'}
                      </Button>
                    </div>
                  ) : (
                    <div className="knowledge-empty">
                      <FileTextIcon size={32} aria-hidden="true" />
                      <h2>{zh ? '暂无资料' : 'No documents yet'}</h2>
                      <p>
                        {library.directoryPath
                          ? zh
                            ? '将文件放入关联目录后刷新，也可以直接导入文件或新增资料。'
                            : 'Add files to the linked folder and refresh, or add documents directly.'
                          : zh
                            ? '导入本地文件，或新增文档与常见问答。'
                            : 'Import local files or add a document or FAQ.'}
                      </p>
                    </div>
                  )}
                </section>
              ) : view === 'graph' ? (
                <KnowledgeGraph key={docKey} client={client} libraryId={libraryId} zh={zh} openDocument={openDocument} />
              ) : (
                <>
                  {view === 'search' ? <KnowledgeVectorIndex key={docKey} client={client} libraryId={libraryId} zh={zh} /> : null}
                  <KnowledgeQuery key={`${libraryId}:${view}`} client={client} libraryId={libraryId} mode={view} zh={zh} openDocument={openDocument} />
                </>
              )}
            </>
          )}
        </div>
      </div>
      {dialog?.kind === 'library' ? <LibraryEditor zh={zh} library={dialog.library} onClose={closeDialog} onSave={(input, directoryPath) => saveLibrary(input, directoryPath, dialog.library)} /> : null}
      {dialog?.kind === 'teams' ? <KnowledgeTeamsDialog client={client} libraries={libraries ?? []} selectedLibrary={libraryId} zh={zh} close={closeDialog} /> : null}
      {dialog?.kind === 'import' ? <ImportDocuments zh={zh} client={client} onClose={closeDialog} onSave={(inputs) => saveDocuments(dialog.libraryId, inputs)} /> : null}
      {dialog?.kind === 'document' ? (
        <DocumentEditor
          zh={zh}
          document={dialog.document}
          onClose={closeDialog}
          onSave={async (input) => {
            if (dialog.document) {
              await client.updateDocument(dialog.libraryId, dialog.document.id, dialog.document.revision, input);
              reload();
            } else await saveDocuments(dialog.libraryId, [input]);
          }}
        />
      ) : null}
      {dialog?.kind === 'preview' ? (
        <OpenDocument
          key={dialog.target.id}
          client={client}
          zh={zh}
          target={dialog.target}
          onClose={closeDialog}
          onEdit={(document) => setDialog({ kind: 'document', libraryId: document.libraryId, document })}
          onRemove={(document) => setDialog({ kind: 'remove-document', document })}
        />
      ) : null}
      {dialog?.kind === 'remove-library' ? (
        <ConfirmKnowledgeRemoval
          zh={zh}
          title={zh ? '删除知识库' : 'Delete library'}
          description={
            dialog.library.directoryPath
              ? zh
                ? `删除「${dialog.library.name}」及 Astra 中的资料和索引？源目录和文件会保留。`
                : `Delete “${dialog.library.name}” and its Astra documents and index? Files in the source folder are kept.`
              : zh
                ? `删除「${dialog.library.name}」及其中所有资料？`
                : `Delete “${dialog.library.name}” and all its documents?`
          }
          onClose={closeDialog}
          onRemove={async () => {
            await client.deleteLibrary(dialog.library.id, dialog.library.revision);
            reload();
          }}
        />
      ) : null}
      {dialog?.kind === 'remove-document' ? (
        <ConfirmKnowledgeRemoval
          zh={zh}
          title={zh ? '删除资料' : 'Delete document'}
          description={zh ? `删除「${dialog.document.title}」？` : `Delete “${dialog.document.title}”?`}
          onClose={closeDialog}
          onRemove={async () => {
            await client.deleteDocument(dialog.document.libraryId, dialog.document.id, dialog.document.revision);
            reload();
          }}
        />
      ) : null}
    </section>
  );
}

function OpenDocument({
  client,
  zh,
  target,
  onClose,
  onEdit,
  onRemove,
}: {
  client: KnowledgeApiClient;
  zh: boolean;
  target: Pick<KnowledgeDocumentSummary, 'id' | 'libraryId' | 'title'>;
  onClose(): void;
  onEdit(document: KnowledgeDocument): void;
  onRemove(document: KnowledgeDocument): void;
}) {
  const [document, setDocument] = useState<KnowledgeDocument>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void client
      .getDocument(target.libraryId, target.id)
      .then((record) => {
        if (active) setDocument(record);
      })
      .catch((reason: unknown) => {
        if (active) setError(message(reason, zh ? '无法读取资料。' : 'Could not load document.'));
      });
    return () => {
      active = false;
    };
  }, [client, target.id, target.libraryId, zh]);
  return (
    <DocumentPreview
      zh={zh}
      title={target.title}
      document={document}
      message={<p role={error ? 'alert' : 'status'}>{error || (zh ? '正在读取资料…' : 'Loading document…')}</p>}
      onClose={onClose}
      onEdit={() => {
        if (document) onEdit(document);
      }}
      onRemove={() => {
        if (document) onRemove(document);
      }}
    />
  );
}

function KnowledgeQuery({
  client,
  libraryId,
  mode,
  zh,
  openDocument,
}: {
  client: KnowledgeApiClient;
  libraryId: string;
  mode: 'search' | 'ask';
  zh: boolean;
  openDocument(target: Pick<KnowledgeDocumentSummary, 'id' | 'libraryId' | 'title'>): void;
}) {
  const ask = mode === 'ask';
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [searchMode, setSearchMode] = useState<KnowledgeSearchMode>('hybrid');
  const [modelId, setModelId] = useState('');
  const [models, setModels] = useState<KnowledgeModelOption[]>();
  const [result, setResult] = useState<KnowledgeAnswer>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [modelError, setModelError] = useState('');
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!ask) return;
    let active = true;
    void client
      .listModels()
      .then((entries) => {
        if (active) setModels(entries);
      })
      .catch((reason: unknown) => {
        if (active) setModelError(message(reason, zh ? '无法读取模型。' : 'Could not load models.'));
      });
    return () => {
      active = false;
    };
  }, [ask, client, zh]);

  useEffect(() => () => abort.current?.abort(), []);

  async function submit() {
    if (abort.current || !query.trim() || (ask && !modelId)) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      const scope = all ? null : libraryId;
      const response = ask ? await client.ask(query, scope, modelId, searchMode, controller.signal) : { answer: null, sources: await client.search(query, scope, searchMode, controller.signal) };
      if (!controller.signal.aborted) setResult(response);
    } catch (failure) {
      if (!controller.signal.aborted) setError(message(failure, zh ? '操作失败，请重试。' : 'Could not complete the request.'));
    } finally {
      abort.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function openSource(source: KnowledgeMatch) {
    openDocument({ id: source.documentId, libraryId: source.libraryId, title: source.title });
  }

  return (
    <section className="knowledge-query" aria-label={ask ? (zh ? '问答' : 'Ask') : zh ? '检索' : 'Search'}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {ask ? (
          <>
            <label className="knowledge-model">
              <span>{zh ? '回答模型' : 'Answer model'}</span>
              <select required value={modelId} disabled={busy || !models?.length} onChange={(event) => setModelId(event.target.value)}>
                <option value="">{zh ? '选择模型' : 'Choose a model'}</option>
                {models?.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label}
                  </option>
                ))}
              </select>
            </label>
            <p className="knowledge-hint" role={modelError ? 'alert' : undefined}>
              {modelError ||
                (models?.length === 0
                  ? zh
                    ? '请先在「设置 → 模型」配置文本模型。'
                    : 'Configure a text model in Settings → Models.'
                  : zh
                    ? '提问时，问题和匹配的资料片段会发送给所选模型。'
                    : 'Your question and matching excerpts are sent to the selected model.')}
            </p>
          </>
        ) : null}
        <div className="knowledge-query-row">
          <input
            type={ask ? 'text' : 'search'}
            maxLength={ask ? 600 : 300}
            value={query}
            disabled={busy}
            aria-label={ask ? (zh ? '问题' : 'Question') : zh ? '检索词' : 'Search terms'}
            placeholder={ask ? (zh ? '根据资料提问…' : 'Ask about your documents…') : zh ? '检索标题、标签或正文…' : 'Search titles, tags, or text…'}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button type="submit" variant="primary" busy={busy} disabled={!query.trim() || (ask && !modelId)}>
            <MagnifyingGlassIcon size={15} aria-hidden="true" />
            {ask ? (zh ? '提问' : 'Ask') : zh ? '检索' : 'Search'}
          </Button>
        </div>
        <div className="knowledge-actions knowledge-search-options">
          <select aria-label={zh ? '检索方式' : 'Retrieval method'} value={searchMode} disabled={busy} onChange={(event) => setSearchMode(event.target.value as KnowledgeSearchMode)}>
            <option value="hybrid">{zh ? '混合检索' : 'Hybrid search'}</option>
            <option value="semantic">{zh ? '向量检索' : 'Vector search'}</option>
            <option value="keyword">{zh ? '关键词检索' : 'Keyword search'}</option>
          </select>
          <label className="knowledge-scope">
            <input type="checkbox" checked={all} disabled={busy} onChange={(event) => setAll(event.target.checked)} />
            {zh ? '检索全部知识库' : 'Search all libraries'}
          </label>
        </div>
      </form>
      {busy ? <p role="status">{ask ? (zh ? '正在生成答案…' : 'Generating an answer…') : zh ? '正在检索…' : 'Searching…'}</p> : null}
      {error ? (
        <p className="knowledge-error" role="alert">
          {error}
        </p>
      ) : null}
      {result && !result.sources.length ? <p role="status">{zh ? '未找到相关资料。' : 'No relevant documents found.'}</p> : null}
      {result?.answer ? (
        <div className="knowledge-text knowledge-answer" aria-label={zh ? '答案' : 'Answer'}>
          {result.answer.split(/(\[\d+\])/u).map((part, index) => {
            const citation = /^\[(\d+)\]$/u.exec(part);
            const source = citation ? result.sources[Number(citation[1]) - 1] : undefined;
            return source ? (
              <Button unstyled className="knowledge-citation" key={index} title={source.title} aria-haspopup="dialog" onClick={() => openSource(source)}>
                {part}
              </Button>
            ) : (
              part
            );
          })}
        </div>
      ) : null}
      {result?.sources.length ? (
        <section className="knowledge-results" aria-label={ask ? (zh ? '引用资料' : 'Sources') : zh ? '检索结果' : 'Search results'}>
          <h3>{ask ? (zh ? '引用资料' : 'Sources') : zh ? '检索结果' : 'Search results'}</h3>
          {result.sources.map((source, index) => (
            <article key={`${source.documentId}:${source.passage}`}>
              <Button unstyled className="knowledge-result-title" aria-haspopup="dialog" onClick={() => openSource(source)}>
                {ask ? `[${index + 1}] ` : ''}
                {source.title}
              </Button>
              <p className="knowledge-text">{source.excerpt}</p>
            </article>
          ))}
        </section>
      ) : null}
    </section>
  );
}
