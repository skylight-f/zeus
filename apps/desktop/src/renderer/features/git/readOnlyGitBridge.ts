import { gitSelections } from './officialWorkbench.js';
import type { ProjectGitCommitDetail } from '../../apiClient.js';
import { projectGitWorkbenchCacheEntry, type ProjectGitQueryClient } from '../../git/projectGitWorkbenchState.js';

export interface ReadOnlyGitClient extends ProjectGitQueryClient {
  loadProjectGitCommit(projectId: string, repositoryId: string, hash: string): Promise<ProjectGitCommitDetail>;
}

/** 只给当前项目发放端口。仓库、提交和路径必须来自此前返回的读取结果。 */
export function bindReadOnlyGit(port: MessagePort, client: ReadOnlyGitClient, projectId: string, nonce: string, onReady: () => void): () => void {
  let live = true;
  let ready = false;
  let pending = 0;
  let generation = 0;
  let lastId = 0;
  const allowed = new Map<string, Set<string>>();
  let selected: { repositoryId: string; hash: string; detail: ProjectGitCommitDetail } | undefined;
  let selection = 0;

  async function execute(request: Record<string, unknown>) {
    const { method, repositoryId, offset, hash, path } = request;
    if (method === 'git.status') {
      const revision = ++generation;
      allowed.clear();
      selected = undefined;
      const status = await projectGitWorkbenchCacheEntry(client, projectId).load(revision > 1);
      if (!live || revision !== generation || status.projectId !== projectId) throw new Error();
      return status.repositories.map(({ id, name, snapshot }) => {
        allowed.set(id, new Set());
        return { id, name, branch: snapshot.branch, selected: gitSelections.get(projectId)?.repositoryId === id };
      });
    }
    if (typeof repositoryId !== 'string') throw new Error();
    const hashes = allowed.get(repositoryId);
    if (!hashes) throw new Error();
    if (method === 'git.history') {
      if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > hashes.size || !window.astra?.loadProjectGitHistory) throw new Error();
      const page = await window.astra.loadProjectGitHistory({ projectId, repositoryId, offset });
      if (allowed.get(repositoryId) !== hashes) throw new Error();
      const commits = page.commits.map(({ hash, shortHash, subject, author, authoredAt, refs }) => {
        hashes.add(hash);
        return { hash, shortHash, subject, author, authoredAt, refs: refs ?? [] };
      });
      const last = gitSelections.get(projectId);
      return { commits, hasMore: page.hasMore, selectedHash: last?.repositoryId === repositoryId && hashes.has(last.hash) ? last.hash : undefined };
    }
    if (typeof hash !== 'string' || !hashes.has(hash)) throw new Error();
    if (method === 'git.commitDetail') {
      const revision = ++selection;
      const detail = await client.loadProjectGitCommit(projectId, repositoryId, hash);
      if (!live || revision !== selection || allowed.get(repositoryId) !== hashes || detail.commit.hash !== hash) throw new Error();
      selected = { repositoryId, hash, detail };
      const last = gitSelections.get(projectId);
      const selectedPath = last?.repositoryId === repositoryId && last.hash === hash && detail.files.some((file) => file.path === last.path) ? last.path : undefined;
      gitSelections.set(projectId, { repositoryId, hash, path: selectedPath });
      return { selectedPath, files: detail.files.map(({ path, additions, deletions }) => ({ path, additions, deletions })) };
    }
    if (method !== 'git.diff' || !selected || selected.repositoryId !== repositoryId || selected.hash !== hash || typeof path !== 'string') throw new Error();
    const { files, diff } = selected.detail;
    if (!files.some((item) => item.path === path)) throw new Error();
    gitSelections.set(projectId, { repositoryId, hash, path });
    const file = diff.fileDiffs.find((item) => item.newPath === path || item.oldPath === path);
    const lines: Array<{ type: string; text: string; old: number | null; next: number | null }> = [];
    let remaining = 512 * 1024;
    for (const hunk of file?.hunks ?? []) {
      if (lines.length >= 4000 || (remaining -= hunk.header.length) < 0) return { lines, truncated: true };
      lines.push({ type: 'metadata', text: hunk.header, old: null, next: null });
      for (const line of hunk.lines) {
        if (lines.length >= 4000 || (remaining -= line.content.length) < 0) return { lines, truncated: true };
        const prefix = line.type === 'addition' ? '+' : line.type === 'deletion' ? '-' : ' ';
        lines.push({ type: line.type, text: prefix + line.content, old: line.oldLineNumber, next: line.newLineNumber });
      }
    }
    return { lines, truncated: false };
  }
  port.onmessage = ({ data }) => {
    if (!live || !data || typeof data !== 'object') return;
    if (!ready) {
      if (data.type === 'ready' && data.nonce === nonce) {
        ready = true;
        onReady();
      }
      return;
    }
    const id = data.id;
    if (!Number.isSafeInteger(id) || id <= lastId) return;
    lastId = id;
    if (pending >= 8) {
      port.postMessage({ id, error: 'busy' });
      return;
    }
    pending++;
    void execute(data)
      .then(
        (result) => {
          if (live) port.postMessage({ id, result });
        },
        () => {
          if (live) port.postMessage({ id, error: 'unavailable' });
        },
      )
      .finally(() => pending--);
  };
  return () => {
    live = false;
    allowed.clear();
    selected = undefined;
    port.close();
  };
}
