import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

/** 仅由开发命令显式选择本地只读工作台。资源按固定名单读取，禁止将插件目录挂成静态站点。 */
export async function devGitWorkbench(directory) {
  if (!isAbsolute(directory)) throw new Error('ASTRA_DEV_GIT_PLUGIN 需要插件的绝对路径');
  const root = await realpath(directory);
  const prefix = '/__workbench/' + randomUUID() + '/';
  const files = new Map([
    ['index.html', 'text/html'],
    ['plugin.js', 'text/javascript'],
    ['plugin.css', 'text/css'],
  ]);
  async function load(name) {
    const path = join(root, name);
    if ((await realpath(path)) !== path || (await stat(path)).size > 8 * 1024 * 1024) throw new Error('工作台资源路径或大小无效');
    return readFile(path);
  }
  const manifest = JSON.parse(await load('.codex-plugin/plugin.json'));
  const workbench = manifest.workbench;
  if (manifest.name !== 'astra-git' || workbench?.apiVersion !== 1 || workbench.surface !== 'project.git' || workbench.entry !== 'dist/index.html' || JSON.stringify(workbench.capabilities) !== '["git.read"]') {
    throw new Error('开发工作台仅支持 Astra Git 只读接口 v1');
  }
  for (const name of files.keys()) await load('dist/' + name);
  return {
    name: 'astra-dev-git-workbench',
    transformIndexHtml(html) {
      return {
        html: html.replace('frame-src astra-preview:', "frame-src 'self' astra-preview:"),
        tags: [{ tag: 'meta', attrs: { name: 'astra-dev-git', content: prefix + 'index.html' }, injectTo: 'head' }],
      };
    },
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (!request.url?.startsWith(prefix)) return next();
        const name = request.url.slice(prefix.length);
        const type = files.get(name);
        if (request.method !== 'GET' || !type) {
          response.writeHead(404).end();
          return;
        }
        try {
          const bytes = await load('dist/' + name);
          response.writeHead(200, {
            'Content-Type': type + '; charset=utf-8',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': 'null',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
          });
          response.end(bytes);
        } catch {
          response.writeHead(404).end();
        }
      });
    },
  };
}
