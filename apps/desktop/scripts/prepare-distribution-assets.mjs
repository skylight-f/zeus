import { assertDistributionVersions } from '../../../scripts/desktop-distribution.mjs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

assertDistributionVersions();

const desktopRoot = resolve(import.meta.dirname, '..');
const workspaceRoot = resolve(desktopRoot, '../..');

// 沿用桌面资源目录作为唯一图标源；运行时、扩展与安装器读取同一份构建产物。
const source = resolve(desktopRoot, 'assets');
const target = resolve(desktopRoot, 'dist/branding');
await mkdir(target, { recursive: true });
for (const name of ['icon.png', 'icon.icns', 'icon-dev.png', 'trayTemplate.png', 'trayTemplate@2x.png', 'startup-mark.png']) {
  await copyFile(resolve(source, name), resolve(target, name));
}

/** 从已安装依赖读取真实版本，避免关于窗口的版本号与 lockfile 漂移。 */
async function installedPackageVersion(directory, packageName) {
  let current = directory;
  for (;;) {
    const manifestPath = resolve(current, 'node_modules', ...packageName.split('/'), 'package.json');
    try {
      return JSON.parse(await readFile(manifestPath, 'utf8')).version;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
    const parent = resolve(current, '..');
    if (parent === current) throw new Error(`无法解析已安装依赖版本：${packageName}`);
    current = parent;
  }
}

const techStackGroups = {
  core: [
    ['React', 'apps/desktop', 'react'],
    ['TypeScript', '.', 'typescript'],
    ['Vite', '.', 'vite'],
  ],
  ai: [
    ['Pi SDK', 'packages/ai-runtime', '@earendil-works/pi-coding-agent'],
    ['Copilot SDK', 'packages/ai-runtime', '@github/copilot-sdk'],
    ['LangGraph', 'packages/local-server', '@langchain/langgraph'],
    ['MCP SDK', 'packages/local-server', '@modelcontextprotocol/client'],
    ['CUA Driver', 'apps/desktop', '@trycua/cua-driver'],
    ['node-pty', 'packages/ai-runtime', 'node-pty'],
  ],
  service: [
    ['Fastify', 'packages/local-server', 'fastify'],
    ['WebSocket', 'packages/local-server', '@fastify/websocket'],
  ],
  feature: [
    ['CodeMirror', 'apps/desktop', '@codemirror/view'],
    ['xterm.js', 'apps/desktop', '@xterm/xterm'],
    ['AG Grid', 'apps/desktop', 'ag-grid-community'],
    ['React Flow', 'apps/desktop', '@xyflow/react'],
    ['Mermaid', 'apps/desktop', 'mermaid'],
    ['markstream', 'apps/desktop', 'markstream-react'],
    ['KaTeX', 'apps/desktop', 'katex'],
    ['PDF.js', 'packages/local-server', 'pdfjs-dist'],
    ['SheetJS', 'apps/desktop', 'xlsx'],
    ['Mammoth', 'packages/local-server', 'mammoth'],
    ['DOMPurify', 'packages/browser-translation', 'dompurify'],
  ],
};

const techStack = {};
for (const [groupId, entries] of Object.entries(techStackGroups)) {
  techStack[groupId] = await Promise.all(
    entries.map(async ([name, base, packageName]) => ({
      name,
      version: await installedPackageVersion(resolve(workspaceRoot, base), packageName),
    })),
  );
}
const mainOutput = resolve(desktopRoot, 'dist/main');
await mkdir(mainOutput, { recursive: true });
await writeFile(resolve(mainOutput, 'tech-stack.json'), `${JSON.stringify(techStack, null, 2)}\n`);
