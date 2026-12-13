import type { KnowledgeGraphEdge, KnowledgeGraphStatus, KnowledgeIndexProgress, KnowledgeModelOption, KnowledgeVectorStatus } from '@astra/shared';
import { Background, Controls, MarkerType, ReactFlow, type Edge, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '../../ui/Button.js';
import type { DocumentTarget } from './KnowledgeDialogs.js';
import type { KnowledgeApiClient } from './knowledgeApiClient.js';

function useIndex<T extends KnowledgeIndexProgress>(read: () => Promise<T>, start: (model: string) => Promise<unknown>, fallback: string) {
  const [snapshot, setSnapshot] = useState<T>();
  const [generation, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const result = await read();
        if (!active) return;
        setSnapshot(result);
        if (result.running) timer = setTimeout(() => void load(), 1600);
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : fallback);
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [fallback, generation, read]);

  async function run(model: string) {
    setBusy(true);
    setError('');
    try {
      await start(model);
      refresh((value) => value + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : fallback);
    } finally {
      setBusy(false);
    }
  }
  return { snapshot, busy: busy || snapshot?.running, error: error || snapshot?.error, run };
}

function IndexStatus({ zh, progress, busy, error }: { zh: boolean; progress?: KnowledgeIndexProgress; busy?: boolean; error?: string }) {
  return (
    <div className="knowledge-index-status">
      {error ? (
        <p className="knowledge-error" role="alert">
          {error}
        </p>
      ) : null}
      {progress ? (
        <p className="knowledge-hint" role="status">
          {busy ? (zh ? '正在处理 · ' : 'Processing · ') : null}
          {zh ? `${progress.indexed} / ${progress.total} 个片段已索引` : `${progress.indexed} / ${progress.total} passages indexed`}
        </p>
      ) : null}
    </div>
  );
}

function useModels<T>(load: () => Promise<T[]>) {
  const [models, setModels] = useState<T[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void load()
      .then((result) => {
        if (active) setModels(result);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [load]);
  return { models, failed };
}

export function KnowledgeVectorIndex({ client, libraryId, zh }: { client: KnowledgeApiClient; libraryId: string; zh: boolean }) {
  const load = useCallback(() => client.getVectorStatus(libraryId), [client, libraryId]);
  const start = useCallback((model: string) => client.startVectorIndex(libraryId, model), [client, libraryId]);
  const { snapshot, busy, error, run } = useIndex<KnowledgeVectorStatus>(load, start, zh ? '无法读取向量索引。' : 'Could not load vector index.');
  const { models, failed } = useModels(client.listEmbeddingModels);
  const [selected, setSelected] = useState('');
  const model = selected || (snapshot?.model && models?.includes(snapshot.model) ? snapshot.model : models?.[0]) || '';
  return (
    <details className="knowledge-index">
      <summary>
        {zh ? '向量索引' : 'Vector index'}
        {snapshot?.indexed ? ` · ${snapshot.indexed}/${snapshot.total}` : null}
      </summary>
      <form
        className="knowledge-query-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (model) void run(model);
        }}
      >
        <label className="knowledge-model">
          <span>{zh ? '本机 Ollama 模型' : 'Local Ollama model'}</span>
          <select disabled={busy || !models?.length} value={model} onChange={(event) => setSelected(event.target.value)}>
            <option value="">{zh ? '选择向量模型' : 'Choose an embedding model'}</option>
            {models?.map((entry) => (
              <option key={entry}>{entry}</option>
            ))}
          </select>
        </label>
        <Button type="submit" busy={busy} disabled={!model || !snapshot?.total}>
          {zh ? '更新向量索引' : 'Update vector index'}
        </Button>
      </form>
      {models?.length === 0 || failed ? <p className="knowledge-hint">{zh ? '请启动本机 Ollama 并安装向量模型。' : 'Start local Ollama with an embedding model installed.'}</p> : null}
      <IndexStatus zh={zh} progress={snapshot} busy={busy} error={error} />
    </details>
  );
}

