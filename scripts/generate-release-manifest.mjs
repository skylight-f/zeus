#!/usr/bin/env node
import { distributionAppName, distributionArtifactPrefix, readDistributionVersion } from './desktop-distribution.mjs';
import { releaseTag } from './desktop-distribution.mjs';
/* global console, process */
import { astraDistribution } from './desktop-distribution.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseBoolean, sha256File } from './release-script-utils.mjs';

/** Node 24 原生剥离 TypeScript 类型；旧版运行时（如 Node 20）通过 tsx 加载同一源码模块。 */
const { boundedReleaseNotes, extractReleaseNotes } = process.features.typescript ? await import('../packages/shared/src/releaseNotes.ts') : await importWithTsx();

async function importWithTsx() {
  const { register } = await import('tsx/esm/api');
  register();
  return import('../packages/shared/src/releaseNotes.ts');
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, '..');
const defaultRepository = astraDistribution.repository;
const defaultHomebrewTap = astraDistribution.homebrewTap;
const currentExecutionHostProtocolVersion = 2;

function normalizeVersion(version) {
  const trimmed = String(version ?? '')
    .trim()
    .replace(/^v/u, '');
  return trimmed || '0.0.0';
}

function normalizeRepository(repository) {
  const trimmed = String(repository ?? '')
    .trim()
    .replace(/^https:\/\/github\.com\//u, '')
    .replace(/\.git$/u, '');
  return trimmed || defaultRepository;
}

function normalizeHomebrewTap(homebrewTap) {
  const trimmed = String(homebrewTap ?? '')
    .trim()
    .replace(/^https:\/\/github\.com\//u, '')
    .replace(/\.git$/u, '');
  return trimmed || defaultHomebrewTap;
}

export function renderReleaseManifest(input) {
  const version = normalizeVersion(input.version);
  const repository = normalizeRepository(input.repository);
  const homebrewTap = normalizeHomebrewTap(input.homebrewTap);
  if (repository !== astraDistribution.repository || homebrewTap !== astraDistribution.homebrewTap) throw new Error('发布来源与发行配置不一致。');
  if ((input.channel ?? 'stable') !== astraDistribution.channel) throw new Error('发布渠道与发行配置不一致。');
  const tag = releaseTag(version);
  /** 同一发布生成独立平台清单，避免破坏已安装 macOS 客户端。 */
  const platform = input.platform ?? 'darwin';
  if (!['darwin', 'win32'].includes(platform)) throw new Error('发布清单平台无效。');
  const releaseBaseUrl = `https://github.com/${repository}/releases`;
  const releaseDownloadBaseUrl = `${releaseBaseUrl}/download/${tag}`;
  const manifest = {
    // app 是既有更新协议标识，改名只改变展示字段及安装包名称。
    app: 'Astra',
    displayName: distributionAppName,
    distributionId: astraDistribution.id,
    platform,
    // 保留固定候选身份，发布时复核制品确实来自本次提交。
    sourceCommit: input.sourceCommit ?? null,
    schemaVersion: 1,
    version,
    channel: input.channel ?? 'stable',
    repository,
    releasePageUrl: `${releaseBaseUrl}/tag/${tag}`,
    latestReleaseUrl: `${releaseBaseUrl}/latest`,
    releaseNotesUrl: `${releaseBaseUrl}/tag/${tag}`,
    ...(input.releaseNotes ? { releaseNotes: input.releaseNotes } : {}),
    publishedAt: input.publishedAt ?? new Date(0).toISOString(),
    signed: Boolean(input.signed),
    notarized: Boolean(input.notarized),
    minimumSystemVersion: input.minimumSystemVersion ?? (platform === 'win32' ? '10.0.19045' : '13.0'),
    executionHostProtocolVersion: Number.isInteger(input.executionHostProtocolVersion) && input.executionHostProtocolVersion > 0 ? input.executionHostProtocolVersion : currentExecutionHostProtocolVersion,
    // 只写入真实产物名、hash 和下载地址，不包含任何本机 dist 绝对路径。
    artifacts: (input.artifacts ?? []).map((artifact) => ({
      platform,
      arch: artifact.arch,
      kind: artifact.kind,
      fileName: artifact.fileName,
      sha256: artifact.sha256,
      sizeBytes: typeof artifact.sizeBytes === 'number' ? artifact.sizeBytes : null,
      downloadUrl: artifact.downloadUrl ?? `${releaseDownloadBaseUrl}/${encodeURIComponent(artifact.fileName)}`,
    })),
    homebrew:
      platform === 'darwin'
        ? {
            enabled: astraDistribution.homebrewEnabled,
            tap: homebrewTap,
            cask: astraDistribution.cask,
            installCommand: `brew install --cask ${homebrewTap}/${astraDistribution.cask}`,
            upgradeCommand: `brew upgrade --cask ${homebrewTap}/${astraDistribution.cask}`,
          }
        : null,
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function readReleaseNotes(version) {
  const tag = releaseTag(version);
  const notesPath = join(rootDir, 'releases', `${tag}.md`);
  if (!existsSync(notesPath)) return undefined;
  return boundedReleaseNotes(extractReleaseNotes(readFileSync(notesPath, 'utf8')));
}

async function discoverArtifacts({ distDir, version, repository, platform }) {
  const files = await readdir(distDir).catch(() => []);
  const artifacts = [];
  for (const fileName of files) {
    const match = fileName.match(new RegExp(`^${distributionArtifactPrefix}-${version}${platform === 'win32' ? '-win32' : ''}-(arm64|x64)\\.(${platform === 'win32' ? 'exe' : 'dmg'})$`, 'u'));
    if (!match) continue;
    const filePath = join(distDir, fileName);
    const fileStat = await stat(filePath);
    artifacts.push({
      arch: match[1],
      kind: match[2],
      fileName,
      sha256: await sha256File(filePath),
      sizeBytes: fileStat.size,
      downloadUrl: `https://github.com/${repository}/releases/download/${releaseTag(version)}/${encodeURIComponent(fileName)}`,
    });
  }
  return artifacts.sort((left, right) => `${left.arch}-${left.kind}`.localeCompare(`${right.arch}-${right.kind}`));
}

export async function generateReleaseManifest({
  version,
  channel = 'stable',
  repository = defaultRepository,
  homebrewTap = defaultHomebrewTap,
  outputPath,
  distDir = join(rootDir, 'dist'),
  signed = false,
  notarized = false,
  platform = 'darwin',
}) {
  const normalizedVersion = normalizeVersion(version);
  const normalizedRepository = normalizeRepository(repository);
  const normalizedHomebrewTap = normalizeHomebrewTap(homebrewTap);
  const artifacts = await discoverArtifacts({
    distDir,
    version: normalizedVersion,
    repository: normalizedRepository,
    platform,
  });
  const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: rootDir, encoding: 'utf8' }).trim();
  const content = renderReleaseManifest({
    sourceCommit,
    version: normalizedVersion,
    channel,
    repository: normalizedRepository,
    homebrewTap: normalizedHomebrewTap,
    platform,
    signed,
    notarized,
    publishedAt: new Date().toISOString(),
    releaseNotes: readReleaseNotes(normalizedVersion),
    artifacts,
  });
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, content, 'utf8');
  return { outputPath, artifactCount: artifacts.length };
}

async function main() {
  const version = process.argv[2] ?? readDistributionVersion();
  const channel = process.argv[3] ?? 'stable';
  const repository = process.argv[4] ?? defaultRepository;
  const outputPath = process.argv[5] ?? join(rootDir, 'dist', 'astra-release-manifest.json');
  const homebrewTap = process.argv[6] ?? defaultHomebrewTap;
  const signed = parseBoolean('ASTRA_RELEASE_SIGNED', process.argv[7] ?? process.env.ASTRA_RELEASE_SIGNED, false);
  const notarized = parseBoolean('ASTRA_RELEASE_NOTARIZED', process.argv[8] ?? process.env.ASTRA_RELEASE_NOTARIZED, false);
  const distDir = resolve(rootDir, process.env.ASTRA_RELEASE_OUTPUT_DIR?.trim() || 'dist');
  const result = await generateReleaseManifest({
    version,
    channel,
    repository,
    homebrewTap,
    outputPath,
    distDir,
    signed,
    notarized,
  });
  console.log(`Astra release manifest generated: ${result.outputPath}; artifacts=${result.artifactCount}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
