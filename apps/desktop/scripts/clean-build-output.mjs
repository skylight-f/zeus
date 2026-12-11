#!/usr/bin/env node
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

const desktopRoot = resolve(import.meta.dirname, '..');
const development = process.argv.includes('--development');

// TypeScript 不会删除已移除源码留下的旧文件；只清理受控构建目录，避免废弃模块进入产物。
const directories = ['dist/main', 'dist/preload', 'dist/native', 'dist/branding', 'dist/chromium-ui', 'dist/chromium-ui-staging', 'dist/browseros-webui'];
if (!development) directories.push('dist/renderer');
for (const directory of directories) {
  rmSync(resolve(desktopRoot, directory), { recursive: true, force: true });
}
