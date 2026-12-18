import type { GitFileDiff } from '../apiClient.js';

export interface LineSelection {
  hunk: number;
  lines: number[];
}

/** Git 补丁头使用 C 转义，不能直接使用 JSON 的 Unicode 转义。 */
function quoteGitPath(path: string): string {
  return JSON.stringify(path).replace(/\\u00([0-9a-f]{2})/giu, (_, hex: string) => `\\${parseInt(hex, 16).toString(8).padStart(3, '0')}`);
}

function fileHeader(file: GitFileDiff, reverse: boolean): string {
  const oldPath = quoteGitPath(`a/${file.oldPath || file.newPath}`);
  const newPath = quoteGitPath(`b/${file.newPath || file.oldPath}`);
  const header = [`diff --git ${oldPath} ${newPath}`];
  if (!reverse && file.changeType === 'added') header.push('new file mode 100644', '--- /dev/null', `+++ ${newPath}`);
  else if (!reverse && file.changeType === 'deleted') header.push('deleted file mode 100644', `--- ${oldPath}`, '+++ /dev/null');
  else header.push(`--- ${oldPath}`, `+++ ${newPath}`);
  return header.join('\n');
}

/**
 * 将选中的增删行重建为最小补丁。
 * reverse=false 用于把当前未暂存差异应用回索引；reverse=true 表示从当前侧回退所选变更。
 */
export function buildLineSelectionPatch(file: GitFileDiff, selection: LineSelection[], reverse: boolean): string {
  const selected = new Map(selection.map((row) => [row.hunk, new Set(row.lines)]));
  const outHunks: string[] = [];
  let cumulativeDelta = 0;
  let emittedNewLines = 0;
  for (let hunkIndex = 0; hunkIndex < file.hunks.length; hunkIndex += 1) {
    const hunk = file.hunks[hunkIndex]!;
    const sel = selected.get(hunkIndex);
    if (!sel || !sel.size) continue;
    const emitted: Array<{ kind: ' ' | '+' | '-' | 'meta'; content: string }> = [];
    let index = 0;
    const lineCount = hunk.lines.length;
    while (index < lineCount) {
      const line = hunk.lines[index]!;
      if (line.type === 'context') {
        emitted.push({ kind: ' ', content: line.content });
        index += 1;
        continue;
      }
      if (line.type === 'metadata') {
        if (emitted.length) emitted.push({ kind: 'meta', content: line.content });
        index += 1;
        continue;
      }
      const block: Array<{ line: (typeof hunk.lines)[number]; lineIndex: number }> = [];
      while (index < lineCount && (hunk.lines[index]!.type === 'addition' || hunk.lines[index]!.type === 'deletion')) {
        block.push({ line: hunk.lines[index]!, lineIndex: index });
        index += 1;
      }
      const metadata: string[] = [];
      while (index < lineCount && hunk.lines[index]!.type === 'metadata') {
        metadata.push(hunk.lines[index]!.content);
        index += 1;
      }
      const deletions = block.filter((entry) => entry.line.type === 'deletion');
      const additions = block.filter((entry) => entry.line.type === 'addition');
      if (!reverse) {
        for (const entry of deletions) emitted.push({ kind: sel.has(entry.lineIndex) ? '-' : ' ', content: entry.line.content });
        for (const entry of additions) if (sel.has(entry.lineIndex)) emitted.push({ kind: '+', content: entry.line.content });
      } else {
        for (const entry of additions) emitted.push({ kind: sel.has(entry.lineIndex) ? '-' : ' ', content: entry.line.content });
        for (const entry of deletions) if (sel.has(entry.lineIndex)) emitted.push({ kind: '+', content: entry.line.content });
      }
      for (const content of metadata) emitted.push({ kind: 'meta', content });
    }
    if (!emitted.some((entry) => entry.kind === '+' || entry.kind === '-')) continue;
    const oldLines = emitted.filter((entry) => entry.kind === ' ' || entry.kind === '-').length;
    const newLines = emitted.filter((entry) => entry.kind === ' ' || entry.kind === '+').length;
    const baseStart = reverse ? hunk.newStart : hunk.oldStart;
    const oldStart = baseStart;
    const newStart = oldStart + cumulativeDelta;
    cumulativeDelta += newLines - oldLines;
    emittedNewLines += newLines;
    const suffixIndex = hunk.header.indexOf('@@', 2);
    const suffix = suffixIndex >= 0 ? hunk.header.slice(suffixIndex + 2) : '';
    const body = emitted.map((entry) => (entry.kind === 'meta' ? entry.content : entry.kind + entry.content));
    outHunks.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@${suffix}\n${body.join('\n')}`);
  }
  if (!outHunks.length) {
    // 暂存新增文件取消全部新增行时移除索引条目，而不是留下空文件。
    if (reverse && file.changeType === 'added') {
      const allLines = file.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.type === 'addition').map((line) => `-${line.content}`));
      if (allLines.length) {
        const oldPath = quoteGitPath(`a/${file.newPath || file.oldPath}`);
        const newPath = quoteGitPath(`b/${file.newPath || file.oldPath}`);
        return `diff --git ${oldPath} ${newPath}\ndeleted file mode 100644\n--- ${oldPath}\n+++ /dev/null\n@@ -1,${allLines.length} +0,0 @@\n${allLines.join('\n')}\n`;
      }
    }
    return '';
  }
  const oldPath = quoteGitPath(`a/${file.oldPath || file.newPath}`);
  const newPath = quoteGitPath(`b/${file.newPath || file.oldPath}`);
  const head = [`diff --git ${oldPath} ${newPath}`];
  if (reverse && file.changeType === 'added' && emittedNewLines === 0) {
    head.push('deleted file mode 100644', `--- ${oldPath}`, '+++ /dev/null');
  } else {
    head.push(...fileHeader(file, reverse).split('\n').slice(1));
  }
  return `${head.join('\n')}\n${outHunks.join('\n')}\n`;
}

/** 将补丁两侧互换，配合 git apply --reverse 在工作区执行正向回退。 */
export function invertGitPatch(patch: string): string {
  if (!patch) return patch;
  const lines = patch.split('\n');
  const output: string[] = [];
  let inHunk = false;
  for (const line of lines) {
    if (line.startsWith('@@ ')) {
      inHunk = true;
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/u.exec(line);
      if (match) output.push(`@@ -${match[3]},${match[4] ?? 1} +${match[1]},${match[2] ?? 1} @@${match[5]}`);
      else output.push(line);
      continue;
    }
    if (inHunk) {
      if (line.startsWith('+')) output.push(`-${line.slice(1)}`);
      else if (line.startsWith('-')) output.push(`+${line.slice(1)}`);
      else output.push(line);
      continue;
    }
    if (line.startsWith('--- ')) output.push(`+++ ${line.slice(4)}`);
    else if (line.startsWith('+++ ')) output.push(`--- ${line.slice(4)}`);
    else if (line.startsWith('new file mode ')) output.push(`deleted file mode ${line.slice('new file mode '.length)}`);
    else if (line.startsWith('deleted file mode ')) output.push(`new file mode ${line.slice('deleted file mode '.length)}`);
    else output.push(line);
  }
  return output.join('\n');
}
