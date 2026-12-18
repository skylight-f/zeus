import { BrowserWindow, nativeTheme, screen } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 关于窗口使用固定尺寸，布局按居中内容和底部操作区排布。 */
const aboutWindowSize = { width: 580, height: 600 };

type AboutTechStackGroupId = 'core' | 'ai' | 'service' | 'feature';

export interface AboutTechStackItem {
  name: string;
  version: string;
}

export interface AboutTechStackSection {
  id: AboutTechStackGroupId;
  items: AboutTechStackItem[];
}

const aboutTechStackGroupIds: AboutTechStackGroupId[] = ['core', 'ai', 'service', 'feature'];

const aboutTechStackGroupLabels: Record<AboutTechStackGroupId, { zh: string; en: string }> = {
  core: { zh: '基础架构', en: 'Foundation' },
  ai: { zh: 'AI 与执行', en: 'AI Runtime' },
  service: { zh: '服务存储', en: 'Services' },
  feature: { zh: '功能组件', en: 'Components' },
};

/** 读取构建时生成的依赖版本，并补充主进程可确认的运行时版本。 */
export function resolveAboutTechStack(root: string): AboutTechStackSection[] {
  let manifest: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(root, 'dist', 'main', 'tech-stack.json'), 'utf8'));
    if (parsed && typeof parsed === 'object') manifest = parsed as Record<string, unknown>;
  } catch {
    // 构建元信息缺失时仍展示运行时版本。
  }
  const packageItems = (id: AboutTechStackGroupId): AboutTechStackItem[] => {
    const raw = manifest[id];
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const record = entry as Record<string, unknown>;
      const name = typeof record.name === 'string' ? record.name.trim() : '';
      const version = typeof record.version === 'string' ? record.version.trim() : '';
      return name && version ? [{ name, version }] : [];
    });
  };
  const runtimeItem = (name: string, version: string | undefined): AboutTechStackItem[] => {
    const normalized = version?.trim();
    return normalized ? [{ name, version: normalized }] : [];
  };
  const sections: Record<AboutTechStackGroupId, AboutTechStackItem[]> = {
    core: [...runtimeItem('Electron', process.versions.electron), ...runtimeItem('Node.js', process.versions.node), ...runtimeItem('Chromium', process.versions.chrome), ...packageItems('core')],
    ai: packageItems('ai'),
    service: [...packageItems('service'), ...runtimeItem('SQLite', process.versions.sqlite)],
    feature: packageItems('feature'),
  };
  return aboutTechStackGroupIds.flatMap((id) => (sections[id].length > 0 ? [{ id, items: sections[id] }] : []));
}

/** 同时只保留一个关于窗口，菜单再次点击时唤回已有窗口。 */
let activeAboutWindow: BrowserWindow | undefined;

export interface AboutWindowOptions {
  appName: string;
  version: string;
  language: 'zh-CN' | 'en-US';
  /** 应用图标用于原生标题栏，品牌标识用于窗口正文。 */
  iconPath: string;
  markPath: string;
  preloadPath: string;
  techStack: AboutTechStackSection[];
  parent?: BrowserWindow;
}

/** 居中显示产品关于窗口；重复打开只聚焦已有实例。 */
export function showAboutWindow(options: AboutWindowOptions): void {
  const existing = activeAboutWindow;
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return;
  }
  const html = aboutWindowHtml({
    appName: options.appName,
    version: options.version,
    language: options.language,
    mark: readMarkDataUrl(options.markPath),
    techStack: options.techStack,
  });
  const bounds = resolveAboutWindowBounds(options.parent);
  const window = new BrowserWindow({
    ...bounds,
    title: options.language === 'en-US' ? `About ${options.appName}` : `关于 ${options.appName}`,
    icon: options.iconPath,
    show: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    skipTaskbar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#181818' : '#ffffff',
    ...(options.parent && !options.parent.isDestroyed() ? { parent: options.parent, modal: false } : {}),
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: false,
    },
  });
  activeAboutWindow = window;
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.ipc.on('astra:about:close', (event) => {
    if (event.senderFrame !== window.webContents.mainFrame || window.isDestroyed()) return;
    window.close();
  });
  window.once('closed', () => {
    if (activeAboutWindow === window) activeAboutWindow = undefined;
  });
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).then(
    () => {
      if (window.isDestroyed()) return;
      window.show();
      window.focus();
    },
    (error: unknown) => {
      console.error('Astra 关于窗口加载失败。', error);
      if (!window.isDestroyed()) window.destroy();
    },
  );
}

