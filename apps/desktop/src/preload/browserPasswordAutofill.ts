import { contextBridge, ipcRenderer, webFrame } from 'electron';
import globalSource from '../../assets/keepassxc-browser/common/global.js.txt?raw';
import sitesSource from '../../assets/keepassxc-browser/common/sites.js.txt?raw';
import uiSource from '../../assets/keepassxc-browser/content/ui.js.txt?raw';
import bannerSource from '../../assets/keepassxc-browser/content/banner.js.txt?raw';
import autocompleteSource from '../../assets/keepassxc-browser/content/autocomplete.js.txt?raw';
import credentialAutocompleteSource from '../../assets/keepassxc-browser/content/credential-autocomplete.js.txt?raw';
import customFieldsSource from '../../assets/keepassxc-browser/content/custom-fields-banner.js.txt?raw';
import fieldsSource from '../../assets/keepassxc-browser/content/fields.js.txt?raw';
import fillSource from '../../assets/keepassxc-browser/content/fill.js.txt?raw';
import formSource from '../../assets/keepassxc-browser/content/form.js.txt?raw';
import iconSource from '../../assets/keepassxc-browser/content/icon.js.txt?raw';
import iconHandlerSource from '../../assets/keepassxc-browser/content/icon-handler.js.txt?raw';
import contentSource from '../../assets/keepassxc-browser/content/keepassxc-browser.js.txt?raw';
import observerSource from '../../assets/keepassxc-browser/content/observer-helper.js.txt?raw';
import generatorSource from '../../assets/keepassxc-browser/content/pwgen.js.txt?raw';
import totpAutocompleteSource from '../../assets/keepassxc-browser/content/totp-autocomplete.js.txt?raw';
import totpFieldSource from '../../assets/keepassxc-browser/content/totp-field.js.txt?raw';
import usernameFieldSource from '../../assets/keepassxc-browser/content/username-field.js.txt?raw';
import defaultsSource from '../../assets/keepassxc-browser/background/page.js.txt?raw';
import englishSource from '../../assets/keepassxc-browser/_locales/en/messages.json.txt?raw';
import chineseSource from '../../assets/keepassxc-browser/_locales/zh_CN/messages.json.txt?raw';
import type { BrowserPasswordAnchor, BrowserPasswordFrameRequest, BrowserPasswordSelection } from './browserPasswordFrame.js';

/** 与网页及普通页面 preload 分开的内容脚本世界，网页不能调用凭据接口。 */
const autofillWorld = 1001;
/** 固定上游的自动启动块由宿主管理，识别、监听及填充函数保持原样。 */
const upstreamAutoStart = `if (document.readyState === 'complete' || (document.readyState !== 'loading' && !document.documentElement.doScroll)) {
    initContentScript();
} else {
    document.addEventListener('DOMContentLoaded', initContentScript);
}`;

/** 宿主身份只包含当前文档及语言，不含账号或密码。 */
interface AutofillContext {
  origin: string;
  language: 'zh-CN' | 'en-US';
  tabId: number;
  /** 同源 iframe 重新导航后也需要重新确认文档身份。 */
  documentId: string;
}

