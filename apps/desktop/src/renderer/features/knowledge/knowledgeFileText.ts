import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import type { KnowledgeApiClient } from './knowledgeApiClient.js';

/** 仅在阅读时拆分笔记属性。无法完整展示的头部交回原文，避免误吞正文里的分隔线。 */
export function parseKnowledgeFrontmatter(text: string) {
  const opening = /^\uFEFF?---[ \t]*\r?\n/u.exec(text);
  if (!opening) return;
  const start = opening[0].length;
  const closing = /^---[ \t]*(?:\r?\n|$)/mu.exec(text.slice(start));
  if (!closing) return;

  try {
    // 保留日期、编号等原始文本，不展开 YAML 别名。
    const header = parseDocument(text.slice(start, start + closing.index), { schema: 'failsafe' });
    if (header.errors.length || header.warnings.length || !isMap(header.contents) || !header.contents.items.length) return;
    const properties: { name: string; values: string[] }[] = [];
    for (const { key, value } of header.contents.items) {
      if (!isScalar(key) || typeof key.value !== 'string' || !key.value.trim()) return;
      const items = isSeq(value) ? value.items : [value];
      const values: string[] = [];
      for (const item of items) {
        if (!isScalar(item)) return;
        values.push(String(item.value ?? ''));
      }
      properties.push({ name: key.value, values });
    }
    return { properties, body: text.slice(start + closing.index + closing[0].length) };
  } catch {
    return;
  }
}

/** 仅将用户选中的文件发送给本机 Core 进行提取。 */
export async function readKnowledgeFile(file: File, client: KnowledgeApiClient): Promise<string> {
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      if (typeof reader.result !== 'string') reject(new Error('无法读取文件。'));
      else resolve(reader.result.slice(reader.result.indexOf(',') + 1));
    };
    reader.readAsDataURL(file);
  });
  return (await client.extractFile(file.name, base64)).text;
}

/** 按原文字面量查找，保留原始字符串偏移，避免大小写转换改变字符长度。 */
export function knowledgeTextMatches(text: string, query: string) {
  const literal = query.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return text.matchAll(new RegExp(literal, 'giu'));
}
