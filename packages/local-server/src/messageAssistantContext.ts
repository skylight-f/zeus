import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { redactRuntimeCredentialText, type MessageThread, type MessageAiSettings, type MessageContext, type MessageHabits } from '@astra/shared';
import { KnowledgeRepository, type MessageAssistantStore, type AstraDatabase } from '@astra/storage';

const git = promisify(execFile);
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const stop = new Set('怎么 如何 可以 请问 什么 时候 这个 那个 我们 你们 有没有 现在 需要 处理 一下 还是 问题 知道 帮忙 是否 the you and for how with from what can this are'.split(' '));
function keywords(text: string) {
  return [...new Set([...segmenter.segment(text.slice(0, 600).toLowerCase())].filter((x) => x.isWordLike && x.segment.length >= 2 && x.segment.length <= 48 && !stop.has(x.segment)).map((x) => x.segment))].slice(0, 8);
}
const safe = (text: string) => redactRuntimeCredentialText(text).text;
type StyleSample = { length: number; lines: boolean; polite: boolean; emoji: boolean; period: boolean; ack: boolean };
export function learnReply(db: AstraDatabase, profile: string, item: MessageThread) {
  const text = item.draft.trim();
  if (!text || text === item.analysis?.reply.trim()) return false;
  const sample: StyleSample = {
    length: Array.from(text).length,
    lines: text.includes('\n'),
    polite: /您|谢谢|麻烦|请|感谢|please|thanks/i.test(text),
    emoji: /\p{Extended_Pictographic}/u.test(text),
    period: /[。.！!？?]$/.test(text),
    ack: /^(好[的哒]?|收到|明白|了解|ok\b|sure\b)/i.test(text),
  };
  db.execute('INSERT OR REPLACE INTO message_assistant_style(sequence,profile,stats,learned_at) VALUES(?,?,?,?)', [item.sequence, profile, JSON.stringify(sample), Date.now()]);
  return true;
}
export function replyHabits(db: AstraDatabase, profile: string): MessageHabits {
  const rows = db.select<{ stats: string }>('SELECT stats FROM message_assistant_style WHERE profile=? ORDER BY learned_at DESC,sequence DESC LIMIT 50', [profile]).map((row) => JSON.parse(row.stats) as StyleSample);
  if (!rows.length) return { count: 0, summary: '' };
  const common = (k: keyof StyleSample) => rows.filter((r) => r[k]).length > rows.length / 2;
  const typical = rows.map((r) => r.length).sort((a, b) => a - b)[Math.floor(rows.length / 2)];
  return {
    count: rows.length,
    summary: [
      `通常约 ${typical} 字`,
      common('lines') ? '习惯分行' : '多用单段',
      common('ack') ? '常先简短确认' : '直接切入主题',
      common('polite') ? '常用礼貌用语' : '',
      common('emoji') ? '常用表情' : '少用表情',
      common('period') ? '常带句末标点' : '常省略句末标点',
    ]
      .filter(Boolean)
      .join('，'),
  };
}

