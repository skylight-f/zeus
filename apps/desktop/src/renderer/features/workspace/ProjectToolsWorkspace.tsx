import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { isMacOSPlatform } from '../../platform.js';
import { ArrowsInSimpleIcon } from '@phosphor-icons/react/dist/csr/ArrowsInSimple';
import { ArrowsOutSimpleIcon } from '@phosphor-icons/react/dist/csr/ArrowsOutSimple';
import { MinusIcon } from '@phosphor-icons/react/dist/csr/Minus';
import type { ProjectRecord } from '../../apiClient.js';
import type { ProjectGitWorkbenchProps } from '../../git/ProjectGitWorkbench.js';
import type { GitBranchComparisonEditor, GitSourceEditorTarget } from '../../git/gitWorkbenchTypes.js';
import type { ProjectGitWorkbenchSnapshot } from '../git/gitContracts.js';
import { PaneSeparator } from '../../ui/PaneSeparator.js';
import { useOfficialWorkbench } from '../git/officialWorkbench.js';
import { GitWorkbenchFrame, developmentGitEntry } from '../git/GitWorkbenchFrame.js';
import { observeProjectGitStatus } from '../git/observeProjectGitStatus.js';
import { ProjectToolContext } from './projectToolContext.js';
import './projectToolsWorkspace.css';
import { Button } from '../../ui/Button.js';

/** 项目 Git 保留唯一工作台实例，源码目录选择独立使用现有 worktree。 */
const ProjectGitWorkbench = lazy(() => import('../../git/ProjectGitWorkbench.js').then((module) => ({ default: module.ProjectGitWorkbench })));

/** 工具和底层页面共用当前项目身份，不保存任务工作区的替代身份。 */
interface ProjectToolsWorkspaceProps {
  /** 原会话、任务或全局页面保持挂载。 */
  children: ReactNode;
  /** 页面导航仍滚动主内容，不滚动项目工具。 */
  mainRef: RefObject<HTMLElement | null>;
  /** 当前选中的真实项目；临时会话不提供项目工具。 */
  project?: ProjectRecord;
  /** Git 底栏覆盖当前页面，源码和命令保留原展示方式。 */
  open: boolean;
  /** 源码可见时按需读取项目状态。 */
  sourceVisible: boolean;
  /** 全文搜索与源码共用项目状态，不依赖工具面板。 */
  fileSearchOpen: boolean;
  /** Git 能力复用现有项目工作台接口。 */
  gitClient?: ProjectGitWorkbenchProps['client'];
  /** 控件文案跟随应用语言。 */
  language: 'zh-CN' | 'en-US';
  /** Git 内的 tl-design 控件沿用应用外观。 */
  appearance: 'system' | 'light' | 'dark';
  /** 源码文件状态继续读取同一 Git 快照。 */
  onSnapshot(snapshot: ProjectGitWorkbenchSnapshot | null): void;
  /** 分支操作需要显示 Git 时只打开底栏。 */
  onOpenGit(): void;
  /** Compare 打开编辑器标签，原 Git 实例提供标签内容。 */
  comparisonEditors: readonly GitBranchComparisonEditor[];
  onOpenGitEditor(target: GitSourceEditorTarget): void;
  /** 终端与 Git 共用底部覆盖区域，避免原生网页遮挡面板。 */
  terminalOpen: boolean;
  /** 项目终端通过门户挂载到页面覆盖层。 */
  terminalHostRef(host: HTMLDivElement | null): void;
  /** 会话内容主动打开时收起底部工具。 */
  onRevealSessionContext(): void;
  /** 收起不改变底层路由、项目或后台任务。 */
  onClose(): void;
}