function projectGraph(relations: KnowledgeGraphEdge[]): { nodes: Node[]; edges: Edge[] } {
  const pairs = new Map<string, KnowledgeGraphEdge>();
  const names = new Set<string>();
  for (const edge of relations) {
    if (names.size > 22) break;
    const key = JSON.stringify([edge.subject, edge.relation, edge.object]);
    names.add(edge.subject);
    names.add(edge.object);
    pairs.set(key, edge);
  }
  const entities = [...names];
  const radius = Math.max(180, entities.length * 28);
  const nodes: Node[] = entities.map((name, index) => {
    const angle = (2 * Math.PI * index) / entities.length;
    return { id: name, position: { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * 0.72 }, data: { label: name }, draggable: false };
  });
  const edges: Edge[] = [...pairs].map(([key, item]) => ({ id: key, source: item.subject, target: item.object, label: item.relation, markerEnd: { type: MarkerType.ArrowClosed }, type: 'straight' }));
  return { nodes, edges };
}

export function KnowledgeGraph({ client, libraryId, zh, openDocument }: { client: KnowledgeApiClient; libraryId: string; zh: boolean; openDocument(target: DocumentTarget): void }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [model, setModel] = useState('');
  const load = useCallback(() => client.getGraph(libraryId, filter), [client, filter, libraryId]);
  const start = useCallback((id: string) => client.startGraphIndex(libraryId, id), [client, libraryId]);
  const { snapshot, busy, error, run } = useIndex<KnowledgeGraphStatus>(load, start, zh ? '无法读取知识图谱。' : 'Could not load knowledge graph.');
  const { models, failed } = useModels<KnowledgeModelOption>(client.listModels);
  const relations = snapshot?.edges;
  const diagram = useMemo(() => projectGraph(relations ?? []), [relations]);
  return (
    <section className="knowledge-query" aria-label={zh ? '知识图谱' : 'Knowledge graph'}>
      <form
        className="knowledge-query-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (model) void run(model);
        }}
      >
        <label className="knowledge-model">
          <span>{zh ? '提取模型' : 'Extraction model'}</span>
          <select disabled={busy || !models?.length} value={model} onChange={(event) => setModel(event.target.value)}>
            <option value="">{zh ? '选择模型' : 'Choose a model'}</option>
            {models?.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" variant="primary" busy={busy} disabled={!model || !snapshot?.total || snapshot.total === snapshot.indexed}>
          {zh ? (snapshot?.indexed ? '继续提取关系' : '提取实体关系') : snapshot?.indexed ? 'Continue extraction' : 'Extract relationships'}
        </Button>
      </form>
      <p className="knowledge-hint">
        {failed || models?.length === 0
          ? zh
            ? '请先配置一个文本模型。'
            : 'Configure a text model first.'
          : zh
            ? '提取时，资料片段会发送给所选模型。每条关系都可以查看出处。'
            : 'Excerpts are sent to the selected model. Each relationship links to its source.'}
      </p>
      <IndexStatus zh={zh} progress={snapshot} busy={busy} error={error} />
      {snapshot?.indexed ? (
        <form
          className="knowledge-query-row"
          onSubmit={(event) => {
            event.preventDefault();
            setFilter(query.trim());
          }}
        >
          <input
            type="search"
            aria-label={zh ? '实体或关系' : 'Entity or relationship'}
            placeholder={zh ? '查找实体或关系' : 'Find an entity or relationship'}
            value={query}
            maxLength={100}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button type="submit">{zh ? '筛选图谱' : 'Filter graph'}</Button>
        </form>
      ) : null}
      {diagram.nodes.length ? (
        <div className="knowledge-graph-canvas">
          <ReactFlow
            key={filter}
            nodes={diagram.nodes}
            edges={diagram.edges}
            fitView
            minZoom={0.1}
            nodesConnectable={false}
            nodesDraggable={false}
            onNodeClick={(_event, node) => {
              setQuery(node.id);
              setFilter(node.id);
            }}
          >
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
      ) : null}
      {relations?.length ? (
        <ul className="knowledge-relations">
          {relations.map((edge, index) => (
            <li key={`${edge.documentId}:${edge.passage}:${index}`}>
              <strong>
                {edge.subject} → {edge.relation} → {edge.object}
              </strong>
              <p>{edge.evidence}</p>
              <Button size="compact" onClick={() => openDocument({ id: edge.documentId, libraryId: edge.libraryId, title: edge.title, excerpt: edge.evidence })}>
                {edge.title}
              </Button>
            </li>
          ))}
        </ul>
      ) : snapshot?.indexed ? (
        <p role="status">{zh ? '未找到匹配的实体关系。' : 'No matching relationships.'}</p>
      ) : null}
    </section>
  );
}
