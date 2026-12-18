import type { OpenDialogOptions } from 'electron';
import { dirname } from 'node:path';

/** Electron 43+ 对话框不再由系统记忆上次目录，本进程内按入口保留最近目录。 */
const rememberedDirectories = new Map<string, string>();

export function withRememberedDialogDirectory(kind: string, options: OpenDialogOptions): OpenDialogOptions {
  if (options.defaultPath !== undefined) return options;
  const remembered = rememberedDirectories.get(kind);
  return remembered ? { ...options, defaultPath: remembered } : options;
}

export function rememberDialogSelection(kind: string, selectedPath: string | undefined, isDirectory = false): void {
  const value = selectedPath?.trim();
  if (!value) return;
  rememberedDirectories.set(kind, isDirectory ? value : dirname(value));
}
