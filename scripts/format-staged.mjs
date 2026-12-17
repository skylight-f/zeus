#!/usr/bin/env node
/* global process, console */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import prettier from 'prettier';

const formatExtensions = new Set(['.ts', '.tsx', '.cts', '.cjs', '.mjs', '.js', '.json', '.yml', '.yaml']);
const ignorePath = '.prettierignore';

function runGit(args, options = {}) {
  return execFileSync('git', args, { encoding: 'utf8', ...options });
}

function stagedFiles() {
  const output = runGit(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']);
  return output.split('\0').filter(Boolean);
}

async function main() {
  const candidates = stagedFiles().filter((file) => {
    const extension = file.slice(file.lastIndexOf('.'));
    return formatExtensions.has(extension) && existsSync(resolve(file));
  });
  const changed = [];

  for (const file of candidates) {
    const info = await prettier.getFileInfo(file, { ignorePath });
    if (info.ignored || !info.inferredParser) continue;

    const source = readFileSync(file, 'utf8');
    const config = await prettier.resolveConfig(file);
    const formatted = await prettier.format(source, { ...config, filepath: file });
    if (formatted !== source) {
      writeFileSync(file, formatted);
      changed.push(file);
    }
  }

  if (changed.length === 0) return;

  runGit(['add', '--', ...changed]);
  console.log(`Prettier 已自动格式化 ${changed.length} 个暂存文件：${changed.join(', ')}`);
}

main().catch((error) => {
  console.error('Prettier 提交前自动格式化失败：', error);
  process.exit(1);
});
