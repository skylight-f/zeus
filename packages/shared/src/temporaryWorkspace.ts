/** 无项目会话的内部存储容器；不要求用户创建或选择项目。 */
export const temporaryWorkspaceId = 'project_astra_temporary_sessions';

/** 自动化会话的内部归属，规则选择的项目只作为每轮目标。 */
export const automationWorkspaceId = 'project_astra_automation_sessions';

/** 托管目录不参与项目配置、代码工具或业务项目选择。 */
export function isManagedWorkspaceId(id: string): boolean {
  return id === temporaryWorkspaceId || id === automationWorkspaceId;
}
