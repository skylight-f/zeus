import * as jsxRuntime from 'react/jsx-runtime';
import * as clipboardModule from '../ui/clipboard.js';
import * as filePathActionsModule from '../ui/filePathActions.js';
import * as shared from '@astra/shared';
import * as platformModule from '../platform.js';
import * as FilePreviewModule from './FilePreview.js';
import * as FileWorkspaceToolbarModule from './FileWorkspaceToolbar.js';
import * as FileWorkspaceTabsModule from './FileWorkspaceTabs.js';
import * as fileFindModule from './fileFind.js';
import * as useMotionPresenceModule from '../ui/useMotionPresence.js';
import * as reactDom from 'react-dom';
import * as MenuSurfaceModule from '../ui/MenuSurface.js';
import * as MotionPresenceModule from '../ui/MotionPresence.js';
import * as reactModule from 'react';
import * as sourceConflictExtensionsModule from './sourceConflictExtensions.js';
import * as FileTypeIconModule from './FileTypeIcon.js';
import * as ArrowRightModule from '@phosphor-icons/react/dist/csr/ArrowRight';
import * as CopyModule from '@phosphor-icons/react/dist/csr/Copy';
import * as LinkSimpleModule from '@phosphor-icons/react/dist/csr/LinkSimple';
import * as PencilSimpleModule from '@phosphor-icons/react/dist/csr/PencilSimple';
import * as TrashModule from '@phosphor-icons/react/dist/csr/Trash';
import * as FileTreeRowModule from './FileTreeRow.js';
import * as projectGitWorkbenchStateModule from '../git/projectGitWorkbenchState.js';
import * as projectSourceTreeCacheModule from './projectSourceTreeCache.js';
import * as FilePlusModule from '@phosphor-icons/react/dist/csr/FilePlus';
import * as FolderPlusModule from '@phosphor-icons/react/dist/csr/FolderPlus';
import * as FolderOpenModule from '@phosphor-icons/react/dist/csr/FolderOpen';
import * as MagnifyingGlassModule from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import * as XModule from '@phosphor-icons/react/dist/csr/X';
import * as EyeModule from '@phosphor-icons/react/dist/csr/Eye';
import * as FileCodeModule from '@phosphor-icons/react/dist/csr/FileCode';
import * as ColumnsModule from '@phosphor-icons/react/dist/csr/Columns';
import * as ButtonModule from '../ui/Button.js';
import * as ModalPortalModule from '../ui/ModalPortal.js';
import * as ApplicationErrorDialogModule from '../ui/ApplicationErrorDialog.js';
import * as FormModule from '../ui/Form.js';
import type { ProjectSourceWorkspace } from './ProjectSourceWorkspace.js';
import { ProjectSourceEditor } from './ProjectSourceEditor.js';
import { CodeEditor } from './CodeEditor.js';
import { ProjectSourceRenderedPreview } from './ProjectSourceRenderedPreview.js';

// 官方源码包与当前窗口复用 React、文件操作和编辑器实例。没有通用路径解析或 Node 加载器。
const modules = new Map<string, unknown>([
  ['react/jsx-runtime', jsxRuntime],
  ['../ui/clipboard.js', clipboardModule],
  ['../ui/filePathActions.js', filePathActionsModule],
  ['@astra/shared', shared],
  ['../platform.js', platformModule],
  ['./FilePreview.js', FilePreviewModule],
  ['./FileWorkspaceToolbar.js', FileWorkspaceToolbarModule],
  ['./FileWorkspaceTabs.js', FileWorkspaceTabsModule],
  ['./fileFind.js', fileFindModule],
  ['../ui/useMotionPresence.js', useMotionPresenceModule],
  ['react-dom', reactDom],
  ['../ui/MenuSurface.js', MenuSurfaceModule],
  ['../ui/MotionPresence.js', MotionPresenceModule],
  ['react', reactModule],
  ['./sourceConflictExtensions.js', sourceConflictExtensionsModule],
  ['./FileTypeIcon.js', FileTypeIconModule],
  ['@phosphor-icons/react/dist/csr/ArrowRight', ArrowRightModule],
  ['@phosphor-icons/react/dist/csr/Copy', CopyModule],
  ['@phosphor-icons/react/dist/csr/LinkSimple', LinkSimpleModule],
  ['@phosphor-icons/react/dist/csr/PencilSimple', PencilSimpleModule],
  ['@phosphor-icons/react/dist/csr/Trash', TrashModule],
  ['./FileTreeRow.js', FileTreeRowModule],
  ['../git/projectGitWorkbenchState.js', projectGitWorkbenchStateModule],
  ['./projectSourceTreeCache.js', projectSourceTreeCacheModule],
  ['@phosphor-icons/react/dist/csr/FilePlus', FilePlusModule],
  ['@phosphor-icons/react/dist/csr/FolderPlus', FolderPlusModule],
  ['@phosphor-icons/react/dist/csr/FolderOpen', FolderOpenModule],
  ['@phosphor-icons/react/dist/csr/MagnifyingGlass', MagnifyingGlassModule],
  ['@phosphor-icons/react/dist/csr/X', XModule],
  ['@phosphor-icons/react/dist/csr/Eye', EyeModule],
  ['@phosphor-icons/react/dist/csr/FileCode', FileCodeModule],
  ['@phosphor-icons/react/dist/csr/Columns', ColumnsModule],
  ['../ui/Button.js', ButtonModule],
  ['../ui/ModalPortal.js', ModalPortalModule],
  ['../ui/ApplicationErrorDialog.js', ApplicationErrorDialogModule],
  ['../ui/Form.js', FormModule],
  ['./projectSourceWorkspace.css', {}],
  ['./ProjectSourceEditor.js', { ProjectSourceEditor }],
  ['./CodeEditor.js', { CodeEditor }],
  ['./ProjectSourceRenderedPreview.js', { ProjectSourceRenderedPreview }],
]);
export async function activateSource(entry: string) {
  if (!/^astra-source-module:\/\/[a-f0-9-]{36}\/source\.js$/.test(entry)) throw Error('源码插件地址无效');
  const plugin = await import(/* @vite-ignore */ entry);
  const component: typeof ProjectSourceWorkspace = plugin.default((id: string) => {
    if (!modules.has(id)) throw Error('源码插件依赖不可用：' + id);
    return modules.get(id);
  });
  return { default: component };
}
