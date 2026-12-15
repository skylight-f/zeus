interface QueueSubmission {
  status: string;
  pausedReason: string | null;
  providerTurnId?: string | null;
}

/** 只用实际待恢复的工作决定暂停标识。连接状态、历史中断和送达待核对都不能单独证明任务暂停。 */
export function conversationQueueIssue(submissions: readonly QueueSubmission[], latestTurn?: { status: string; completedAt: string | null; providerTurnId: string | null }): 'paused' | 'error' | undefined {
  let awaitingResume = false;
  for (const submission of submissions) {
    if (submission.status !== 'paused') continue;
    if (submission.pausedReason === 'runtime_rejected' || submission.pausedReason === 'preflight_failed') return 'error';
    // 已绑定轮次的消息只能依据轮次本身，不能因为送达未确认就提示继续执行。
    if (submission.providerTurnId) continue;
    switch (submission.pausedReason) {
      case 'interrupted':
      case 'recovered_unsent':
      case 'recovery_required':
      case 'transport_unavailable':
      case 'upgrade_interrupted':
        awaitingResume = true;
    }
  }
  if (awaitingResume || (latestTurn?.status === 'paused' && latestTurn.providerTurnId && !latestTurn.completedAt)) return 'paused';
}
