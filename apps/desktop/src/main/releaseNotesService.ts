import { astraDistribution } from './desktopDistribution.js';

const maximumReleaseNotesCharacters = 160_000;
const versionPattern = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/u;
const releaseNotesCache = new Map<string, string>();
const releaseNotesInFlight = new Map<string, Promise<string | null>>();

function releaseTagForVersion(version: string): string | null {
  const trimmed = version.trim();
  if (!versionPattern.test(trimmed) || trimmed.length > 128) return null;
  return `${astraDistribution.releaseTagPrefix}${trimmed}`;
}

/** 发布页兜底链接只按发行仓库和版本生成，不接受 Renderer 提供的任意地址。 */
export function releaseNotesPageUrl(version: string): string | null {
  const tag = releaseTagForVersion(version);
  if (!tag) return null;
  return `https://github.com/${astraDistribution.repository}/releases/tag/${encodeURIComponent(tag)}`;
}

/** 读取发行标签中的 Release notes 文件；失败返回 null，由界面提供发布页入口。 */
export async function readDesktopReleaseNotes(version: string): Promise<string | null> {
  const tag = releaseTagForVersion(version);
  if (!tag) return null;
  const cached = releaseNotesCache.get(tag);
  if (cached !== undefined) return cached;
  const inFlight = releaseNotesInFlight.get(tag);
  if (inFlight) return inFlight;
  const request = fetchReleaseNotes(tag)
    .then((markdown) => {
      if (markdown) releaseNotesCache.set(tag, markdown);
      return markdown;
    })
    .catch(() => null)
    .finally(() => {
      releaseNotesInFlight.delete(tag);
    });
  releaseNotesInFlight.set(tag, request);
  return request;
}

async function fetchReleaseNotes(tag: string): Promise<string | null> {
  const encodedTag = encodeURIComponent(tag);
  const url = `https://raw.githubusercontent.com/${astraDistribution.repository}/${encodedTag}/releases/${encodeURIComponent(`${tag}.md`)}`;
  const response = await fetch(url, {
    headers: { accept: 'text/plain' },
    redirect: 'follow',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) return null;
  /** 跟随重定向后确认最终来源仍是官方仓库的原始文件，拒绝其他主机内容。 */
  const finalUrl = URL.parse(response.url);
  if (!finalUrl || finalUrl.protocol !== 'https:' || finalUrl.hostname !== 'raw.githubusercontent.com' || !finalUrl.pathname.startsWith(`/${astraDistribution.repository}/`)) return null;
  const markdown = (await response.text()).trim();
  if (!markdown) return null;
  return markdown.length > maximumReleaseNotesCharacters ? markdown.slice(0, maximumReleaseNotesCharacters) : markdown;
}
