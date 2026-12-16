import { Button as TlButton, type ButtonProps as TlButtonProps } from '@skylight-f/tl-design';
import { forwardRef } from 'react';

/** Git 工具栏统一使用 tl-design 的紧凑按钮；data-variant 用于退出 Astra 自有按钮的旧 CSS 规则。 */
export const GitTlButton = forwardRef<HTMLButtonElement | HTMLAnchorElement, Omit<TlButtonProps, 'variant' | 'htmlType' | 'color'>>(function GitTlButton({ type = 'text', ...props }, ref) {
  return <TlButton {...props} ref={ref} type={type} size="small" data-variant="text" />;
});
