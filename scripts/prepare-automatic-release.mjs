#!/usr/bin/env node
import { distributionAppName, distributionArtifactPrefix } from './desktop-distribution.mjs';
/* global console, process */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { astraDistribution as distribution, releaseVersionPaths, releaseTag, versionFromReleaseTag } from './desktop-distribution.mjs';
import { parseBoolean, requiredVersion, validateReleaseNotes } from './release-script-utils.mjs';

const repositoryRoot = resolve(import.meta.dirname, '..');
const sourceTrailer = 'Astra-Release-Source:';

function compareVersions(left, right) {
  const a = requiredVersion(left).split('.').map(Number);
  const b = requiredVersion(right).split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** 沿用 v 标签的版本序列；失败候选占用的版本也不能被新提交覆盖。 */
export function selectAutomaticVersion(currentVersion, tags, notesExist) {
  let version = requiredVersion(currentVersion);
  const versions = tags.map(versionFromReleaseTag).filter(Boolean).sort(compareVersions);
  const highest = versions.at(-1);
  if (highest && compareVersions(version, highest) <= 0) {
    const parts = highest.split('.').map(Number);
    version = `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  }
  // 高于当前发行版本的手写说明用于下一次候选；当前及历史版本说明不覆盖。
  while (compareVersions(version, requiredVersion(currentVersion)) <= 0 && notesExist(releaseTag(version))) {
    const parts = version.split('.').map(Number);
    version = `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  }
  return version;
}

export function automaticReleaseNotes(version, previousTag, changes = []) {
  const base = `https://github.com/${distribution.repository}`;
  /** 更新弹窗直接展示这里的列表，不再让用户跳到发布页或 compare 页看变更。 */
  const changeLines = changes.length ? changes.map((change) => `- ${change}`) : [`- ${previousTag ? `自 ${previousTag} 以来发行分支中通过检查的改动。` : '发行分支中通过检查的改动。'}`];
  return [
    `# ${distributionAppName} ${version} 更新内容`,
    '',
    '## 本次更新',
    '',
    ...changeLines,
    '',
    '## 如何升级',
    '',
    `从 [${distributionAppName} 发布页](${base}/releases/tag/${releaseTag(version)}) 下载对应系统和架构的安装包，退出 ${distributionAppName} 后安装。`,
    '',
    `- macOS Apple Silicon 使用 \`${distributionArtifactPrefix}-${version}-arm64.dmg\`。`,
    `- Windows x64 使用 \`${distributionArtifactPrefix}-${version}-win32-x64.exe\`。`,
    `- Windows ARM64 使用 \`${distributionArtifactPrefix}-${version}-win32-arm64.exe\`。`,
    '',
    ...(distribution.homebrewEnabled ? [`Homebrew：\`brew upgrade --cask ${distribution.homebrewTap}/${distribution.cask}\`。`] : []),
    '',
    '## 系统要求与已知限制',
    '',
    '支持 macOS 13 及以上版本的 Apple Silicon Mac、Windows 10 22H2 和 Windows 11。签名和公证状态见各平台更新清单。',
    '',
    '## 发布验证',
    '',
    '公开发布以源码检查、候选检查和安装包校验成功为前提；具体执行结果见同一提交对应的 GitHub Actions 记录。',
    '',
  ].join('\n');
}

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** 从上次发行版本到本次源提交收集真正落地的提交，过滤自动发布的噪声提交。 */
function collectReleaseChanges(root, sourceSha, previousTag, tags) {
  const fromSha = previousTag ? tags.get(previousTag) : undefined;
  const logArgs = fromSha ? ['log', '--no-merges', '--format=%s', `${fromSha}..${sourceSha}`] : ['log', '-1', '--format=%s', sourceSha];
  try {
    const subjects = git(root, ...logArgs)
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const noise = /^(?:chore(?:\([^)]*\))?:\s*发布Astra更新|chore\(release\):)/u;
    const leaked = /releases\/v[^\s]+\.md|TASK_\d+/u;
    return subjects.filter((subject) => !noise.test(subject) && !leaked.test(subject)).slice(0, 60);
  } catch {
    return [];
  }
}

function packageVersion(root) {
  const versions = releaseVersionPaths.map((path) => JSON.parse(readFileSync(resolve(root, path), 'utf8')).version);
  if (versions.some((version) => version !== versions[0])) throw new Error('自动发布要求发行版本一致。');
  return requiredVersion(versions[0]);
}

