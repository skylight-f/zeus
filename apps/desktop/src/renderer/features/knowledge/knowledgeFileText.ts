import type { KnowledgeApiClient } from './knowledgeApiClient.js';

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
