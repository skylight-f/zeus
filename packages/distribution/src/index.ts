import type { DistributionConfig } from '@astra/shared';
import config from './config.json' with { type: 'json' };

/** Astra 发行信息只在此包维护，应用入口负责注入。 */
export const desktopDistribution = {
  ...config,
  channel: config.channel as DistributionConfig['channel'],
} satisfies DistributionConfig;

/** 只迁移本发行版改名前的固定仓库，不从网络重定向推断新的信任来源。 */
const previousReleaseRepository = 'skylight-f/zeus';

function supportsRepositoryMigration(distribution: DistributionConfig): boolean {
  return distribution.id === 'skylight-f.zeus' && desktopDistribution.id === distribution.id && desktopDistribution.repository === 'skylight-f/Astra';
}

export function resolveUpdateDistribution(distribution: DistributionConfig = desktopDistribution): DistributionConfig {
  if (distribution.repository !== previousReleaseRepository || !supportsRepositoryMigration(distribution)) return distribution;
  return { ...distribution, repository: desktopDistribution.repository };
}

/** 旧版默认地址仅用于本地精确匹配，不加入网络来源白名单。 */
export function isPreviousReleaseManifestUrl(candidate: string, distribution: DistributionConfig, fileName: string): boolean {
  return supportsRepositoryMigration(distribution) && desktopDistribution.repository === distribution.repository && candidate === `https://github.com/${previousReleaseRepository}/releases/latest/download/${fileName}`;
}
