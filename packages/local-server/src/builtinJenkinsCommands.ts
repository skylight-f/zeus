import { CommandDefinitionRepository, SettingRepository, type AstraDatabase } from '@astra/storage';
import { type CommandDefinitionInput, type CommandParameterDefinition, type CommandShell, validateCommandDefinitionInput } from '@astra/shared';

/** Jenkins 内置命令只负责启动随包 runner，实例地址与凭据由设置页保存并通过运行环境注入。 */
export function builtinJenkinsInvocation(platform: NodeJS.Platform = process.platform): { command: string; shell: CommandShell } {
  return platform === 'win32'
    ? { shell: 'powershell', command: `$env:ELECTRON_RUN_AS_NODE='1'; & $env:ASTRA_BUILTIN_NODE $env:ASTRA_BUILTIN_JENKINS; exit $LASTEXITCODE` }
    : { shell: 'sh', command: `ELECTRON_RUN_AS_NODE=1 "$ASTRA_BUILTIN_NODE" "$ASTRA_BUILTIN_JENKINS"` };
}

/** 运行参数只保留任务与构建版本；实例地址和 API Token 在「设置 → 第三方接入」中维护。 */
const jenkinsParameters: CommandParameterDefinition[] = [
  {
    key: 'JENKINS_INSTANCE',
    label: 'Jenkins 实例',
    description: '填写设置中保存的 Jenkins 实例地址或 ID；只配置一个实例时可留空自动使用该实例。',
    type: 'string',
    required: false,
    sensitive: false,
  },
  {
    key: 'JENKINS_JOB',
    label: 'Jenkins Job',
    description: '填写 Job 名称（如 TEST-FE: EOS_LBBC-BP-WEB）或粘贴 Job 页面链接，点击「解析构建参数」可读取参数选项。',
    type: 'string',
    required: true,
    sensitive: false,
  },
  {
    key: 'BASE_VERSION',
    label: 'base_version',
    description: '传给 Jenkins 构建参数 base_version；留空时不提交该参数，沿用 Jenkins 任务默认值。',
    type: 'string',
    required: false,
    sensitive: false,
  },
  {
    key: 'APP_VERSION',
    label: 'app_version',
    description: '传给 Jenkins 构建参数 app_version；留空时不提交该参数，沿用 Jenkins 任务默认值。',
    type: 'string',
    required: false,
    sensitive: false,
  },
  {
    key: 'JENKINS_PARAMETERS',
    label: '其他构建参数',
    description: '可选，格式 key=value;key2=value2，用于传递该 Job 的其他参数；同名参数以 base_version/app_version 为准。',
    type: 'string',
    required: false,
    sensitive: false,
  },
];

export const builtinJenkinsCommand: CommandDefinitionInput = {
  kind: 'jenkins',
  name: 'jenkins-build',
  aliases: ['jenkins'],
  title: 'Jenkins 构建',
  description: '使用「设置 → 第三方接入」中保存的 Jenkins 实例触发参数化构建，并实时输出队列状态与完整控制台日志。构建结果非 SUCCESS 时命令失败；停止命令会尝试取消排队中的任务或中止正在运行的构建。',
  ...builtinJenkinsInvocation(),
  parameters: jenkinsParameters,
  timeoutSeconds: 3_600,
  enabled: true,
  riskFlags: { gitWrite: false, outsideProjectWrite: false, externalServiceWrite: true },
};

const knownJenkinsTemplates = (['darwin', 'win32'] as const).map((platform) => builtinJenkinsInvocation(platform));
const legacyParameterKeys = ['JENKINS_URL', 'JENKINS_JOB', 'JENKINS_USER', 'JENKINS_TOKEN', 'BASE_VERSION', 'APP_VERSION', 'JENKINS_PARAMETERS'];

/** 首次启动安装内置 Jenkins 命令；已安装过旧参数模板时升级为引用已保存实例。 */
export function installBuiltinJenkinsCommands(db: AstraDatabase): void {
  const installationKey = 'commands.builtinJenkinsInstalled';
  const settings = new SettingRepository(db);
  const definitions = new CommandDefinitionRepository(db);
  if (settings.getJson<boolean>(installationKey)) {
    const existing = definitions.getById('builtin_jenkins-build');
    if (!existing) return;
    const templateKnown = knownJenkinsTemplates.some((candidate) => candidate.command === existing.command && candidate.shell === (existing.shell ?? 'sh'));
    const parameters = existing.parameters.map((parameter) => parameter.key);
    const legacyParameters = parameters.length === legacyParameterKeys.length && parameters.every((key, index) => key === legacyParameterKeys[index]);
    const needsKind = existing.kind !== 'jenkins';
    if (!templateKnown || (!legacyParameters && !needsKind)) return;
    definitions.update(existing.id, {
      ...existing,
      kind: 'jenkins',
      ...(legacyParameters ? { description: builtinJenkinsCommand.description, parameters: builtinJenkinsCommand.parameters } : {}),
      revision: existing.revision + 1,
    });
    return;
  }
  if (validateCommandDefinitionInput(builtinJenkinsCommand).length > 0) throw new Error('内置 Jenkins 命令定义无效。');
  db.transaction(() => {
    if (definitions.findTokenConflicts({ scope: 'global', projectId: null, tokens: [builtinJenkinsCommand.name, ...(builtinJenkinsCommand.aliases ?? [])] }).length === 0) {
      definitions.create({ ...builtinJenkinsCommand, id: `builtin_${builtinJenkinsCommand.name}`, scope: 'global', projectId: null });
    }
    settings.setJson(installationKey, true);
  });
}