/** 优先覆盖在打开菜单的父窗口上，并限制在当前屏幕工作区内。 */
function resolveAboutWindowBounds(parent: BrowserWindow | undefined): { x: number; y: number; width: number; height: number } {
  const anchor = parent && !parent.isDestroyed() && parent.isVisible() ? parent.getBounds() : undefined;
  const workArea = anchor ? screen.getDisplayMatching(anchor).workArea : screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = Math.min(aboutWindowSize.width, workArea.width);
  const height = Math.min(aboutWindowSize.height, workArea.height);
  const centerX = anchor ? anchor.x + anchor.width / 2 : workArea.x + workArea.width / 2;
  const centerY = anchor ? anchor.y + anchor.height / 2 : workArea.y + workArea.height / 2;
  const x = Math.max(workArea.x, Math.min(Math.round(centerX - width / 2), workArea.x + workArea.width - width));
  const y = Math.max(workArea.y, Math.min(Math.round(centerY - height / 2), workArea.y + workArea.height - height));
  return { x, y, width, height };
}

/** 品牌标识体积较小，直接内嵌为 data URL，避免本地文档引用任意文件。 */
function readMarkDataUrl(markPath: string): string {
  try {
    return `data:image/png;base64,${readFileSync(markPath).toString('base64')}`;
  } catch {
    return '';
  }
}

const aboutWindowCredits = ['聚智能，成所想。', 'Many minds. One purpose.'];

/** 本地文档只渲染应用元信息，不加载网络资源、脚本库或宿主能力。 */
function aboutWindowHtml(input: { appName: string; version: string; language: 'zh-CN' | 'en-US'; mark: string; techStack: AboutTechStackSection[] }): string {
  const zh = input.language !== 'en-US';
  const data = JSON.stringify({
    title: zh ? `关于 ${input.appName}` : `About ${input.appName}`,
    appName: input.appName,
    version: zh ? `版本 ${input.version}` : `Version ${input.version}`,
    credits: aboutWindowCredits,
    techStack: input.techStack.map((section) => ({
      label: zh ? aboutTechStackGroupLabels[section.id].zh : aboutTechStackGroupLabels[section.id].en,
      items: section.items,
    })),
    close: zh ? '确定' : 'OK',
    mark: input.mark,
  }).replaceAll('<', '\\u003c');
  const language = zh ? 'zh-CN' : 'en-US';
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Astra</title>
<style>
  :root {
    color-scheme: light dark;
    --about-bg: #ffffff;
    --about-footer-bg: #f7f7f8;
    --about-border: #e5e5e5;
    --about-text: #141414;
    --about-muted: #555555;
    --about-subtle: #666666;
    --about-button-bg: #ffffff;
    --about-button-border: #c8c8c8;
    --about-button-hover: #f2f2f2;
    --about-button-active: #e8e8e8;
    --about-focus: #2563eb;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --about-bg: #181818;
      --about-footer-bg: #202020;
      --about-border: #303030;
      --about-text: #ebebeb;
      --about-muted: #b3b3b3;
      --about-subtle: #9e9e9e;
      --about-button-bg: #242424;
      --about-button-border: #4a4a4a;
      --about-button-hover: #303030;
      --about-button-active: #383838;
      --about-focus: #60a5fa;
    }
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: var(--about-bg); }
  body {
    color: var(--about-text);
    font: 13px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', system-ui, sans-serif;
    text-rendering: optimizeLegibility;
  }
  .about { display: flex; flex-direction: column; min-height: 100vh; }
  .about-content {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 24px 32px 20px;
    text-align: center;
  }
  .about-mark {
    display: block;
    width: 96px;
    height: 96px;
    margin-bottom: 14px;
    object-fit: contain;
    user-select: none;
    -webkit-user-drag: none;
  }
  .about-mark[hidden] { display: none; }
  h1 {
    margin: 0;
    color: var(--about-text);
    font-size: 22px;
    font-weight: 650;
    line-height: 1.3;
    letter-spacing: -0.01em;
  }
  .about-version {
    margin: 6px 0 0;
    color: var(--about-muted);
    font-size: 13px;
    line-height: 1.5;
  }
  .about-credits {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-top: 22px;
    color: var(--about-muted);
    font-size: 13px;
    line-height: 1.55;
  }
  .about-credits p { margin: 0; }
  .about-credits p:last-child { color: var(--about-subtle); font-size: 12.5px; }
  .about-stack {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
    margin: 18px 0 0;
    padding-top: 14px;
    border-top: 1px solid var(--about-border);
    color: var(--about-subtle);
    font-size: 12px;
    line-height: 1.5;
    text-align: left;
    font-variant-numeric: tabular-nums;
  }
  .about-stack:empty { display: none; }
  .about-stack-section {
    display: flex;
    align-items: baseline;
    gap: 12px;
  }
  .about-stack-heading {
    flex: 0 0 68px;
    color: var(--about-muted);
    font-weight: 600;
  }
  .about-stack-items {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    min-width: 0;
    gap: 2px 0;
  }
  .about-stack-item { white-space: nowrap; }
  .about-stack-item + .about-stack-item::before {
    content: '·';
    margin: 0 7px;
    opacity: 0.65;
  }
  .about-footer {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    min-height: 64px;
    padding: 14px 20px;
    border-top: 1px solid var(--about-border);
    background: var(--about-footer-bg);
  }
  button {
    min-width: 82px;
    height: 32px;
    padding: 0 18px;
    border: 1px solid var(--about-button-border);
    border-radius: 6px;
    background: var(--about-button-bg);
    color: var(--about-text);
    font: inherit;
    line-height: 1;
    cursor: pointer;
  }
  button:hover { background: var(--about-button-hover); }
  button:active { background: var(--about-button-active); }
  button:focus { outline: none; }
  html[data-keyboard='true'] button:focus-visible { outline: 2px solid var(--about-focus); outline-offset: 2px; }