/** 源码编辑器与普通 Git 底栏上下分区，会话等页面继续使用覆盖层。 */
export function ProjectToolsWorkspace(props: ProjectToolsWorkspaceProps) {
  /** 底部覆盖层以当前工作区为定位和调高边界。 */
  const layoutRef = useRef<HTMLDivElement>(null);
  /** 切换工具后把键盘焦点放到新的可见面板。 */
  const panelRef = useRef<HTMLElement>(null);
  /** 关闭后回到本次工具的入口，避免焦点留在隐藏区域。 */
  const returnFocusRef = useRef<HTMLElement | null>(null);
  /** 在关闭后的布局阶段恢复焦点，避免依赖后台窗口的动画帧。 */
  const closingToolRef = useRef(false);
  /** 默认全屏展开；展开只改变覆盖高度，不重建工作台。 */
  const [expanded, setExpanded] = useState(true);
  const [previewProject, setPreviewProject] = useState<string>();
  const installed = useOfficialWorkbench();
  const [visited, setVisited] = useState<string>();
  const entry = installed.entry ?? (previewProject && previewProject === props.project?.id ? developmentGitEntry : undefined);
  const preview = Boolean(entry && props.gitClient && props.project);
  useEffect(() => {
    setPreviewProject(undefined);
  }, [props.project?.id]);
  /** 每次从入口重新打开 Git 时回到默认的展开状态。 */
  const wasOpenRef = useRef(false);
  /** 没有项目时工具状态不能占用页面空间。 */
  const open = Boolean(props.project && props.open);
  const instance = entry && props.project ? entry + ':' + props.project.id : undefined;
  useEffect(() => {
    if (open || !instance) setVisited(instance);
  }, [instance, open]);
  /** 全屏只改变显示，不卸载会话控制器或编辑器。 */
  const fullWidth = open && expanded;
  /** 中英文名称用于标题及焦点提示。 */
  const zh = props.language === 'zh-CN';
  /** 会话文件或浏览器主动打开时收起项目工具，原工具内容保留。 */
  const context = useMemo(() => ({ open: open || props.terminalOpen, revealSessionContext: props.onRevealSessionContext }), [open, props.terminalOpen, props.onRevealSessionContext]);
  useLayoutEffect(() => {
    if (!open) {
      if (!closingToolRef.current) return;
      /** 原入口仍可见时优先恢复，否则定位刚关闭工具的图标。 */
      const target = returnFocusRef.current;
      if (target?.isConnected && target.getClientRects().length && !target.closest('[inert], [hidden]')) target.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>('[data-project-tool="git"]')?.focus({ preventScroll: true });
      closingToolRef.current = false;
      return;
    }
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // 项目工具接管焦点后，原生关闭网页快捷键不再指向被覆盖的会话网页。
    window.astra?.notifySessionContextActivity?.({ active: false, kind: 'none' });
    panelRef.current?.focus({ preventScroll: true });
  }, [open]);
  useLayoutEffect(() => {
    if (fullWidth && layoutRef.current?.querySelector('.project-main-content')?.contains(document.activeElement)) panelRef.current?.focus({ preventScroll: true });
  }, [fullWidth]);
  useLayoutEffect(() => {
    if (open && !wasOpenRef.current) setExpanded(true);
    wasOpenRef.current = open;
  }, [open]);
  /** 明确关闭时恢复入口焦点；会话内容主动接管时由会话恢复自身焦点。 */
  function closePanel(): void {
    closingToolRef.current = true;
    props.onClose();
  }
  return (
    <ProjectToolContext.Provider value={context}>
      <div
        ref={layoutRef}
        className="project-tools-layout"
        data-tool-open={open}
        data-tool-full-width={fullWidth}
        data-tool-covered={open || props.terminalOpen}
        data-source-git-docked={(props.sourceVisible && open && !fullWidth) || undefined}
      >
        <section ref={props.mainRef} className="project-main-content">
          {props.children}
        </section>
        <aside
          id="project-tool-panel"
          ref={panelRef}
          className="project-tools-panel"
          data-astra-primitive="overlay"
          role="region"
          aria-label={`${props.project?.name ?? ''} · Git`}
          hidden={!open}
          inert={!open}
          tabIndex={-1}
          onKeyDown={(event) => {
            if (!event.currentTarget.contains(event.target as Node) || event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')) return;
            event.preventDefault();
            event.stopPropagation();
            closePanel();
          }}
        >
          {open && !fullWidth ? <PaneSeparator name="project-git-height" axis="y" target=".project-tools-layout" label={zh ? '调整 Git 高度' : 'Resize Git height'} initial={55} min={20} max={props.sourceVisible ? 75 : 95} reverse /> : null}
          <header className="project-tools-header">
            <strong>
              {props.project?.name} · {installed.entry && preview ? 'Astra Git' : 'Git'}
            </strong>
            {!installed.entry && developmentGitEntry && props.gitClient ? (
              <Button unstyled type="button" style={{ flexBasis: 'auto' }} aria-pressed={preview} onClick={() => setPreviewProject(preview ? undefined : props.project?.id)}>
                {preview ? (zh ? '返回内置工作台' : 'Back to built-in workspace') : zh ? '只读插件预览（开发）' : 'Read-only plugin preview (dev)'}
              </Button>
            ) : null}
            <Button
              unstyled
              type="button"
              aria-label={expanded ? (zh ? '恢复高度' : 'Restore height') : zh ? '全屏展开' : 'Expand to full height'}
              data-icon-tooltip={expanded ? (zh ? '恢复高度' : 'Restore height') : zh ? '全屏展开' : 'Expand to full height'}
              aria-pressed={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <ArrowsInSimpleIcon aria-hidden="true" /> : <ArrowsOutSimpleIcon aria-hidden="true" />}
            </Button>
            <Button unstyled type="button" aria-label={zh ? '最小化 Git' : 'Minimize Git'} data-icon-tooltip={zh ? '最小化 Git' : 'Minimize Git'} onClick={closePanel}>
              <MinusIcon aria-hidden="true" />
            </Button>
          </header>
          {(open || (installed.apiVersion === 2 && instance === visited)) && entry && props.project && props.gitClient ? (
            <GitWorkbenchFrame
              version={installed.apiVersion ?? 1}
              onMinimize={closePanel}
              entry={entry}
              key={`${entry}:${props.project.id}`}
              client={props.gitClient}
              projectId={props.project.id}
              language={props.language}
              appearance={props.appearance}
            />
          ) : null}
          {props.project ? (
            <ProjectGitPanel
              key={props.project.id}
              {...props}
              preview={preview}
              onOpenGitEditor={(target) => {
                setExpanded(false);
                props.onOpenGitEditor(target);
              }}
            />
          ) : null}
        </aside>
        <div className="project-terminal-overlay-host" ref={props.terminalHostRef} />
      </div>
    </ProjectToolContext.Provider>
  );
}

/** 每个项目只有一个 Git 实例，收起保留提交草稿和工作台位置。 */
function ProjectGitPanel(props: ProjectToolsWorkspaceProps & { preview: boolean }) {
  /** 更新请求保留到 Git 懒加载结束，切换项目时随实例清空。 */
  const [updateRequest, setUpdateRequest] = useState(0);
  useEffect(() => {
    /** 项目快捷键在编辑器和终端之前处理；已有模态窗口继续独占键盘。 */
    function onUpdateShortcut(event: KeyboardEvent): void {
      if (props.preview || !props.gitClient || event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.shiftKey) return;
      if (!(isMacOSPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) || event.key.toLowerCase() !== 't') return;
      if (document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')) return;
      event.preventDefault();
      event.stopPropagation();
      setUpdateRequest((request) => request + 1);
    }
    window.addEventListener('keydown', onUpdateShortcut, true);
    return () => window.removeEventListener('keydown', onUpdateShortcut, true);
  }, [props.gitClient, props.preview]);
  /** 比较标签依赖工作台渲染，普通源码和搜索只订阅宿主状态。 */
  const requested = (!props.preview && props.open) || props.comparisonEditors.length > 0 || updateRequest > 0;
  const [mounted, setMounted] = useState(requested);
  if (requested && !mounted) setMounted(true);
  const projectId = props.project?.id;
  const needsStatus = mounted || props.sourceVisible || props.fileSearchOpen;
  const { gitClient, onSnapshot } = props;
  useEffect(() => {
    if (!projectId || !gitClient || !needsStatus) {
      onSnapshot(null);
      return;
    }
    return observeProjectGitStatus(gitClient, projectId, onSnapshot, mounted);
  }, [gitClient, projectId, needsStatus, onSnapshot, mounted]);
  if (!props.project || !mounted) return null;
  return (
    <div className="project-tool-content" hidden={props.preview}>
      <Suspense fallback={null}>
        {props.gitClient ? (
          <ProjectGitWorkbench
            project={props.project}
            client={props.gitClient}
            language={props.language}
            appearance={props.appearance}
            updateRequest={updateRequest}
            onOpenPanel={props.onOpenGit}
            comparisonEditors={props.comparisonEditors}
            onOpenGitEditor={props.onOpenGitEditor}
          />
        ) : (
          <p role="status">{props.language === 'zh-CN' ? 'Git 服务尚未连接。' : 'The Git service is not connected.'}</p>
        )}
      </Suspense>
    </div>
  );
}
