import type { KnowledgeAnswer, KnowledgeDirectoryProgress, KnowledgeDocument, KnowledgeDocumentInput, KnowledgeDocumentSummary, KnowledgeLibrary, KnowledgeMatch, KnowledgeModelOption, KnowledgeSearchMode } from '@astra/shared';
import { ArrowLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowLeft';
import { ChatCircleTextIcon } from '@phosphor-icons/react/dist/csr/ChatCircleText';
import { GraphIcon } from '@phosphor-icons/react/dist/csr/Graph';
import { BookOpenIcon } from '@phosphor-icons/react/dist/csr/BookOpen';
import { InfoIcon } from '@phosphor-icons/react/dist/csr/Info';
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText';
import { FolderOpenIcon } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { UploadSimpleIcon } from '@phosphor-icons/react/dist/csr/UploadSimple';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { AstraSelect } from '../../AstraSelect.js';
import { ModalPortal } from '../../ui/ModalPortal.js';
import { KnowledgeDocumentTree } from './KnowledgeDocumentTree.js';
import { Button } from '../../ui/Button.js';
import { ConfirmKnowledgeRemoval, DocumentEditor, DocumentPreview, type DocumentTarget, ImportDocuments, LibraryEditor } from './KnowledgeDialogs.js';
import { KnowledgeGraph, KnowledgeVectorIndex } from './KnowledgeIndexes.js';
import { KnowledgeTeamsDialog } from './KnowledgeTeamsDialog.js';
import type { KnowledgeApiClient } from './knowledgeApiClient.js';
import { knowledgeTextMatches } from './knowledgeFileText.js';
import './knowledge.css';

type View = 'documents' | 'search' | 'ask' | 'graph';
type Dialog =
  | { kind: 'library'; library?: KnowledgeLibrary }
  | { kind: 'teams' }
  | { kind: 'info' }
  | { kind: 'remove-library'; library: KnowledgeLibrary }
  | { kind: 'import'; libraryId: string }
  | { kind: 'document'; libraryId: string; document?: KnowledgeDocument }
  | { kind: 'remove-document'; document: KnowledgeDocument }
  | { kind: 'preview'; target: DocumentTarget };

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

function DirectoryStatus({ progress, zh }: { progress: KnowledgeDirectoryProgress; zh: boolean }) {
  const { running, stage, indexed = 0, skipped = 0, total, error } = progress;
  if (!running && !error && progress.indexed === undefined) return null;
  const label = stage === 'scans' ? (zh ? '正在识别图片和 PDF' : 'Reading images and PDFs') : zh ? '正在索引文档' : 'Indexing documents';
  return (
    <div className="knowledge-directory-status knowledge-hint" role={error ? 'alert' : 'status'}>
      {error ? <span className="knowledge-error">{error}</span> : null}
      {running ? (
        <div className="knowledge-directory-progress">
          <span>{total ? label : zh ? '正在扫描目录…' : 'Scanning folder…'}</span>
          <progress aria-label={zh ? '目录索引进度' : 'Folder indexing progress'} value={total ? indexed + skipped : undefined} max={total || 1} />
          {total ? (
            <span>
              {indexed + skipped} / {total}
            </span>
          ) : null}
        </div>
      ) : null}
      {total || !running ? (
        <span>
          {zh ? `已索引 ${indexed} 份文件` : `${indexed} files indexed`}
          {skipped ? (zh ? `，跳过 ${skipped} 份空文件或无法提取的文件，已有索引保留。` : `. Skipped ${skipped} empty or unreadable files and kept their existing entries.`) : null}
        </span>
      ) : null}
    </div>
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
  const [selectedId, setSelectedId] = useState('');
  const [documentFilter, setDocumentFilter] = useState('');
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
  const batchRevision = directoryBusy ? progress.revision : undefined;
  const libraryActionsDisabled = directoryBusy || librariesRevision !== revision || Boolean(directoryId && !directoryState);
  const docKey = `${libraryId}:${revision}`;
  const documentListing = listing?.key === docKey ? listing : undefined;
  const documents = documentListing?.documents;
  const tags = useMemo(() => [...new Set(documents?.flatMap((document) => document.tags) ?? [])].sort((left, right) => left.localeCompare(right, language)), [documents, language]);
  const activeTag = tags.includes(tag) ? tag : '';
  const filterText = documentFilter.trim().toLocaleLowerCase(language);
  const hasFilters = Boolean(filterText || activeTag || kind !== 'all');
  const visibleDocuments = useMemo(
    () =>
      documents?.filter(
        (document) =>
          (kind === 'all' || kind === document.kind) &&
          (!activeTag || document.tags.includes(activeTag)) &&
          (!filterText || [document.title, document.sourceName, ...document.tags].some((value) => value?.toLocaleLowerCase(language).includes(filterText))),
      ),
    [documents, kind, activeTag, filterText, language],
  );
  const selected = visibleDocuments?.find((document) => document.id === selectedId) ?? visibleDocuments?.[0];
  const dateFormat = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });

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
  }, [batchRevision, client, docKey, libraryId, zh]);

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

  function clearDocumentFilters() {
    setDocumentFilter('');
    setKind('all');
    setTag('');
  }

  function selectLibrary(id: string) {
    if (id === libraryId) return;
    setLibraryId(id);
    setSelectedId('');
    setView('documents');
    clearDocumentFilters();
    setListError('');
  }

  function openDocument(target: DocumentTarget) {
    setDialog({ kind: 'preview', target });
  }

  async function saveLibrary(input: Parameters<KnowledgeApiClient['createLibrary']>[0], directoryPath: string, editing?: KnowledgeLibrary) {
    if (directoryPath) {
      const created = await client.createDirectoryLibrary(input, directoryPath);
      selectLibrary(created.id);
      reload();
      return;
    }
    const saved = editing ? await client.updateLibrary(editing.id, editing.revision, input) : await client.createLibrary(input);
    selectLibrary(saved.id);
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
    setView('documents');
    setSelectedId('');
    clearDocumentFilters();
    reload();
  }

  const closeDialog = () => setDialog(null);
  const viewLabels: Record<View, string> = zh ? { documents: '资料', search: '检索', ask: '问答', graph: '知识图谱' } : { documents: 'Documents', search: 'Search', ask: 'Ask', graph: 'Knowledge graph' };
  const toolsLabel = zh ? '知识库工具' : 'Library tools';
  const tools = [
    { value: 'search', label: viewLabels.search, icon: <MagnifyingGlassIcon size={16} /> },
    { value: 'ask', label: viewLabels.ask, icon: <ChatCircleTextIcon size={16} /> },
    { value: 'graph', label: viewLabels.graph, icon: <GraphIcon size={16} /> },
  ] as const;
  const documentPath = [library?.name, selected?.sourceName?.split('/').join(' / ') ?? selected?.title].filter(Boolean).join(' / ');
  return (
    <section className="knowledge-workspace" aria-label={title}>
      {listError ? (
        <div className="knowledge-feedback" role="alert">
          <span>{listError}</span>
          <Button size="compact" onClick={reload}>
            {zh ? '重试' : 'Retry'}
          </Button>
        </div>
      ) : null}
      <div className="knowledge-layout">
        <nav className="knowledge-sidebar" aria-label={zh ? '文档目录' : 'Document explorer'}>
          <header className="knowledge-heading">
            <h1>{title}</h1>
            {library ? (
              <div className="knowledge-actions">
                <Button size="compact" aria-label={zh ? '导入文件' : 'Import files'} title={zh ? '导入文件' : 'Import files'} onClick={() => setDialog({ kind: 'import', libraryId })}>
                  <UploadSimpleIcon size={16} aria-hidden="true" />
                </Button>
                <Button size="compact" aria-label={zh ? '新增资料' : 'Add document'} title={zh ? '新增资料' : 'Add document'} onClick={() => setDialog({ kind: 'document', libraryId })}>
                  <PlusIcon size={16} aria-hidden="true" />
                </Button>
              </div>
            ) : null}
          </header>
          {library ? (
            <div className="knowledge-view-switch knowledge-shortcuts" role="group" aria-label={zh ? '知识库快捷入口' : 'Library shortcuts'}>
              {tools.map(({ value, label, icon }) => (
                <Button key={value} unstyled aria-pressed={view === value} aria-label={label} onClick={() => setView(value)}>
                  {icon}
                  {value === 'graph' ? (zh ? '图谱' : 'Graph') : label}
                </Button>
              ))}
            </div>
          ) : null}
          {documents?.length ? (
            <div className="knowledge-filters">
              <input
                type="search"
                aria-label={zh ? '筛选资料列表' : 'Filter document list'}
                placeholder={zh ? '筛选标题、路径或标签…' : 'Filter title, path or tag…'}
                value={documentFilter}
                onChange={(event) => setDocumentFilter(event.target.value)}
              />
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
                <select aria-label={zh ? '标签' : 'Tag'} value={activeTag} onChange={(event) => setTag(event.target.value)}>
                  <option value="">{zh ? '全部标签' : 'All tags'}</option>
                  {tags.map((entry) => (
                    <option key={entry}>{entry}</option>
                  ))}
                </select>
              ) : null}
              {hasFilters ? (
                <Button size="compact" onClick={clearDocumentFilters}>
                  {zh ? '清除筛选' : 'Clear filters'}
                </Button>
              ) : null}
              <span className="knowledge-filter-count" role="status">
                {zh ? `匹配 ${visibleDocuments?.length} / ${documents.length} 份资料` : `${visibleDocuments?.length} of ${documents.length} documents`}
              </span>
            </div>
          ) : null}

          <div className="knowledge-tree" key={libraryId}>
            {selected && visibleDocuments ? (
              <KnowledgeDocumentTree
                key={hasFilters ? 'filtered' : 'all'}
                documents={visibleDocuments}
                selected={selected}
                filtered={hasFilters}
                zh={zh}
                onSelect={(id) => {
                  setSelectedId(id);
                  setView('documents');
                }}
              />
            ) : null}
          </div>
          <footer className="knowledge-library-switch">
            {library ? (
              <>
                <AstraSelect
                  size="regular"
                  ariaLabel={zh ? '切换知识库' : 'Switch library'}
                  value={libraryId}
                  triggerTitle={library.name}
                  searchable={(libraries?.length ?? 0) > 6}
                  options={(libraries ?? []).map((entry) => ({
                    value: entry.id,
                    label: entry.name,
                    icon: entry.directoryPath ? <FolderOpenIcon size={16} /> : <BookOpenIcon size={16} />,
                    showIconInTrigger: true,
                  }))}
                  onChange={selectLibrary}
                />
                <Button size="compact" aria-label={zh ? '知识库信息' : 'Library information'} title={zh ? '知识库信息' : 'Library information'} onClick={() => setDialog({ kind: 'info' })}>
                  <InfoIcon size={17} aria-hidden="true" />
                </Button>
              </>
            ) : null}
            <Button size="compact" aria-label={zh ? '新建知识库' : 'New library'} title={zh ? '新建知识库' : 'New library'} onClick={() => setDialog({ kind: 'library' })}>
              <PlusIcon size={16} aria-hidden="true" />
              {!library ? (zh ? '新建知识库' : 'New library') : null}
            </Button>
          </footer>
        </nav>
        <div className="knowledge-main">
          <div className="knowledge-toolbar">
            {library && view !== 'documents' ? (
              <div className="knowledge-actions">
                <Button size="compact" onClick={() => setView('documents')}>
                  <ArrowLeftIcon size={14} aria-hidden="true" />
                  {zh ? '返回资料' : 'Back to documents'}
                </Button>
                <strong>{viewLabels[view]}</strong>
              </div>
            ) : (
              <span className="knowledge-path" title={documentPath}>
                {documentPath}
              </span>
            )}
            <div className="knowledge-actions">
              {library ? (
                <AstraSelect<View>
                  className="knowledge-tools"
                  size="regular"
                  ariaLabel={toolsLabel}
                  triggerLabel={toolsLabel}
                  searchable={false}
                  value={view}
                  options={[{ value: 'documents', label: viewLabels.documents, icon: <FileTextIcon size={16} /> }, ...tools]}
                  onChange={setView}
                />
              ) : null}
              {library?.directoryPath ? (
                <Button size="compact" disabled={libraryActionsDisabled} busyLabel={zh ? '正在提交…' : 'Starting…'} onClick={() => refreshDirectory(library)}>
                  {directoryBusy ? (zh ? '正在索引…' : 'Indexing…') : zh ? '刷新目录' : 'Refresh folder'}
                </Button>
              ) : null}
              <Button size="compact" onClick={() => setDialog({ kind: 'teams' })}>
                {zh ? '团队共享' : 'Team sharing'}
              </Button>
            </div>
          </div>
          {!library ? (
            <div className="knowledge-empty" role="status">
              <BookOpenIcon size={35} aria-hidden="true" />
              <h2>{listError ? (zh ? '知识库暂时无法读取' : 'Libraries unavailable') : libraries?.length === 0 ? (zh ? '还没有知识库' : 'No libraries yet') : zh ? '正在读取知识库…' : 'Loading libraries…'}</h2>
              {libraries?.length === 0 ? <p>{zh ? '新建一个库，然后添加文档或常见问答。' : 'Create a library, then add documents or FAQs.'}</p> : null}
            </div>
          ) : (
            <>
              {directoryState?.error ? (
                <div className="knowledge-feedback" role="alert">
                  <span>{directoryState.error}</span>
                  <Button size="compact" onClick={() => checkDirectory((value) => value + 1)}>
                    {zh ? '重试读取进度' : 'Retry progress check'}
                  </Button>
                </div>
              ) : progress ? (
                <DirectoryStatus progress={progress} zh={zh} />
              ) : null}

              {/* 使用工具时保留正文的滚动位置和查找状态。 */}
              <section className="knowledge-documents" hidden={view !== 'documents'} aria-label={viewLabels.documents}>
                {selected ? (
                  <OpenDocument
                    key={`${libraryId}:${selected.id}:${selected.revision}`}
                    client={client}
                    zh={zh}
                    target={selected}
                    inline
                    onClose={closeDialog}
                    onEdit={(document) => setDialog({ kind: 'document', libraryId, document })}
                    onRemove={(document) => setDialog({ kind: 'remove-document', document })}
                  />
                ) : documentListing?.error ? (
                  <div className="knowledge-empty" role="alert">
                    <p>{documentListing.error}</p>
                    <Button onClick={reload}>{zh ? '重试' : 'Retry'}</Button>
                  </div>
                ) : !documents || (directoryBusy && !documents.length) ? (
                  <div className="knowledge-empty" role="status">
                    <p>{directoryBusy ? (zh ? '资料会分批显示，已完成的资料可以立即检索。' : 'Documents appear in batches and can be searched immediately.') : zh ? '正在读取资料…' : 'Loading documents…'}</p>
                  </div>
                ) : documents.length ? (
                  <div className="knowledge-empty">
                    <p>{zh ? '没有匹配的资料。' : 'No matching documents.'}</p>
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
              {view === 'graph' ? <KnowledgeGraph key={docKey} client={client} libraryId={libraryId} zh={zh} openDocument={openDocument} /> : null}
              {/* 同一库内保留两个视图各自的草稿和结果，切库时一并清空。 */}
              {(['search', 'ask'] as const).map((mode) => (
                <KnowledgeQuery key={`${libraryId}:${mode}`} active={view === mode} client={client} libraries={libraries ?? []} libraryId={libraryId} revision={revision} mode={mode} zh={zh} openDocument={openDocument}>
                  {mode === 'search' ? <KnowledgeVectorIndex key={docKey} client={client} libraryId={libraryId} zh={zh} /> : null}
                </KnowledgeQuery>
              ))}
            </>
          )}
        </div>
      </div>
      {dialog?.kind === 'info' && library ? (
        <ModalPortal onDismiss={closeDialog} role="dialog" aria-label={zh ? '知识库信息' : 'Library information'}>
          <section className="knowledge-preview knowledge-info astra-solid-form-surface">
            <header>
              <h2>{zh ? '知识库信息' : 'Library information'}</h2>
              <Button size="compact" onClick={closeDialog}>
                {zh ? '关闭' : 'Close'}
              </Button>
            </header>
            <h3>{library.name}</h3>
            {library.description ? <p>{library.description}</p> : null}
            {library.directoryPath ? <p className="knowledge-hint">{library.directoryPath}</p> : null}
            <p className="knowledge-hint">
              {zh
                ? `${documents?.length ?? library.documentCount} 份资料 · 更新于 ${dateFormat.format(new Date(library.updatedAt))}`
                : `${documents?.length ?? library.documentCount} documents · Updated ${dateFormat.format(new Date(library.updatedAt))}`}
            </p>
            <footer>
              <Button variant="danger" disabled={libraryActionsDisabled} onClick={() => setDialog({ kind: 'remove-library', library })}>
                {zh ? '删除知识库' : 'Delete library'}
              </Button>
              <Button disabled={libraryActionsDisabled} onClick={() => setDialog({ kind: 'library', library })}>
                {zh ? '编辑知识库' : 'Edit library'}
              </Button>
            </footer>
          </section>
        </ModalPortal>
      ) : null}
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
          key={`${dialog.target.libraryId}:${dialog.target.id}`}
          client={client}
          zh={zh}
          target={dialog.target}
          libraryName={libraries?.find((entry) => entry.id === dialog.target.libraryId)?.name}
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
            selectLibrary('');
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
  inline,
  libraryName,
  onClose,
  onEdit,
  onRemove,
}: {
  client: KnowledgeApiClient;
  zh: boolean;
  target: DocumentTarget;
  inline?: boolean;
  libraryName?: string;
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
      inline={inline}
      zh={zh}
      title={document?.title ?? target.title}
      excerpt={target.excerpt}
      libraryName={libraryName}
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
  active,
  libraries,
  revision,
  client,
  libraryId,
  mode,
  zh,
  openDocument,
  children,
}: {
  active: boolean;
  libraries: KnowledgeLibrary[];
  revision: number;
  client: KnowledgeApiClient;
  libraryId: string;
  mode: 'search' | 'ask';
  zh: boolean;
  openDocument(target: DocumentTarget): void;
  children?: ReactNode;
}) {
  const ask = mode === 'ask';
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [searchMode, setSearchMode] = useState<KnowledgeSearchMode>('hybrid');
  const [modelId, setModelId] = useState('');
  const [models, setModels] = useState<KnowledgeModelOption[]>();
  const [result, setResult] = useState<KnowledgeAnswer & { query: string; all: boolean; revision: number; searchMode: KnowledgeSearchMode; modelId: string }>();
  const [busy, setBusy] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [error, setError] = useState('');
  const [modelError, setModelError] = useState('');
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!ask || !active) return;
    let current = true;
    void client
      .listModels()
      .then((entries) => {
        if (!current) return;
        setModels(entries);
        setModelError('');
        setModelId((id) => (entries.some((entry) => entry.id === id) ? id : ''));
      })
      .catch((reason: unknown) => {
        if (current) setModelError(message(reason, zh ? '无法读取模型。' : 'Could not load models.'));
      });
    return () => {
      current = false;
    };
  }, [active, ask, client, zh]);

  useEffect(() => () => abort.current?.abort(), [active]);

  if (!active) return null;
  const changed = result && (result.query !== query.trim() || result.all !== all || result.searchMode !== searchMode || result.modelId !== modelId);

  async function submit() {
    if (abort.current || !query.trim() || (ask && !modelId)) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setCancelled(false);
    setError('');
    setResult(undefined);
    try {
      const scope = all ? null : libraryId;
      const response = ask ? await client.ask(query, scope, modelId, searchMode, controller.signal) : { answer: null, sources: await client.search(query, scope, searchMode, controller.signal) };
      if (!controller.signal.aborted) setResult({ ...response, query: query.trim(), all, revision, searchMode, modelId });
    } catch (failure) {
      if (!controller.signal.aborted) setError(message(failure, zh ? '操作失败，请重试。' : 'Could not complete the request.'));
    } finally {
      if (abort.current === controller) {
        if (controller.signal.aborted) setCancelled(true);
        abort.current = null;
        setBusy(false);
      }
    }
  }

  function cancel() {
    abort.current?.abort();
    abort.current = null;
    setBusy(false);
    setCancelled(true);
  }

  function openSource(source: KnowledgeMatch) {
    openDocument({ id: source.documentId, libraryId: source.libraryId, title: source.title, excerpt: source.excerpt });
  }

  return (
    <section className="knowledge-query" aria-label={ask ? (zh ? '问答' : 'Ask') : zh ? '检索' : 'Search'}>
      <form
        onChange={() => {
          setCancelled(false);
          setError('');
        }}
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
          {busy ? <Button onClick={cancel}>{zh ? '取消' : 'Cancel'}</Button> : null}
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
      {children}
      {busy ? <p role="status">{ask ? (zh ? '正在生成答案…' : 'Generating an answer…') : zh ? '正在检索…' : 'Searching…'}</p> : null}
      {cancelled ? <p role="status">{zh ? '已取消，可以修改后重新提交。' : 'Cancelled. You can edit and submit again.'}</p> : null}
      {error ? (
        <p className="knowledge-error" role="alert">
          {error}
        </p>
      ) : null}
      {changed && result ? (
        <p role="status" className="knowledge-hint knowledge-text">
          {zh ? `条件已更改，下方仍是「${result.query}」的上次结果。` : `Inputs changed. Showing previous results for “${result.query}”.`}
        </p>
      ) : result && result.revision !== revision ? (
        <p role="status" className="knowledge-hint">
          {zh ? '资料已更新，重新提交可获取最新结果。' : 'Documents changed. Submit again to refresh these results.'}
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
          <h3>
            {ask ? (zh ? '引用资料' : 'Sources') : zh ? '检索结果' : 'Search results'} · {result.sources.length}
          </h3>
          {result.sources.map((source, index) => (
            <article key={`${source.documentId}:${source.passage}`}>
              <Button unstyled className="knowledge-result-title" aria-haspopup="dialog" onClick={() => openSource(source)}>
                {ask ? `[${index + 1}] ` : ''}
                {source.title}
              </Button>
              <div className="knowledge-result-meta">
                {result.all && <span>{libraries.find((entry) => entry.id === source.libraryId)?.name ?? (zh ? '未知知识库' : 'Unknown library')}</span>}
                <span>{zh ? `片段 ${source.passage + 1}` : `Passage ${source.passage + 1}`}</span>
              </div>
              <p className="knowledge-text">
                <ResultExcerpt text={source.excerpt} query={result.query} />
              </p>
            </article>
          ))}
        </section>
      ) : null}
    </section>
  );
}

/** 很长的片段从命中处附近开始展示，语义命中则保留片段开头。 */
function ResultExcerpt({ text, query }: { text: string; query: string }) {
  const hit = knowledgeTextMatches(text, query).next().value;
  if (!hit) return text;
  const before = Array.from(text.slice(0, hit.index).replace(/\s+/gu, ' '));
  return (
    <>
      {before.length > 40 ? '…' : ''}
      {before.slice(-40).join('')}
      <mark>{hit[0]}</mark>
      {text.slice(hit.index + hit[0].length)}
    </>
  );
}
