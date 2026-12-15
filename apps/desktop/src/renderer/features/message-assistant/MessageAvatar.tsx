import type { CSSProperties } from 'react';

/** 按姓名哈希到一组低饱和色相，保证同一位联系人颜色稳定，且在浅色/深色主题下都柔和可读。 */
const hues = [250, 214, 188, 162, 132, 95, 62, 32, 8, 338, 305, 275];

function hueFor(name: string) {
  let hash = 0;
  for (const char of name.trim()) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hues[hash % hues.length] ?? 250;
}

export function MessageAvatar({ name, size = 'md', className }: { name: string; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  // 群名常以括号或符号开头，优先取第一个文字或数字作为头像字。
  const label = Array.from(name.trim()).find((char) => /[\p{L}\p{N}]/u.test(char)) ?? Array.from(name.trim())[0] ?? '?';
  return (
    <span
      className={'ma-avatar' + (className ? ' ' + className : '')}
      data-size={size}
      style={{ '--ma-avatar-hue': hueFor(name) } as CSSProperties}
      aria-hidden="true"
    >
      {label.toLocaleUpperCase()}
    </span>
  );
}
