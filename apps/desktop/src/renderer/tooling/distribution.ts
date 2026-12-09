import { createDistributionContext } from '@astra/shared';
import { desktopDistribution } from '@astra/distribution';

/** 渲染端只读取构建绑定的发行信息。 */
export const { appName: distributionAppName, astraDistribution, astraReleaseBaseUrl } = createDistributionContext(desktopDistribution);
