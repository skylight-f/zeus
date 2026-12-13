import { ArrowBendUpRightIcon } from '@phosphor-icons/react/dist/csr/ArrowBendUpRight';
import { QueueIcon } from '@phosphor-icons/react/dist/csr/Queue';
import type { AppShellSettings } from '../apiClient.js';
import { isMacOSPlatform, platformShortcutLabel } from '../platform.js';
import { Button } from '../ui/Button.js';
import type { SessionUiLanguage } from './ThreadItemView.js';

export type FollowUpBehavior = NonNullable<AppShellSettings['followUpBehavior']>;

/** 键盘和按钮都读取当前可用的操作，单次反选不会改写默认偏好。 */
export function followUpActions(preference: FollowUpBehavior | undefined, canSteer: boolean): { primary: FollowUpBehavior; alternate?: FollowUpBehavior } {
  if (!canSteer) return { primary: 'queue' };
  return preference === 'steer_now' ? { primary: 'steer_now', alternate: 'queue' } : { primary: 'queue', alternate: 'steer_now' };
}

export function ComposerFollowUpActions(props: { language: SessionUiLanguage; actions: ReturnType<typeof followUpActions>; disabled: boolean; queueReady: boolean; onSubmit: (delivery: FollowUpBehavior) => void }) {
  const zh = props.language === 'zh-CN';
  function action(delivery: FollowUpBehavior) {
    const steer = delivery === 'steer_now';
    const primary = delivery === props.actions.primary;
    const shortcut = primary ? 'Enter' : platformShortcutLabel('⌘Enter');
    const label = steer ? (zh ? '引导' : 'Steer') : zh ? '排队' : 'Queue';
    const help = steer ? (zh ? '补充给当前回复' : 'Add to the current response') : zh ? '当前回复结束后发送' : 'Send after the current response';
    const Icon = steer ? ArrowBendUpRightIcon : QueueIcon;
    return (
      <Button
        unstyled
        type="button"
        className="session-follow-up-action"
        data-primary={primary}
        aria-label={label}
        aria-description={help}
        data-icon-tooltip={`${label} · ${help}  ${shortcut}`}
        aria-keyshortcuts={primary ? 'Enter' : isMacOSPlatform() ? 'Meta+Enter' : 'Control+Enter'}
        disabled={props.disabled || (!steer && !props.queueReady)}
        onClick={() => props.onSubmit(delivery)}
      >
        <Icon aria-hidden="true" weight="bold" />
        <span>{label}</span>
      </Button>
    );
  }
  return (
    <span role="group" aria-label={zh ? '发送后续消息' : 'Send a follow-up'} className="session-follow-up-actions">
      {props.actions.alternate && action(props.actions.alternate)}
      {action(props.actions.primary)}
    </span>
  );
}
