import { usesLegacyAstraDataNames } from '@astra/local-server/astra-data-layout';
import { createHash } from 'node:crypto';
import type { AstraDataRootProfile } from './dataRootIdentity.js';
import { canonicalizeAstraDataRootPath } from './astraDataRootPath.js';

/**
 * 既有数据根继续读取旧 Keychain 项，新数据根使用 Astra。Test 与 development 按规范数据根隔离，
 * 避免任务 worktree、开发环境与正式应用共享或覆盖凭据。
 */
export function resolveDesktopKeychainService(input: { profile: AstraDataRootProfile; dataRootPath: string } | { testDistribution: boolean; dataRootPath: string }): string {
  const profile = 'profile' in input ? input.profile : input.testDistribution ? 'test' : 'production';
  const service = usesLegacyAstraDataNames(input.dataRootPath) ? 'Zeus' : 'Astra';
  if (profile === 'production') return service;
  /** 钥匙串隔离必须绑定真实数据根，避免 `/tmp` 与 `/private/tmp` 为同一目录生成两套凭据。 */
  const identity = createHash('sha256').update(canonicalizeAstraDataRootPath(input.dataRootPath)).digest('hex').slice(0, 16);
  return profile === 'test' ? `${service} Test ${identity}` : `${service} Development ${identity}`;
}
