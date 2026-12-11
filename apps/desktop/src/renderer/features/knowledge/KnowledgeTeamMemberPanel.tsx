import { knowledgeDocumentTextLimit, type KnowledgeTeamConnection, type KnowledgeTeamDocument, type KnowledgeTeamDocumentPreview, type KnowledgeTeamLibrary, type KnowledgeTeamMatch } from '@astra/shared';
import { useEffect, useState } from 'react';
import { Button } from '../../ui/Button.js';
import { teamRoleLabel, useTeamAction } from './knowledgeTeamUi.js';
import type { KnowledgeApiClient } from './knowledgeApiClient.js';

export function KnowledgeTeamMemberPanel({ client, zh }: { client: KnowledgeApiClient; zh: boolean }) {
  const [connections, setConnections] = useState<KnowledgeTeamConnection[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [code, setCode] = useState('');
  const [libraries, setLibraries] = useState<KnowledgeTeamLibrary[]>();
  const [opened, setOpened] = useState<KnowledgeTeamLibrary>();
  const { busy, error, run, setError } = useTeamAction(zh);
  const selected = connections.find(({ id }) => id === selectedId);

  useEffect(() => {
    let subscribed = true;
    void client
      .listTeamConnections()
      .then((value) => {
        if (subscribed) setConnections(value);
      })
      .catch((failure: unknown) => {
        if (subscribed) setError(failure instanceof Error ? failure.message : zh ? '无法读取团队连接。' : 'Could not load team connections.');
      });
    return () => {
      subscribed = false;
    };
  }, [client, setError, zh]);

  async function connect() {
    const connection = await client.connectTeam(code);
    setConnections((current) => [...current.filter(({ id }) => id !== connection.id), connection]);
    setCode('');
    setSelectedId(connection.id);
    setOpened(undefined);
    setLibraries(await client.listTeamLibraries(connection.id));
  }

  function select(id: string) {
    setSelectedId(id);
    setOpened(undefined);
    setLibraries(undefined);
    if (id) void run(async () => setLibraries(await client.listTeamLibraries(id)));
  }

  return (
    <div className="knowledge-team-stack">
      <form
        className="knowledge-team-form"
        onSubmit={(event) => {
          event.preventDefault();
          void run(connect);
        }}
      >
        <label>
          {zh ? 'Astra 团队邀请' : 'Astra team invitation'}
          <textarea rows={3} maxLength={8000} value={code} onChange={(event) => setCode(event.target.value)} placeholder={zh ? '粘贴托管主机生成的邀请代码' : 'Paste the invitation from the host'} />
        </label>
        <Button variant="primary" type="submit" busy={busy} disabled={!code.trim()}>
          {zh ? '加入团队' : 'Join team'}
        </Button>
      </form>
      {connections.length ? (
        <div className="knowledge-actions knowledge-team-controls">
          <label>
            {zh ? '团队连接' : 'Team connection'}{' '}
            <select value={selectedId} onChange={(event) => select(event.target.value)} disabled={busy}>
              <option value="">{zh ? '选择团队主机' : 'Select a team host'}</option>
              {connections.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name} · {entry.memberName} · {entry.address}
                </option>
              ))}
            </select>
          </label>
          {selected ? (
            <>
              <Button disabled={busy} onClick={() => select(selected.id)}>
                {zh ? '刷新共享库' : 'Refresh shared libraries'}
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await client.forgetTeam(selected.id);
                    setSelectedId('');
                    setOpened(undefined);
                    setLibraries(undefined);
                    setConnections((current) => current.filter(({ id }) => id !== selected.id));
                  })
                }
              >
                {zh ? '移除本机连接' : 'Remove connection'}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      {selected && opened ? <TeamLibrary key={`${selected.id}:${opened.id}`} client={client} connectionId={selected.id} library={opened} zh={zh} back={() => setOpened(undefined)} /> : null}
      {selected && !opened && libraries ? (
        libraries.length ? (
          <ul className="knowledge-team-list">
            {libraries.map((entry) => (
              <li key={entry.id}>
                <Button onClick={() => setOpened(entry)}>{entry.name}</Button>
                <span>
                  {teamRoleLabel(entry.role, zh)} · {entry.documentCount}
                </span>
                {entry.description ? <small>{entry.description}</small> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">{zh ? '主机尚未给你授权知识库。' : 'The host has not granted you access to a library yet.'}</p>
        )
      ) : null}
      {error ? (
        <p className="knowledge-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function TeamLibrary({ client, connectionId, library, zh, back }: { client: KnowledgeApiClient; connectionId: string; library: KnowledgeTeamLibrary; zh: boolean; back(): void }) {
  const [docs, setDocs] = useState<KnowledgeTeamDocument[]>();
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<KnowledgeTeamMatch[]>();
  const [current, setCurrent] = useState<KnowledgeTeamDocumentPreview>();
  const [draft, setDraft] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { busy, error, run, setError } = useTeamAction(zh);

  useEffect(() => {
    let subscribed = true;
    void client
      .listTeamDocuments(connectionId, library.id)
      .then((value) => {
        if (subscribed) setDocs(value);
      })
      .catch((failure: unknown) => {
        if (subscribed) setError(failure instanceof Error ? failure.message : zh ? '无法读取共享资料。' : 'Could not load shared documents.');
      });
    return () => {
      subscribed = false;
    };
  }, [client, connectionId, library.id, setError, zh]);

  function open(id: string) {
    void run(async () => {
      setCurrent(await client.getTeamDocument(connectionId, library.id, id));
      setDraft(undefined);
      setConfirmDelete(false);
    });
  }

  function save() {
    if (!draft?.trim()) return;
    void run(async () => {
      if (creating) {
        await client.addTeamDocument(connectionId, library.id, title, draft);
        setDocs(await client.listTeamDocuments(connectionId, library.id));
        setMatches(undefined);
        setCreating(false);
      } else if (current) {
        setCurrent(await client.editTeamDocument(connectionId, library.id, current.id, current.revision, draft));
      }
      setDraft(undefined);
    });
  }

  return (
    <section className="knowledge-team-stack" aria-label={library.name}>
      <div className="knowledge-actions knowledge-team-controls">
        <Button disabled={busy} onClick={back}>
          {zh ? '返回共享库' : 'Back to shared libraries'}
        </Button>
        <strong>{library.name}</strong>
        <span>{teamRoleLabel(library.role, zh)}</span>
      </div>
      {current ? (
        <div className="knowledge-actions knowledge-team-controls">
          <Button
            size="compact"
            disabled={busy}
            onClick={() => {
              setCurrent(undefined);
              setDraft(undefined);
              setConfirmDelete(false);
            }}
          >
            {zh ? '返回资料' : 'Back to documents'}
          </Button>
          <strong>{current.title}</strong>
          {current.editable && draft === undefined ? (
            <Button
              disabled={busy}
              onClick={() => {
                setDraft(current.text);
                setConfirmDelete(false);
              }}
            >
              {zh ? '编辑正文' : 'Edit text'}
            </Button>
          ) : null}
          {current.editable && library.role === 'admin' && draft === undefined && !confirmDelete ? (
            <Button variant="danger" disabled={busy} onClick={() => setConfirmDelete(true)}>
              {zh ? '删除资料' : 'Delete document'}
            </Button>
          ) : null}
        </div>
      ) : null}
      {confirmDelete && current ? (
        <div className="knowledge-actions knowledge-team-controls">
          <span>{zh ? '从托管主机删除这份资料？' : 'Delete this document from the host?'}</span>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await client.removeTeamDocument(connectionId, library.id, current.id, current.revision);
                setCurrent(undefined);
                setConfirmDelete(false);
                setMatches(undefined);
                setDocs(await client.listTeamDocuments(connectionId, library.id));
              })
            }
          >
            {zh ? '确认删除' : 'Confirm deletion'}
          </Button>
          <Button disabled={busy} onClick={() => setConfirmDelete(false)}>
            {zh ? '取消' : 'Cancel'}
          </Button>
        </div>
      ) : null}
      {draft !== undefined ? (
        <form
          className="knowledge-team-form"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          {creating ? (
            <label>
              {zh ? '资料标题' : 'Document title'}
              <input required value={title} maxLength={160} onChange={(event) => setTitle(event.target.value)} />
            </label>
          ) : null}
          <label>
            {zh ? '资料正文' : 'Document text'}
            <textarea value={draft} maxLength={knowledgeDocumentTextLimit} rows={9} onChange={(event) => setDraft(event.target.value)} />
          </label>
          <div className="knowledge-actions">
            <Button type="submit" variant="primary" disabled={!draft.trim() || (creating && !title.trim())} busy={busy}>
              {zh ? '保存到主机' : 'Save to host'}
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setDraft(undefined);
                setCreating(false);
              }}
            >
              {zh ? '取消编辑' : 'Cancel edit'}
            </Button>
          </div>
        </form>
      ) : current ? (
        <div className="knowledge-text knowledge-preview-content">{current.text}</div>
      ) : (
        <>
          <form
            className="knowledge-query-row"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => setMatches(await client.searchTeamLibrary(connectionId, library.id, query)));
            }}
          >
            <input
              type="search"
              aria-label={zh ? '检索共享知识库' : 'Search shared library'}
              value={query}
              maxLength={300}
              disabled={busy}
              onChange={(event) => {
                setQuery(event.target.value);
                if (!event.target.value) setMatches(undefined);
              }}
            />
            <Button type="submit" busy={busy} disabled={!query.trim()}>
              {zh ? '检索' : 'Search'}
            </Button>
            {library.role !== 'viewer' ? (
              <Button
                disabled={busy}
                onClick={() => {
                  setCreating(true);
                  setTitle('');
                  setDraft('');
                }}
              >
                {zh ? '新增资料' : 'Add document'}
              </Button>
            ) : null}
          </form>
          {matches ? (
            matches.length ? (
              <ul className="knowledge-relations">
                {matches.map((entry, index) => (
                  <li key={`${entry.documentId}:${entry.passage}:${index}`}>
                    <Button disabled={busy} onClick={() => open(entry.documentId)}>
                      {entry.title}
                    </Button>
                    <p>{entry.excerpt}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p role="status">{zh ? '未找到相关资料。' : 'No matching documents.'}</p>
            )
          ) : docs?.length ? (
            <ul className="knowledge-team-list">
              {docs.map((entry) => (
                <li key={entry.id}>
                  <Button disabled={busy} onClick={() => open(entry.id)}>
                    {entry.title}
                  </Button>
                  <span>{entry.kind === 'faq' ? 'FAQ' : zh ? '文档' : 'Document'}</span>
                </li>
              ))}
            </ul>
          ) : docs ? (
            <p role="status">{zh ? '暂无共享资料。' : 'No shared documents.'}</p>
          ) : null}
        </>
      )}
      {error ? (
        <p role="alert" className="knowledge-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