function remoteTags(root) {
  const refs = git(root, 'ls-remote', '--tags', 'origin').split('\n').filter(Boolean);
  const tags = new Map();
  for (const ref of refs) {
    const [sha, name] = ref.split(/\s+/u);
    const tag = name.replace(/^refs\/tags\//u, '').replace(/\^\{\}$/u, '');
    if (!versionFromReleaseTag(tag)) continue;
    if (!tags.has(tag) || name.endsWith('^{}')) tags.set(tag, sha);
  }
  return tags;
}

/** 必须同时匹配单父提交、固定尾注和版本文件范围，不能只凭提交标题跳过 CI。 */
function readAutomaticCandidate(root, commit) {
  const message = git(root, 'show', '-s', '--format=%B', commit);
  const source = message.match(/^Astra-Release-Source: ([a-f0-9]{40})$/mu)?.[1];
  if (!source || git(root, 'show', '-s', '--format=%P', commit) !== source) return null;
  const version = packageVersion(root);
  const tag = releaseTag(version);
  const notesPath = `releases/${tag}.md`;
  const paths = git(root, 'diff-tree', '--no-commit-id', '--name-only', '-r', commit).split('\n');
  const allowed = new Set([...releaseVersionPaths, notesPath]);
  // 手写说明可能已在源提交中，候选只更新独立发行版本文件也应支持失败重试。
  if ((!paths.includes(notesPath) && !releaseVersionPaths.every((path) => paths.includes(path))) || paths.some((path) => !allowed.has(path))) return null;
  validateReleaseNotes(readFileSync(resolve(root, notesPath), 'utf8'), version);
  return { commit_sha: commit, tag, source };
}

/** 只在 CI 的临时检出中准备候选；正常推送失败即停止，不合并、不强推。 */
export function prepareAutomaticCandidate({ root, sourceSha, releases }) {
  if (!/^[a-f0-9]{40}$/u.test(sourceSha)) throw new Error('自动发布缺少有效的 CI 提交。');
  if (git(root, 'status', '--porcelain')) throw new Error('自动发布要求干净工作区。');
  git(root, 'fetch', '--no-tags', 'origin', `refs/heads/${distribution.releaseBranch}`);
  const remoteHead = git(root, 'rev-parse', 'FETCH_HEAD');
  git(root, 'checkout', '--detach', remoteHead);
  const candidate = readAutomaticCandidate(root, remoteHead);
  if (remoteHead !== sourceSha && candidate?.source !== sourceSha) return { ready: false, reason: '发行分支已更新，跳过过时的 CI 结果。' };
  const tags = remoteTags(root);
  if (candidate) {
    if (tags.has(candidate.tag) && tags.get(candidate.tag) !== candidate.commit_sha) throw new Error('已有发行标签指向其他提交，拒绝覆盖。');
    if (releases.some((release) => release.tag_name === candidate.tag && !release.draft && !release.prerelease)) {
      if (tags.get(candidate.tag) !== candidate.commit_sha) throw new Error('已发布版本与候选提交不一致。');
      return { ready: false, reason: `${candidate.tag} 已发布，不重复递增版本。` };
    }
    return { ready: true, publish: true, ...candidate };
  }
  const reservedTags = [...tags.keys(), ...releases.map((release) => release.tag_name)];
  const version = selectAutomaticVersion(packageVersion(root), reservedTags, (tag) => existsSync(resolve(root, 'releases', `${tag}.md`)));
  const tag = releaseTag(version);
  const published = releases.filter((release) => !release.draft && !release.prerelease && versionFromReleaseTag(release.tag_name));
  published.sort((left, right) => compareVersions(versionFromReleaseTag(right.tag_name), versionFromReleaseTag(left.tag_name)));
  const notesPath = `releases/${tag}.md`;
  const preparedNotesExist = existsSync(resolve(root, notesPath));
  const previousTag = published[0]?.tag_name;
  const notes = preparedNotesExist ? readFileSync(resolve(root, notesPath), 'utf8') : automaticReleaseNotes(version, previousTag, collectReleaseChanges(root, sourceSha, previousTag, tags));
  validateReleaseNotes(notes, version);
  for (const path of releaseVersionPaths) {
    const absolute = resolve(root, path);
    writeFileSync(absolute, JSON.stringify({ ...JSON.parse(readFileSync(absolute, 'utf8')), version }, null, 2) + '\n');
  }
  mkdirSync(resolve(root, 'releases'), { recursive: true });
  if (!preparedNotesExist) writeFileSync(resolve(root, notesPath), notes, { flag: 'wx' });
  git(root, 'config', 'user.name', 'Astra Release Bot');
  git(root, 'config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
  git(root, 'add', '--', ...releaseVersionPaths, notesPath);
  git(root, 'diff', '--cached', '--check');
  git(root, 'commit', '-m', `chore(release): ${tag}`, '-m', `${sourceTrailer} ${sourceSha}`);
  const commit = git(root, 'rev-parse', 'HEAD');
  try {
    git(root, 'push', 'origin', `HEAD:refs/heads/${distribution.releaseBranch}`);
  } catch (error) {
    const actual = git(root, 'ls-remote', 'origin', `refs/heads/${distribution.releaseBranch}`).split(/\s+/u)[0];
    if (actual !== commit) throw new Error(`版本提交推送失败：${distribution.releaseBranch} 可能已更新，或分支规则不允许 Actions 写入；未强推。`, { cause: error });
  }
  return { ready: true, publish: true, commit_sha: commit, tag, source: sourceSha };
}

function main() {
  if (process.env.GITHUB_ACTIONS !== 'true' || !process.env.GITHUB_OUTPUT) throw new Error('此入口只在 GitHub Actions 中运行。');
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  let result;
  if (process.env.GITHUB_EVENT_NAME === 'push') {
    if (process.env.GITHUB_REPOSITORY !== distribution.repository) throw new Error('自动发布仓库与发行配置不一致。');
    if (event.deleted || event.ref !== `refs/heads/${distribution.releaseBranch}` || event.repository?.full_name !== distribution.repository) throw new Error(`自动发布只接受本仓库 ${distribution.releaseBranch} 推送。`);
    const origin = git(repositoryRoot, 'remote', 'get-url', 'origin');
    if (![`https://github.com/${distribution.repository}`, `https://github.com/${distribution.repository}.git`, `git@github.com:${distribution.repository}.git`].includes(origin)) throw new Error('origin 与发行仓库不一致。');
    if (process.env.ASTRA_AUTO_RELEASE === 'true') {
      const releases = JSON.parse(execFileSync('gh', ['api', `repos/${distribution.repository}/releases?per_page=100`, '--paginate', '--slurp'], { encoding: 'utf8' })).flat();
      result = prepareAutomaticCandidate({ root: repositoryRoot, sourceSha: event.after, releases });
    } else {
      // 普通 develop 推送只构建原始提交，不递增版本、不写入分支、不创建公开发行。
      const commit = git(repositoryRoot, 'rev-parse', 'HEAD');
      if (!/^[a-f0-9]{40}$/u.test(event.after ?? '') || commit !== event.after) throw new Error('构建候选必须精确匹配本次推送提交。');
      result = { ready: true, publish: false, commit_sha: commit, tag: releaseTag(packageVersion(repositoryRoot)) };
    }
  } else if (process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    const publish = parseBoolean('publish_release', String(event.inputs?.publish_release ?? 'false'), false);
    const commit = git(repositoryRoot, 'rev-parse', 'HEAD');
    // 候选构建可在贡献者 fork 运行；公开发布仍要求显式绑定候选提交和标签。
    if (publish) {
      if (process.env.GITHUB_REPOSITORY !== distribution.repository) throw new Error('公开发布仓库与发行配置不一致。');
      if (!/^[a-f0-9]{40}$/u.test(event.inputs?.commit_sha ?? '') || event.inputs.commit_sha !== commit) throw new Error('公开发布要求显式填写与检出代码一致的 40 位提交。');
      if (!event.inputs?.tag) throw new Error('公开发布要求显式填写目标标签。');
    }
    result = {
      ready: true,
      publish,
      commit_sha: commit,
      tag: event.inputs?.tag || releaseTag(packageVersion(repositoryRoot)),
    };
  } else throw new Error('不支持的发布触发事件。');
  if (result.tag && !versionFromReleaseTag(result.tag)) throw new Error('发行标签格式不正确。');
  result.require_apple_distribution = parseBoolean('REQUIRE_APPLE_DISTRIBUTION', process.env.REQUIRE_APPLE_DISTRIBUTION, false);
  for (const [key, value] of Object.entries(result)) {
    if (key === 'reason') continue;
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  }
  console.log(result.reason ?? `发布候选：${result.tag} / ${result.commit_sha}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
