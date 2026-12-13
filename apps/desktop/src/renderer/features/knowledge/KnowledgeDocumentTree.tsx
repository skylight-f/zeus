import type { KnowledgeDocumentSummary } from '@astra/shared';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText';
import { useMemo, useState } from 'react';
import { Button } from '../../ui/Button.js';

type Folder = {
  name: string;
  path: string;
  folders: Map<string, Folder>;
  documents: KnowledgeDocumentSummary[];
};

function folder(name: string, path: string): Folder {
  return { name, path, folders: new Map(), documents: [] };
}

function buildTree(documents: KnowledgeDocumentSummary[], zh: boolean) {
  const root = folder('', '');
  for (const document of documents) {
    let parent = root;
    for (const name of document.directoryFile?.split('/').slice(0, -1) ?? []) {
      let child = parent.folders.get(name);
      if (!child) {
        child = folder(name, parent.path + name + '/');
        parent.folders.set(name, child);
      }
      parent = child;
    }
    parent.documents.push(document);
  }
  const { compare } = new Intl.Collator(zh ? 'zh-CN' : 'en-US', { numeric: true });
  function sort(node: Folder) {
    node.folders = new Map([...node.folders].sort(([a], [b]) => compare(a, b)));
    node.documents.sort((a, b) => compare(a.title, b.title));
    node.folders.forEach(sort);
  }
  sort(root);
  return root;
}

type TreeProps = {
  selected: KnowledgeDocumentSummary;
  filtered: boolean;
  zh: boolean;
  onSelect(id: string): void;
};

export function KnowledgeDocumentTree({ documents, ...props }: TreeProps & { documents: KnowledgeDocumentSummary[] }) {
  const root = useMemo(() => buildTree(documents, props.zh), [documents, props.zh]);
  return <Branch node={root} {...props} />;
}

const pageSize = 100;

function Branch({ node, ...props }: TreeProps & { node: Folder }) {
  const { selected, filtered, zh, onSelect } = props;
  const [expanded, setExpanded] = useState(() => filtered || Boolean(selected.directoryFile?.startsWith(node.path)));
  const [limit, setLimit] = useState(pageSize);
  // 刷新或清除筛选后，当前文档仍需在已加载的列表内。
  const visibleCount = Math.max(limit, node.documents.findIndex((document) => document.id === selected.id) + 1);
  const remaining = node.documents.length - visibleCount;
  const children = (!node.path || expanded) && (
    <ul>
      {[...node.folders.values()].map((child) => (
        <Branch key={child.path} node={child} {...props} />
      ))}
      {node.documents.slice(0, visibleCount).map((document) => (
        <li key={document.id}>
          <Button unstyled className="knowledge-tree-row" title={document.sourceName ?? document.title} aria-current={document.id === selected.id ? 'page' : undefined} onClick={() => onSelect(document.id)}>
            <FileTextIcon size={15} aria-hidden="true" />
            <span>{document.title}</span>
            {document.kind === 'faq' ? <small>FAQ</small> : null}
          </Button>
        </li>
      ))}
      {remaining > 0 ? (
        <li>
          <Button size="compact" onClick={() => setLimit(visibleCount + pageSize)}>
            {zh ? `显示更多（剩余 ${remaining} 份）` : `Show more (${remaining} remaining)`}
          </Button>
        </li>
      ) : null}
    </ul>
  );
  if (!node.path) return children;
  return (
    <li>
      <Button unstyled className="knowledge-tree-row" aria-expanded={expanded} title={node.name} onClick={() => setExpanded(!expanded)}>
        <CaretRightIcon size={13} aria-hidden="true" />
        <span>{node.name}</span>
      </Button>
      {children}
    </li>
  );
}
