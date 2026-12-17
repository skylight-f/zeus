/**
 * 会话选择交给 React 批次提交，不强制同步渲染整棵工作区。
 *
 * 导航身份在 applySelection 内先写入 ref，因此批次提交不影响后续选择代次核对；
 * 这也与「重复选择同一会话」的既有直接调用路径保持一致。
 */
export async function transitionConversation(update: () => boolean): Promise<void> {
  update();
}
