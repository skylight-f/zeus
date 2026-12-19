import { distributionAppName, distributionArtifactPrefix } from './desktop-distribution.mjs';
import { astraDistribution, releaseTag, versionFromReleaseTag } from './desktop-distribution.mjs';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';

/** 并发发布操作全部结束后才返回或报错，防止清理临时文件时仍有上传在运行。 */
export async function waitForReleaseOperations(operations) {
  /** 保留任务顺序，同时收齐已启动操作的结果。 */
  const results = await Promise.allSettled(operations);
  /** 首个失败保留原始错误，且不会遗留后台写入。 */
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
  return results.map((result) => result.value);
}

export const windowsArchitectures = ['x64', 'arm64'];

/** 打包、上传和公开回验共用同一套发行身份和安装器命名规则。 */
export function validatePlatformManifest(manifest, platform, version, sourceCommit, singleArch) {
  if (
    manifest.app !== 'Astra' ||
    manifest.schemaVersion !== 1 ||
    manifest.displayName !== distributionAppName ||
    manifest.distributionId !== astraDistribution.id ||
    manifest.repository !== astraDistribution.repository ||
    manifest.channel !== astraDistribution.channel ||
    manifest.platform !== platform ||
    manifest.version !== version ||
    manifest.sourceCommit !== sourceCommit ||
    typeof manifest.signed !== 'boolean'
  )
    throw new Error(`${platform} 清单与 Astra 发行身份或候选提交不一致。`);
  if (manifest.releaseNotes !== undefined && (typeof manifest.releaseNotes !== 'string' || manifest.releaseNotes.length > 32_000)) {
    throw new Error(`${platform} 清单更新内容格式无效。`);
  }
  const architectures = singleArch ? [singleArch] : platform === 'win32' ? windowsArchitectures : ['arm64'];
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length !== architectures.length) throw new Error(`${platform} 清单安装器数量错误。`);
  return architectures.map((arch) => {
    const kind = platform === 'win32' ? 'exe' : 'dmg';
    const fileName = `${distributionArtifactPrefix}-${version}${platform === 'win32' ? '-win32' : ''}-${arch}.${kind}`;
    const artifact = manifest.artifacts.find((entry) => entry.arch === arch);
    if (
      !artifact ||
      artifact.platform !== platform ||
      artifact.kind !== kind ||
      artifact.fileName !== fileName ||
      artifact.downloadUrl !== `https://github.com/${astraDistribution.repository}/releases/download/${releaseTag(version)}/${fileName}` ||
      !/^[a-f0-9]{64}$/u.test(artifact.sha256) ||
      !Number.isSafeInteger(artifact.sizeBytes) ||
      artifact.sizeBytes <= 0
    )
      throw new Error(`安装包来源或摘要信息无效：${fileName}`);
    return artifact;
  });
}

export function requiredVersion(rawValue, name = 'RELEASE_VERSION') {
  const version = rawValue?.trim() ?? '';
  if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error(`${name} 为必填稳定版本号，例如 0.1.10。`);
  return version;
}

export function parseBoolean(name, rawValue, defaultValue) {
  if (rawValue === undefined || rawValue.trim() === '') return defaultValue;
  const normalized = rawValue.trim().toLocaleLowerCase();
  if (['1', 'true', 'yes'].includes(normalized)) return true;
  if (['0', 'false', 'no'].includes(normalized)) return false;
  throw new Error(`${name} 必须是布尔值；当前值为 ${rawValue}。`);
}

export function assertVersionAfterTag(version, tag, suffix = '') {
  const target = version.split('.').map(Number);
  const baseVersion = versionFromReleaseTag(tag);
  if (!baseVersion) throw new Error(`不属于本发行版的标签：${tag}`);
  const base = baseVersion.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (target[index] > base[index]) return;
    if (target[index] < base[index]) break;
  }
  throw new Error(`目标版本 ${version} 必须高于最新稳定标签 ${tag}${suffix}`);
}

export function validateReleaseNotes(markdown, version) {
  const requiredTitle = `# ${distributionAppName} ${version} 更新内容`;
  if (!markdown.startsWith(`${requiredTitle}\n`)) throw new Error(`Release notes 标题必须是：${requiredTitle}`);
  for (const heading of ['## 如何升级', '## 系统要求与已知限制', '## 发布验证']) {
    if (!markdown.includes(`\n${heading}\n`)) throw new Error(`Release notes 缺少必要章节：${heading}`);
  }
  if (astraDistribution.homebrewEnabled && !markdown.includes(`brew upgrade --cask ${astraDistribution.homebrewTap}/${astraDistribution.cask}`)) throw new Error('Release notes 缺少 Homebrew 升级命令。');
  if (!markdown.includes(`${distributionArtifactPrefix}-${version}-arm64.dmg`)) throw new Error(`Release notes 缺少版本化 DMG 名称：${distributionArtifactPrefix}-${version}-arm64.dmg。`);
  if (/releases\/v[^\s]+\.md|TASK_\d+/u.test(markdown)) throw new Error('Release notes 泄漏内部任务或发布文档路径。');
  const leakedCommentary = markdown.match(/用户要求只返回|confidence\s*[=:：]|uncertainties\s*[=:：]|以下无其他字段|最终正文如上/iu)?.[0];
  if (leakedCommentary) throw new Error(`Release notes 混入生成过程说明“${leakedCommentary}”。`);
  const draftOnlyPublicationState = markdown.match(/本次发布前需完成以下验证流程|将由\s*(?:Release Workflow|发布流程)|发布流程将在草稿通过后执行|尚未发生/iu)?.[0];
  if (draftOnlyPublicationState) throw new Error(`Release notes 包含只在草稿阶段成立的表述“${draftOnlyPublicationState}”。`);
  if (/对\s*DMG\s*进行开发者签名和 Apple 公证/iu.test(markdown)) throw new Error('Release notes 无条件承诺 Developer ID 签名与 Apple 公证。');
}

export function validateReleaseNotesFile(path, version) {
  if (!existsSync(path) || statSync(path).size === 0) throw new Error(`缺少已审阅的 Release notes：${path}`);
  validateReleaseNotes(readFileSync(path, 'utf8'), version);
}

export function sha256Text(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function sha256File(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}