/** 拼接原始内容脚本，仅替换扩展通信和启动方式，不重写 DOM 算法。 */
function autofillScript(context: AutofillContext): string {
  /** Windows 检出可能使用 CRLF，只规范启动钩子的行结束符。 */
  const mainContentSource = contentSource.replace(/\r\n/gu, '\n');
  const defaultsEnd = defaultsSource.indexOf('const AUTO_SUBMIT_TIMEOUT');
  if (defaultsEnd < 0 || mainContentSource.split(upstreamAutoStart).length !== 2) throw new Error('固定的自动填充源码与宿主启动约定不一致。');
  const messages = JSON.parse(context.language === 'zh-CN' ? chineseSource : englishSource) as unknown;
  /** 设置及短期页面状态替代扩展后台，凭据读取仍由 Main 校验真实文档。 */
  const transport = `
    const astraHost = globalThis.astraPasswordHost;
    const astraContext = ${JSON.stringify(context)};
    const astraMessages = ${JSON.stringify(messages)};
    const astraPage = { loginId: null, manualFill: 0, passwordFilled: false };
    const astraListeners = new Set();
    const browser = {
      runtime: {
        getURL: (path = '') => 'data:application/octet-stream,' + encodeURIComponent(path),
        onMessage: {
          addListener: (listener) => astraListeners.add(listener),
          removeListener: (listener) => astraListeners.delete(listener),
          hasListener: (listener) => astraListeners.has(listener)
        },
        sendMessage: async ({ action, args }) => {
          switch (action) {
            case 'load_settings': return { ...defaultSettings,
              autoRetrieveCredentials: false, autoCompleteUsernames: false, autoFillSingleEntry: false, autoFillRelevantCredential: false,
              autoSubmit: false, debugLogging: false, showLoginFormIcon: false, showOTPIcon: false,
              showLoginNotifications: false, showNotifications: false, usePasswordGeneratorIcons: false,
              sitePreferences: [], 'defined-custom-fields': {}
            };
            case 'get_status': case 'reconnect': return { keePassXCAvailable: true, databaseClosed: false };
            case 'is_connected': return true;
            case 'is_firefox': return false;
            case 'is_iframe_allowed': return self.origin === astraContext.origin;
            case 'retrieve_credentials': return [];
            case 'page_get_login_id': return astraPage.loginId;
            case 'page_set_login_id': astraPage.loginId = args; return true;
            case 'page_get_manual_fill': return astraPage.manualFill;
            case 'page_set_manual_fill': astraPage.manualFill = args; return true;
            case 'password_get_filled': return astraPage.passwordFilled;
            case 'password_set_filled': astraPage.passwordFilled = Boolean(args); return true;
            case 'page_get_submitted': return { submitted: false };
            case 'page_get_redirect_count': return 0;
            case 'get_connected_database': return { identifier: 'astra-local' };
            case 'banner_get_position': return 0;
            case 'page_get_autosubmit_performed': return false;
            default: return false;
          }
        }
      },
      dom: { openOrClosedShadowRoot: (element) => element.shadowRoot },
      tabs: { query: async () => [{ id: astraContext.tabId, active: true, url: location.href }] },
      notifications: { create: async () => '' },
      i18n: { getMessage: (key, substitutions = []) => {
        const entry = astraMessages[key];
        if (!entry) return key;
        const values = Array.isArray(substitutions) ? substitutions : [substitutions];
        return entry.message.replace(/\\$([A-Za-z_][A-Za-z_0-9]*|[0-9]+)\\$/g, (match, name) => entry.placeholders?.[name.toLowerCase()]?.content ?? match)
          .replace(/\\$([0-9]+)/g, (match, index) => String(values[Number(index) - 1] ?? ''));
      } }
    };
  `;
  /** 顺序与固定发布版 manifest 一致；扩展 polyfill 由上面的宿主 API 替代。 */
  const source = [
    globalSource,
    sitesSource,
    uiSource,
    bannerSource,
    autocompleteSource,
    credentialAutocompleteSource,
    customFieldsSource,
    fieldsSource,
    fillSource,
    formSource,
    iconSource,
    iconHandlerSource,
    mainContentSource.replace(upstreamAutoStart, ''),
    observerSource,
    generatorSource,
    totpAutocompleteSource,
    totpFieldSource,
    usernameFieldSource,
    defaultsSource.slice(0, defaultsEnd),
  ].join('\n');
  /** Astra 候选弹层复用上游的字段识别与填充。 */
  const entry = `
    let astraInitializing = null;
    let astraMenuInput = null;
    // 记录弹层所描述的输入框，表单被替换时要求重新选择。
    let astraProbedFields = null;
    let astraFilling = false;
    const astraReady = async () => {
      if (!['text/html', 'application/xhtml+xml'].includes(document.contentType)) return false;
      if (kpxc.observer) return true;
      if (!astraInitializing) astraInitializing = initContentScript().finally(() => { astraInitializing = null; });
      await astraInitializing;
      return Boolean(kpxc.observer);
    };
    // 焦点可位于开放的 Shadow DOM 中。
    const astraActiveInput = () => {
      let active = document.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      return active;
    };
    // 通过上游识别结果把菜单绑定到触发它的登录框。
    const astraCombination = (input) => input && kpxc.combinations.find((item) => item.username === input || item.password === input);
    // 点击登录框与工具栏入口沿用相同的表单选择规则。
    const astraTarget = () => astraMenuInput ? astraCombination(astraMenuInput) : astraCombination(astraActiveInput()) ?? kpxcFields.getCombinationFromAllInputs();
    globalThis.astraAutofill = {
      probe: async (origin) => {
        if (origin !== self.origin || origin !== astraContext.origin || !await astraReady()) return null;
        await kpxc.initCredentialFields();
        const combination = astraTarget();
        if (!combination) return null;
        const username = Boolean(combination.username && combination.username !== combination.password);
        const password = Boolean(combination.password);
        if (!username && !password) return null;
        astraProbedFields = { username: combination.username, password: combination.password };
        // 先裁掉当前 frame 视口之外的部分，宿主再逐层换算。
        const active = astraMenuInput ?? astraActiveInput();
        const input = astraCombination(active) === combination ? active : combination.password ?? combination.username;
        const rect = input.getBoundingClientRect();
        const x = Math.max(0, rect.left);
        const y = Math.max(0, rect.top);
        const width = Math.min(innerWidth, rect.right) - x;
        const height = Math.min(innerHeight, rect.bottom) - y;
        const anchor = width > 0 && height > 0 ? { x, y, width, height } : undefined;
        return { documentId: astraContext.documentId, username, password, anchor };
      },
      fill: async (origin, documentId) => {
        if (origin !== self.origin || origin !== astraContext.origin || documentId !== astraContext.documentId) return 'page_changed';
        if (!await astraReady()) return 'unavailable';
        astraFilling = true;
        try {
          // 弹层接管焦点后继续使用原先探测的字段。
          const fields = astraProbedFields;
          astraProbedFields = null;
          await kpxc.initCredentialFields();
          const combination = fields && kpxc.combinations.find((item) => item.username === fields.username && item.password === fields.password);
          if (!combination || [fields.username, fields.password].some((input) => input && !input.isConnected)) return 'page_changed';
          const selection = astraHost.takeSelection();
          if (!selection) return 'unavailable';
          const { id, username, password } = selection;
          kpxc.credentials = [{ uuid: id, login: username, password, skipAutoSubmit: 'true' }];
          await sendMessage('page_set_login_id', id);
          await kpxcFill.fillInCredentials(combination, username, id);
          const filled = combination.password ? combination.password.value === password : combination.username?.value === username;
          return filled ? 'filled' : 'no_login_form';
        } finally {
          kpxc.credentials = [];
          astraFilling = false;
        }
      }
    };
    // 点击已聚焦的输入框也能再次打开候选菜单。
    const astraSuggest = async (event) => {
      const input = event.composedPath()[0];
      if (!event.isTrusted || !navigator.userActivation.isActive || astraMenuInput || astraFilling || !input?.matches?.('input')) return;
      astraMenuInput = input;
      try {
        if (!await astraReady()) return;
        await kpxc.initCredentialFields();
        if (input !== astraActiveInput() || !astraCombination(input)) return;
        await astraHost.showPasswords();
      } catch { console.warn('Astra saved-password suggestions are unavailable.'); }
      finally { astraMenuInput = null; }
    };
    document.addEventListener('focusin', astraSuggest, true);
    document.addEventListener('click', astraSuggest, true);
    return true;
  `;
  return `(async () => { 'use strict';\n${transport}\n${source}\n${entry}\n})()`;
}