export function createMessageContext(db: AstraDatabase, store: MessageAssistantStore, projectPath: (id: string) => string | undefined) {
  const knowledge = new KnowledgeRepository(db);
  const libraries = () => knowledge.listLibraries().map(({ id, name }) => ({ id, name }));
  async function retrieve(profile: string, item: MessageThread, prefs: MessageAiSettings, signal: AbortSignal, preview = false): Promise<MessageContext> {
    const context: MessageContext = { evidence: [], notices: [], suggestions: [] };
    const { evidence, notices } = context;
    const words = keywords(item.text);
    if (preview) {
      // 推荐只在本机排序，不把未勾选的候选发给模型。
      context.suggestions = store
        .list(profile)
        .filter((t) => t.id !== item.id && !item.relatedIds.includes(t.id))
        .map((t) => ({ id: t.id, score: (item.projectId && t.projectId === item.projectId ? 2 : 0) + words.filter((w) => t.text.toLowerCase().includes(w)).length }))
        .filter((t) => t.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 4)
        .map((t) => t.id);
    }
    if (prefs.linkThreads) {
      for (const id of item.relatedIds.slice(0, 5)) {
        const other = store.list(profile, id)[0];
        if (other) evidence.push({ label: safe('关联来信 · ' + other.sender + (other.group ? ' · ' + other.group : '')), excerpt: safe(other.text).slice(0, 480) });
      }
    }
    if (prefs.knowledge && item.libraryId && words.length) {
      try {
        const library = libraries().find((l) => l.id === item.libraryId);
        if (!library) throw new Error();
        const hits = knowledge.search(library.id, words.join(' '), 3);
        for (const hit of hits) evidence.push({ label: safe(`${library.name} · ${hit.title} §${hit.passage + 1}`), excerpt: safe(hit.excerpt).slice(0, 650) });
        if (!hits.length) notices.push('所选知识库没有匹配的段落');
      } catch {
        notices.push('知识库不可用，请重新选择');
      }
    }
    if (prefs.sourceCode && item.projectId && words.length) {
      const cwd = projectPath(item.projectId);
      if (!cwd) notices.push('关联项目不可用');
      else {
        // 只查本项目已提交的文本，禁用外部搜索程序和文本转换。来信仅提供固定字符串。
        const patterns = words.slice(0, 5);
        const run = async (args: string[]) => {
          try {
            return (await git('git', ['--no-pager', '-c', 'core.quotePath=false', ...args], { cwd, signal, timeout: 4000, maxBuffer: 1024 * 1024, windowsHide: true })).stdout.split('\n').filter(Boolean);
          } catch (error) {
            signal.throwIfAborted();
            if ((error as { code?: number }).code === 1) return [];
            const partial = error as { code?: string; stdout?: string };
            if (partial.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && typeof partial.stdout === 'string') {
              notices.push('匹配内容较多，仅对已读取的完整行排序');
              return partial.stdout.split('\n').slice(0, -1);
            }
            notices.push('项目检索未完成，结果可能不完整');
            return [];
          }
        };
        const lines = await run([
          'grep',
          '--no-textconv',
          '--no-color',
          '-I',
          '-n',
          '-i',
          '-F',
          ...patterns.flatMap((w) => ['-e', w]),
          'HEAD',
          '--',
          '*.md',
          '*.ts',
          '*.tsx',
          '*.js',
          '*.py',
          '*.java',
          '*.go',
          '*.rs',
          '*.vue',
          '*.swift',
          ':(exclude)**/node_modules/**',
          ':(exclude)**/vendor/**',
        ]);
        const ranked = lines
          .filter((line) => line.length < 1800)
          .map((line) => {
            const lower = line.toLowerCase();
            const score = patterns.filter((word) => lower.includes(word)).length * 10 + (/\.md:/i.test(line) ? 2 : 0);
            return { line, score };
          })
          .sort((a, b) => b.score - a.score);
        const files = new Set<string>();
        for (const { line } of ranked) {
          const found = /^HEAD:(.+?):(\d+):(.+)$/.exec(line);
          if (!found || /secret|credential|password|token|private.key|auth\.json/i.test(line)) continue;
          if (files.has(found[1]!)) continue;
          files.add(found[1]!);
          evidence.push({ label: safe('项目 · ' + found[1] + ':' + found[2]), excerpt: safe(found[3]!).trim().slice(0, 320) });
          if (files.size >= 3) break;
        }
        const commits = await run(['log', '--no-show-signature', '--format=%h %s', '-n', '80', '--', '.']);
        for (const line of commits.filter((l) => patterns.some((w) => l.toLowerCase().includes(w))).slice(0, 2)) evidence.push({ label: 'Git · ' + line.split(' ')[0], excerpt: safe(line.slice(line.indexOf(' ') + 1)).slice(0, 240) });
        if (!evidence.some((e) => e.label.startsWith('项目 · ') || e.label.startsWith('Git · '))) notices.push('没有匹配的项目代码或提交');
      }
    }
    signal.throwIfAborted();
    return context;
  }
  function lookup(libraryId: string, query: string) {
    const words = keywords(query);
    if (!words.length || !libraries().some((library) => library.id === libraryId)) return '';
    return knowledge
      .search(libraryId, words.join(' '), 3)
      .map((hit) => safe(hit.title + '：' + hit.excerpt.slice(0, 650)))
      .join('\n');
  }
  return { libraries, retrieve, lookup };
}