</style>
</head>
<body>
<main class="about">
  <section class="about-content" aria-labelledby="about-name">
    <img class="about-mark" id="about-mark" alt="" draggable="false">
    <h1 id="about-name"></h1>
    <p class="about-version" id="about-version"></p>
    <div class="about-credits" id="about-credits"></div>
    <div class="about-stack" id="about-stack"></div>
  </section>
  <footer class="about-footer">
    <button id="about-close" type="button" autofocus></button>
  </footer>
</main>
<script>
  const data = ${data};
  document.title = data.title;
  const mark = document.getElementById('about-mark');
  if (data.mark) mark.src = data.mark;
  else mark.hidden = true;
  document.getElementById('about-name').textContent = data.appName;
  document.getElementById('about-version').textContent = data.version;
  const credits = document.getElementById('about-credits');
  for (const line of data.credits) {
    const paragraph = document.createElement('p');
    paragraph.textContent = line;
    credits.append(paragraph);
  }
  const stack = document.getElementById('about-stack');
  for (const section of data.techStack) {
    const row = document.createElement('div');
    row.className = 'about-stack-section';
    const heading = document.createElement('span');
    heading.className = 'about-stack-heading';
    heading.textContent = section.label;
    const items = document.createElement('span');
    items.className = 'about-stack-items';
    for (const item of section.items) {
      const entry = document.createElement('span');
      entry.className = 'about-stack-item';
      entry.textContent = item.name + ' ' + item.version;
      items.append(entry);
    }
    row.append(heading, items);
    stack.append(row);
  }
  const closeButton = document.getElementById('about-close');
  closeButton.textContent = data.close;
  closeButton.addEventListener('click', () => {
    if (window.astraAbout) window.astraAbout.close();
    else window.close();
  });
  document.addEventListener(
    'keydown',
    () => {
      document.documentElement.dataset.keyboard = 'true';
    },
    { capture: true, once: true },
  );
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      closeButton.click();
    }
  });
</script>
</body>
</html>`;
}