/** 根据浏览器子 frame 顺序找到实际嵌入元素，并把登录框换算到本层视口。 */
function projectPasswordAnchor({ childIndex, childCount, anchor }: Extract<BrowserPasswordFrameRequest, { action: 'anchor' }>): BrowserPasswordAnchor | undefined {
  if (window.length !== childCount) return undefined;
  const child = window.frames[childIndex];
  if (!child) return undefined;
  /** 焦点路径可以找到开放 Shadow DOM 中的嵌入元素。 */
  let focused = document.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  const owner =
    (focused instanceof HTMLIFrameElement || focused instanceof HTMLFrameElement) && focused.contentWindow === child
      ? focused
      : Array.from(document.querySelectorAll<HTMLIFrameElement | HTMLFrameElement>('iframe, frame')).find((element) => element.contentWindow === child);
  if (!owner || !owner.offsetWidth || !owner.offsetHeight) return undefined;

  /** 子文档原点在嵌入元素的内容盒中，边框、内边距和缩放属于父文档。 */
  const rect = owner.getBoundingClientRect();
  const style = getComputedStyle(owner);
  if (style.visibility !== 'visible') return undefined;
  /** ponytail: 按轴对齐的矩形换算，旋转或倾斜的嵌入元素需要内容四边形投影。 */
  const scaleX = rect.width / owner.offsetWidth;
  const scaleY = rect.height / owner.offsetHeight;
  const left = rect.left + (owner.clientLeft + Number.parseFloat(style.paddingLeft) + anchor.x) * scaleX;
  const top = rect.top + (owner.clientTop + Number.parseFloat(style.paddingTop) + anchor.y) * scaleY;
  const x = Math.max(0, left);
  const y = Math.max(0, top);
  const width = Math.min(innerWidth, rect.right, left + anchor.width * scaleX) - x;
  const height = Math.min(innerHeight, rect.bottom, top + anchor.height * scaleY) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** 在专属隔离世界启动完整上游脚本，普通网页拿不到 IPC 或凭据对象。 */
export function installBrowserPasswordAutofill(showPasswords: (documentId: string) => Promise<unknown>): void {
  /** 父 frame 可能没有凭据运行环境，几何查询仍可在其 preload 中处理。 */
  let handleCredentials: ((request: Exclude<BrowserPasswordFrameRequest, { action: 'anchor' }>) => Promise<unknown>) | undefined;
  ipcRenderer.on('astra:browser-page:password-frame', async ({ ports: [reply] }, request: BrowserPasswordFrameRequest) => {
    if (!reply) return;
    try {
      const result = request.action === 'anchor' ? projectPasswordAnchor(request) : await (handleCredentials?.(request) ?? 'unavailable');
      reply.postMessage(result);
    } catch {
      reply.postMessage('unavailable');
    }
  });
  if (!['https:', 'http:'].includes(location.protocol) || self.origin !== location.origin) return;
  /** 等待正文创建，保持上游 document_idle 的启动时机。 */
  const start = async (): Promise<void> => {
    const frame = (await ipcRenderer.invoke('astra:browser-page:autofill-runtime')) as Omit<AutofillContext, 'documentId'> | null;
    if (!frame || frame.origin !== self.origin) return;
    /** 此标识随文档销毁，不依赖 URL 是否变化。 */
    const context: AutofillContext = { ...frame, documentId: crypto.getRandomValues(new Uint32Array(4)).join('-') };
    /** 填充期间仅向专属隔离世界交接一次，密码不插入脚本文本。 */
    let selection: BrowserPasswordSelection | undefined;
    webFrame.setIsolatedWorldInfo(autofillWorld, { securityOrigin: context.origin, csp: "default-src 'none'; script-src 'unsafe-eval'; style-src 'unsafe-inline' data:; img-src data:" });
    contextBridge.exposeInIsolatedWorld(autofillWorld, 'astraPasswordHost', {
      takeSelection: () => {
        const value = selection;
        selection = undefined;
        return value;
      },
      showPasswords: () => showPasswords(context.documentId),
    });
    await webFrame.executeJavaScriptInIsolatedWorld(autofillWorld, [{ code: autofillScript(context) }]);
    handleCredentials = async (request) => {
      if (request.origin !== self.origin || (request.action === 'fill' && request.documentId !== context.documentId)) return 'page_changed';
      const origin = JSON.stringify(request.origin);
      const code = request.action === 'probe' ? `globalThis.astraAutofill.probe(${origin})` : `globalThis.astraAutofill.fill(${origin},${JSON.stringify(context.documentId)})`;
      try {
        if (request.action === 'fill') selection = request.selection;
        return await webFrame.executeJavaScriptInIsolatedWorld(autofillWorld, [{ code }], request.action === 'fill');
      } finally {
        if (request.action === 'fill') selection = undefined;
      }
    };
  };
  /** 初始化诊断不包含源码、凭据或库内容；显式填充入口会报告实际不可用。 */
  const initialize = (): void => {
    void start().catch(() => console.warn('Astra password autofill initialization failed.'));
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
  else initialize();
}
