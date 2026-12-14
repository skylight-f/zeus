import { isNativeApiRecord, nativeApiError, type createConversationApplicationOperations } from './conversationApplicationOperations.js';
import type { AutomationSchedulerOptions } from './automationScheduler.js';

type ConversationOperations = ReturnType<typeof createConversationApplicationOperations>;

// 规则的所有触发沿用同一会话，只有每次提交的幂等身份不同。
export function createAutomationConversationDispatch(execute: ConversationOperations['executeConversationDispatchMessage']): AutomationSchedulerOptions['dispatch'] {
  return async ({ run, snapshot, project, projects, conversationId }) => {
    const idempotencyKey = 'automation:' + run.id;
    const event = run.sourceEvent;
    const context = [
      '这是自动化规则的一次执行。仅执行本轮指令，不重复执行历史轮次，不将历史确认作为本次授权，不自行创建或修改规则。',
      '自动化名称：' + snapshot.name,
      '计划触发时间：' + run.scheduledAt + '，规则时区：' + snapshot.timezone,
      ...(event ? ['来源事件：' + JSON.stringify({ projectId: event.projectId, taskId: event.taskId, eventType: event.eventType })] : []),
    ];
    const result = await execute({
      params: { projectId: project.id, conversationId },
      body: {
        content: [...context, automationTurnPrompt(snapshot.prompt, projects)].join('\n'),
        displayText: snapshot.prompt,
        delivery: 'queue',
        idempotencyKey,
        clientUserMessageId: idempotencyKey,
        permissionMode: snapshot.permissionMode,
        collaborationMode: 'default',
      },
      operationIdentity: idempotencyKey,
      providerWriteLifecycle: { markPrepared: async () => undefined, markRpcStarted: () => undefined },
    });
    return readAcceptance(result.body);
  };
}

/** 把服务端冻结的项目顺序写进本轮指令，模型不得再把项目拆成会话。 */
function automationTurnPrompt(prompt: string, projects: Array<{ id: string; name: string; localPath: string }>): string {
  if (projects.length === 0) {
    return ['你正在执行一次无项目自动化。本次触发只有一个会话和一个轮次。', '本次运行未选择任何用户项目。不要读取、修改或推断任何用户项目；仅在 Astra 自动化工作区内完成不依赖项目的工作。', '', '用户指令：', prompt].join('\n');
  }
  /** 目标清单保留用户配置顺序，避免模型自行重排。 */
  const targets = projects.map((project, index) => `${index + 1}. ${project.name}\n   目录：${project.localPath}`).join('\n');
  return [
    '本次触发在当前会话内完成。当前工作目录是 Astra 内部自动化目录，请按本轮目标清单中的绝对路径访问项目，不沿用历史轮次的目标。',
    '请按下列顺序将用户指令应用到每个目标项目，保留项目之间的上下文，并明确区分各项目结果；不要为项目另建会话。',
    '',
    '目标项目：',
    targets,
    '',
    '用户指令：',
    prompt,
  ].join('\n');
}

function readAcceptance(value: unknown): { conversationId: string; submissionId: string } {
  const body: Record<string, unknown> = isNativeApiRecord(value) ? value : {};
  const conversation: Record<string, unknown> = isNativeApiRecord(body.conversation) ? body.conversation : {};
  const submission: Record<string, unknown> = isNativeApiRecord(body.submission) ? body.submission : {};
  if (typeof conversation.id !== 'string' || typeof submission.id !== 'string') throw nativeApiError('ASTRA_AUTOMATION_ACCEPTANCE_INVALID', '自动化会话接收结果缺少持久身份。');
  return { conversationId: conversation.id, submissionId: submission.id };
}
