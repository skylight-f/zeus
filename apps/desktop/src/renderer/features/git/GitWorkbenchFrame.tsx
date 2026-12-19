import { useLayoutEffect, useRef, useState } from 'react';
import { bindReadOnlyGit, type ReadOnlyGitClient } from './readOnlyGitBridge.js';

/** 只有显式指定本地工作台的开发服务器才提供这一资源路径。 */
const entry = (import.meta as ImportMeta & { env: { DEV: boolean } }).env.DEV ? document.head.querySelector<HTMLMetaElement>('meta[name="astra-dev-git"]')?.content : undefined;
export const developmentGitEntry = entry && /^\/__workbench\/[a-f0-9-]{36}\/index\.html$/.test(entry) ? entry : undefined;

export function GitWorkbenchFrame(props: { entry: string; client: ReadOnlyGitClient; projectId: string; language: string; appearance: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const zh = props.language === 'zh-CN';
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    let expired = false;
    const timer = window.setTimeout(() => {
      expired = true;
      release?.();
      setFailed(true);
    }, 10000);
    let release: (() => void) | undefined;
    function connect() {
      if (expired || !element?.contentWindow) return;
      // 后续导航一律撤销端口，不向新页面转移当前项目授权。
      if (release) {
        release();
        setFailed(true);
        return;
      }
      const nonce = crypto.randomUUID();
      const channel = new MessageChannel();
      release = bindReadOnlyGit(channel.port1, props.client, props.projectId, nonce, () => window.clearTimeout(timer));
      const dark = props.appearance === 'dark' || (props.appearance === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
      element.contentWindow.postMessage({ type: 'astra.git.init', version: 1, nonce, language: props.language, dark }, '*', [channel.port2]);
    }
    element.addEventListener('load', connect);
    element.src = props.entry;
    return () => {
      window.clearTimeout(timer);
      element.removeEventListener('load', connect);
      release?.();
    };
  }, [attempt, props.entry, props.client, props.projectId, props.language, props.appearance]);
  return (
    <div className="project-tool-content">
      {failed && (
        <button
          type="button"
          onClick={() => {
            setFailed(false);
            retry((n) => n + 1);
          }}
        >
          {zh ? '插件连接失败，重新加载' : 'Plugin connection failed. Reload'}
        </button>
      )}
      <iframe
        ref={frame}
        key={attempt}
        hidden={failed}
        title={props.entry.startsWith('astra-workbench:') ? 'Astra Git' : zh ? 'Astra Git 只读开发预览' : 'Astra Git read-only development preview'}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        style={{ width: '100%', border: 0 }}
      />
    </div>
  );
}
