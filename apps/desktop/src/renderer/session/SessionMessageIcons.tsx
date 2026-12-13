import type { IconProps } from '@phosphor-icons/react';
import { ArrowsInSimpleIcon } from '@phosphor-icons/react/dist/csr/ArrowsInSimple';
import { ArrowsOutSimpleIcon } from '@phosphor-icons/react/dist/csr/ArrowsOutSimple';
import { CheckIcon } from '@phosphor-icons/react/dist/csr/Check';
import { CoinsIcon } from '@phosphor-icons/react/dist/csr/Coins';
import { CopySimpleIcon } from '@phosphor-icons/react/dist/csr/CopySimple';
import { DeviceMobileIcon } from '@phosphor-icons/react/dist/csr/DeviceMobile';
import { MoneyIcon } from '@phosphor-icons/react/dist/csr/Money';
import { PencilSimpleIcon } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { ThumbsDownIcon } from '@phosphor-icons/react/dist/csr/ThumbsDown';
import { ThumbsUpIcon } from '@phosphor-icons/react/dist/csr/ThumbsUp';

/** 消息按钮本身提供名称和操作提示，图形只表达动作或反馈状态。 */
type MessageIconProps = Omit<IconProps, 'children' | 'weight'>;

export function MessageCopyIcon(props: MessageIconProps) {
  return <CopySimpleIcon {...props} weight="regular" aria-hidden="true" focusable="false" />;
}

export function MessageCheckIcon(props: MessageIconProps) {
  return <CheckIcon {...props} weight="bold" aria-hidden="true" focusable="false" />;
}

export function MessageEditIcon(props: MessageIconProps) {
  return <PencilSimpleIcon {...props} weight="regular" aria-hidden="true" focusable="false" />;
}

export function MessageTokenIcon(props: MessageIconProps) {
  return <CoinsIcon {...props} weight="regular" aria-hidden="true" focusable="false" />;
}

export function MessageCostIcon(props: MessageIconProps) {
  return <MoneyIcon {...props} weight="regular" aria-hidden="true" focusable="false" />;
}

export function MessageRemoteDeviceIcon(props: MessageIconProps) {
  return <DeviceMobileIcon {...props} weight="regular" aria-hidden="true" focusable="false" />;
}

export function MessageThumbIcon({ direction, selected, ...props }: MessageIconProps & { direction: 'up' | 'down'; selected?: boolean }) {
  const Icon = direction === 'up' ? ThumbsUpIcon : ThumbsDownIcon;
  return <Icon {...props} weight={selected ? 'fill' : 'regular'} aria-hidden="true" focusable="false" />;
}

export function MessageExpandIcon({ collapsed, ...props }: MessageIconProps & { collapsed?: boolean }) {
  const Icon = collapsed ? ArrowsInSimpleIcon : ArrowsOutSimpleIcon;
  return <Icon {...props} weight="regular" aria-hidden="true" focusable="false" />;
}
