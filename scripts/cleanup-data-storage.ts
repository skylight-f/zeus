import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createAstraDataLayout } from '../packages/local-server/src/astraDataLayout.js';
import { analyzeDataStorage, applyDataStorageCleanup, planDataStorageCleanup } from '../apps/desktop/src/main/dataStorageMaintenance.js';

const usage = `用法：
  pnpm exec tsx scripts/cleanup-data-storage.ts [--data-root /absolute/root] [--apply]

默认只做 --plan 预览，不修改任何文件；--apply 才会删除候选。
数据根默认是 ~/.astra；脚本不会猜测其他目录，也不处理数据库空洞
（数据库整理请在设置中登记，由下次启动执行）。
`;

const parsed = parseArgs({
  options: {
    'data-root': { type: 'string' },
    apply: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (parsed.values.help) {
  process.stdout.write(usage);
} else {
  const dataRoot = resolve(parsed.values['data-root'] ?? join(homedir(), '.astra'));
  const layout = createAstraDataLayout(dataRoot);
  const before = analyzeDataStorage(layout);
  const plan = planDataStorageCleanup(layout);
  const summary = {
    dataRoot,
    beforeBytes: before.totalBytes,
    totalFiles: before.totalFiles,
    categories: before.categories.filter((category) => category.bytes > 0).map((category) => ({ key: category.key, bytes: category.bytes, files: category.files })),
    database: before.database,
    candidates: plan.candidates.length,
    reclaimableBytes: plan.reclaimableBytes,
    kept: plan.kept,
    confirmationToken: plan.confirmationToken,
    items: plan.candidates.map((candidate) => ({ path: candidate.path, kind: candidate.kind, bytes: candidate.bytes, files: candidate.files })),
  };
  process.stdout.write(`${JSON.stringify({ status: parsed.values.apply ? 'applying' : 'preview', ...summary }, null, 2)}\n`);
  if (parsed.values.apply) {
    if (!plan.candidates.length) throw new Error('没有可清理的候选。');
    const result = await applyDataStorageCleanup(layout, plan.confirmationToken);
    const after = analyzeDataStorage(layout);
    process.stdout.write(`${JSON.stringify({ status: 'applied', result, afterBytes: after.totalBytes, afterFiles: after.totalFiles, database: after.database }, null, 2)}\n`);
  }
}
