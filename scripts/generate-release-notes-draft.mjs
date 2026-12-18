#!/usr/bin/env node
import { readDistributionVersion, distributionAppName, distributionArtifactPrefix, versionFromReleaseTag, astraDistribution } from './desktop-distribution.mjs';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assertVersionAfterTag, parseBoolean, requiredVersion } from './release-script-utils.mjs';

/** 用户向分组与 conventional commit 类型的映射；数组顺序即正文展示顺序。 */
const changeGroups = [
  { types: ['feat'], title: '新增功能' },
  { types: ['fix'], title: '问题修复' },
  { types: ['perf'], title: '性能优化' },
  { types: ['refactor', 'revert'], title: '改进与调整' },
];

/** 匹配 conventional commit；非用户向类型（chore/style/docs/test/build/ci）不进入发布正文。 */
const conventionalCommitPattern = /^(feat|fix|perf|refactor|revert|docs|style|chore|test|build|ci)(?:\(([^)]+)\))?(!)?:\s+(.+)$/u;

/* global console, process */
process.on('uncaughtException', (error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

const repositoryRoot = resolve(import.meta.dirname, '..');
const releaseVersion = requiredVersion(process.env.RELEASE_VERSION);
const includeWorktree = parseBoolean('INCLUDE_WORKTREE', process.env.INCLUDE_WORKTREE, true);
const releaseContext = boundedText(process.env.RELEASE_CONTEXT, 2_000);
const automatedRelease = parseBoolean('AUTOMATED_RELEASE', process.env.AUTOMATED_RELEASE, false);
const baseTag = resolveBaseTag(process.env.BASE_TAG);
const headSha = git(['rev-parse', 'HEAD']);
const shortHeadSha = git(['rev-parse', '--short=12', 'HEAD']);
const branch = git(['branch', '--show-current']) || '(detached HEAD)';
const unresolvedMarkerPattern = /(?<![\p{L}\p{N}])(?:待确认|待验证|待发布门禁确认|尚未确认|尚未验证)(?![\p{L}\p{N}])|\b(?:TODO|TBD)\b/iu;

assertAncestor(baseTag, headSha);
assertVersionAfterTag(releaseVersion, baseTag, '。');

const outputDirectory = resolveOutputDirectory(releaseVersion, shortHeadSha);
mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
const evidencePath = join(outputDirectory, `${distributionArtifactPrefix}-${releaseVersion}-release-evidence.md`);
const draftPath = join(outputDirectory, `${distributionArtifactPrefix}-${releaseVersion}-release-notes-draft.md`);

const commitsText = git(['log', '--no-merges', '--format=- %s', `${baseTag}..${headSha}`], { maxBuffer: 4 * 1024 * 1024 });
const evidence = buildEvidence(commitsText);
writeFileSync(evidencePath, evidence, { mode: 0o600 });

/** 发布内容正文只由提交消息确定性生成，不调用任何 AI 模型或外部能力令牌。 */
const markdown = normalizeMarkdown(buildReleaseNotes(commitsText));
validateDraft(markdown);
writeFileSync(draftPath, markdown, { mode: 0o600 });

console.log(`Astra 发布内容草稿：版本 ${releaseVersion}，范围 ${baseTag}..${shortHeadSha}`);
console.log('发布内容已按提交消息确定性生成（无 AI 模型介入）。');
console.log(`发布内容草稿：${draftPath}`);
console.log(`生成证据：${evidencePath}`);
console.log(`ASTRA_ARTIFACT_FILE=${draftPath}`);
console.log(`ASTRA_ARTIFACT_FILE=${evidencePath}`);

function buildReleaseNotes(commitsText) {
  const changes = buildChangesMarkdown(parseConventionalCommits(commitsText));
  const validationLine = automatedRelease ? '- 公开 Release 只在固定候选提交通过静态检查、macOS 与 Windows 双架构正式打包及安装包完整性校验后创建；两端更新清单与安装包摘要核对一致后公开。' : '- 当前为候选草稿，正式结果待发布门禁确认。';
  return [
    `# ${distributionAppName} ${releaseVersion} 更新内容`,
    '',
    '## 本次更新',
    '',
    changes,
    '',
    '## 如何升级',
    '',
    ...(astraDistribution.homebrewEnabled ? [`- Homebrew 用户可执行 \`brew upgrade --cask ${astraDistribution.homebrewTap}/${astraDistribution.cask}\`。`] : []),
    `- macOS 用户也可以下载 \`${distributionArtifactPrefix}-${releaseVersion}-arm64.dmg\`，退出正在运行的 ${distributionAppName} 后覆盖安装。`,
    `- Windows 用户请按系统架构下载 \`${distributionArtifactPrefix}-${releaseVersion}-win32-x64.exe\` 或 \`${distributionArtifactPrefix}-${releaseVersion}-win32-arm64.exe\`，退出应用后安装。`,
    '',
    '## 系统要求与已知限制',
    '',
    `- 最低系统版本：macOS ${readMinimumSystemVersion() ?? '以公开安装包配置为准'}。`,
    '- Windows 支持 Windows 10 22H2 和 Windows 11，提供 x64 与 ARM64 安装包。',
    '- 若公开清单显示应用尚未完成 Developer ID 签名或 Apple 公证，首次启动可能需要按 macOS 提示手动确认。',
    '- 若 Windows 清单标记为未签名，系统可能提示未知发布者；请核对官方来源后手动安装。',
    '',
    '## 发布验证',
    '',
    validationLine,
    '- 公开资产必须与 GitHub 服务端摘要、更新清单和 Homebrew Cask 保持一致。',
    '',
  ].join('\n');
}

/** 从 git log 文本解析 conventional commit，按用户向类型分组；同一 subject 只保留一次。 */
function parseConventionalCommits(commitsText) {
  const groups = new Map(changeGroups.map((group) => [group.title, []]));
  const seen = new Set();
  for (const rawLine of commitsText.split('\n')) {
    const line = rawLine.replace(/^-\s+/u, '').trim();
    const match = conventionalCommitPattern.exec(line);
    if (!match) continue;
    const [, type, , , subject] = match;
    const group = changeGroups.find((item) => item.types.includes(type));
    if (!group) continue;
    if (seen.has(subject)) continue;
    seen.add(subject);
    /** subject 以 ' - ' 分隔主标题与逐条细节。 */
    const parts = subject
      .split(/\s+-\s+/u)
      .map((part) => part.trim())
      .filter(Boolean);
    groups.get(group.title).push(parts);
  }
  return groups;
}

/** 将分组后的提交渲染为“本次更新”正文；主体作一级列表，细节缩进为二级列表。 */
function buildChangesMarkdown(groups) {
  const sections = [];
  for (const group of changeGroups) {
    const items = groups.get(group.title) ?? [];
    if (!items.length) continue;
    sections.push(`### ${group.title}`, '');
    for (const parts of items) {
      const [headline, ...details] = parts;
      sections.push(`- ${headline}`);
      for (const detail of details) sections.push(`  - ${detail}`);
    }
    sections.push('');
  }
  return sections.length ? sections.join('\n').trim() : `- 本版本收录了 ${baseTag} 之后进入候选提交的功能改进与问题修复。`;
}

function buildEvidence(commitsText) {
  const committedFiles = git(['diff', '--name-status', `${baseTag}..${headSha}`], { maxBuffer: 4 * 1024 * 1024 });
  const committedStat = git(['diff', '--stat', `${baseTag}..${headSha}`], { maxBuffer: 4 * 1024 * 1024 });
  const worktreeStatus = includeWorktree ? git(['status', '--short'], { maxBuffer: 4 * 1024 * 1024 }) : '按参数忽略工作区未提交变更。';
  const packageVersion = readPackageVersion(join(repositoryRoot, 'package.json'));
  const desktopVersion = readPackageVersion(join(repositoryRoot, 'apps', 'desktop', 'package.json'));
  const minimumSystemVersion = readMinimumSystemVersion();

  return [
    '# Astra 发布内容生成证据',
    '',
    '## 候选版本',
    '',
    `- 目标版本：${releaseVersion}`,
    `- 基线标签：${baseTag}`,
    `- 候选提交：${headSha}`,
    `- 当前分支：${branch}`,
    `- 独立发行版本：${readDistributionVersion()}`,
    `- 上游根包版本：${packageVersion}`,
    `- 上游桌面包版本：${desktopVersion}`,
    `- 最低系统版本配置：${minimumSystemVersion ?? '未读取到'}`,
    `- 包含未提交工作区：${includeWorktree ? '是' : '否'}`,
    '',
    '## 用户补充范围',
    '',
    releaseContext || '未提供。',
    '',
    '## 提交摘要',
    '',
    commitsText || '基线标签之后没有普通提交。',
    '',
    '## 已提交文件变化',
    '',
    '```text',
    committedFiles || '无',
    '```',
    '',
    '## 变更统计',
    '',
    '```text',
    committedStat || '无',
    '```',
    '',
    '## 当前工作区',
    '',
    '```text',
    worktreeStatus || '工作区干净。',
    '```',
    '',
    '## 证据边界',
    '',
    '- 本文件只证明 Git 范围、版本配置和工作区状态。',
    '- 发布正文仅由上述提交摘要中的 conventional commit 生成，不读取 dist 或历史发布正文。',
    '- 除非候选范围内存在同一提交对应的真实记录，否则不得声称 lint、typecheck、build、打包、桌面交互、签名、公证或公开发布已经通过。',
    '',
  ].join('\n');
}

function git(args, options = {}) {
  const result = spawnSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: options.maxBuffer ?? 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} 执行失败：${result.stderr.trim() || `退出码 ${result.status}`}`);
  }
  return result.stdout.trim();
}

function resolveBaseTag(rawValue) {
  const requested = rawValue?.trim();
  const tag = requested || git(['describe', '--tags', '--abbrev=0']);
  if (!versionFromReleaseTag(tag)) {
    throw new Error(`BASE_TAG 必须是稳定版本标签，例如 0.1.9；当前值为 ${tag || 'empty'}。`);
  }
  git(['rev-parse', '--verify', `${tag}^{commit}`]);
  return tag;
}

function assertAncestor(tag, head) {
  const result = spawnSync('git', ['merge-base', '--is-ancestor', `${tag}^{commit}`, head], { cwd: repositoryRoot, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`基线标签 ${tag} 不是当前候选提交的祖先。`);
}

function boundedText(rawValue, maxLength) {
  const value = rawValue?.trim() ?? '';
  if (value.length > maxLength) throw new Error(`RELEASE_CONTEXT 最多 ${maxLength} 个字符。`);
  return value;
}

function resolveOutputDirectory(version, shortSha) {
  const commandRunDirectory = process.env.ASTRA_COMMAND_RUN_DIR?.trim();
  if (commandRunDirectory) return resolve(commandRunDirectory);
  return mkdtempSync(join(tmpdir(), `astra-release-draft-${version}-${shortSha}-`));
}

function readPackageVersion(path) {
  return JSON.parse(readFileSync(path, 'utf8')).version ?? '未配置';
}

function readMinimumSystemVersion() {
  const builderConfig = readFileSync(join(repositoryRoot, 'apps', 'desktop', 'electron-builder.yml'), 'utf8');
  return builderConfig.match(/^\s*minimumSystemVersion:\s*["']?([^\s"']+)/mu)?.[1];
}

function normalizeMarkdown(value) {
  return `${value.replace(/\r\n/gu, '\n').trim()}\n`;
}

/** 当前候选正文必须包含标题、三个固定章节与两端升级入口；历史已发布正文不套用此规则。 */
function validateDraft(markdown) {
  const requiredTitle = `# ${distributionAppName} ${releaseVersion} 更新内容`;
  if (!markdown.startsWith(`${requiredTitle}\n`)) throw new Error(`发布内容标题必须是：${requiredTitle}`);
  for (const heading of ['## 如何升级', '## 系统要求与已知限制', '## 发布验证']) {
    if (!markdown.includes(`\n${heading}\n`)) throw new Error(`发布内容缺少必要章节：${heading}`);
  }
  if (astraDistribution.homebrewEnabled && !markdown.includes(`brew upgrade --cask ${astraDistribution.homebrewTap}/${astraDistribution.cask}`)) {
    throw new Error('发布内容缺少 Homebrew 升级命令。');
  }
  if (!markdown.includes(`${distributionArtifactPrefix}-${releaseVersion}-arm64.dmg`)) {
    throw new Error(`发布内容缺少版本化 DMG 名称：${distributionArtifactPrefix}-${releaseVersion}-arm64.dmg。`);
  }
  for (const arch of ['x64', 'arm64']) {
    if (!markdown.includes(`${distributionArtifactPrefix}-${releaseVersion}-win32-${arch}.exe`)) throw new Error(`发布内容缺少 Windows ${arch} 安装包名称。`);
  }
  if (!automatedRelease && !markdown.includes('待发布门禁确认')) {
    throw new Error('发布内容没有保留“待发布门禁确认”的验证边界。');
  }
  const unresolvedMarker = markdown.match(unresolvedMarkerPattern)?.[0];
  if (automatedRelease && unresolvedMarker) {
    throw new Error(`自动发布内容包含未解决占位“${unresolvedMarker}”，拒绝进入版本写入阶段。`);
  }
  const draftOnlyPublicationState = markdown.match(/本次发布前需完成以下验证流程|将由\s*(?:Release Workflow|发布流程)|发布流程将在草稿通过后执行|尚未发生/iu)?.[0];
  if (automatedRelease && draftOnlyPublicationState) {
    throw new Error(`自动发布内容包含只在草稿阶段成立的表述“${draftOnlyPublicationState}”，拒绝进入版本写入阶段。`);
  }
  if (/对\s*DMG\s*进行开发者签名和 Apple 公证/iu.test(markdown)) {
    throw new Error('发布内容无条件承诺 Developer ID 签名与 Apple 公证，拒绝进入版本写入阶段。');
  }
  if (markdown.length > 32_000) throw new Error('发布内容超过 32,000 字符，拒绝作为命令产物。');
  if (/releases\/v[^\s]+\.md|TASK_\d+/u.test(markdown)) {
    throw new Error('发布内容泄漏内部任务或发布文档路径，请调整生成范围后重试。');
  }
}
