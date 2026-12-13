import type { IconProps } from '@phosphor-icons/react';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import { ChatCircleDotsIcon } from '@phosphor-icons/react/dist/csr/ChatCircleDots';
import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { CopySimpleIcon } from '@phosphor-icons/react/dist/csr/CopySimple';
import { DesktopIcon } from '@phosphor-icons/react/dist/csr/Desktop';
import { FileCodeIcon } from '@phosphor-icons/react/dist/csr/FileCode';
import { FolderOpenIcon } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { FoldersIcon } from '@phosphor-icons/react/dist/csr/Folders';
import { GitBranchIcon } from '@phosphor-icons/react/dist/csr/GitBranch';
import { GitDiffIcon } from '@phosphor-icons/react/dist/csr/GitDiff';
import { GitForkIcon } from '@phosphor-icons/react/dist/csr/GitFork';
import { GitPullRequestIcon } from '@phosphor-icons/react/dist/csr/GitPullRequest';
import { GlobeSimpleIcon } from '@phosphor-icons/react/dist/csr/GlobeSimple';
import { LightningIcon } from '@phosphor-icons/react/dist/csr/Lightning';
import { ListChecksIcon } from '@phosphor-icons/react/dist/csr/ListChecks';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { MinusCircleIcon } from '@phosphor-icons/react/dist/csr/MinusCircle';
import { PencilSimpleIcon } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { PlayCircleIcon } from '@phosphor-icons/react/dist/csr/PlayCircle';
import { PuzzlePieceIcon } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import { RobotIcon } from '@phosphor-icons/react/dist/csr/Robot';
import { SpinnerGapIcon } from '@phosphor-icons/react/dist/csr/SpinnerGap';
import { TerminalWindowIcon } from '@phosphor-icons/react/dist/csr/TerminalWindow';
import { UsersThreeIcon } from '@phosphor-icons/react/dist/csr/UsersThree';
import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle';

/** 导航、项目工具和会话环境中的同一操作共用图形。颜色跟随按钮的选中、禁用和主题状态。 */
const workspaceIcons = {
  automation: LightningIcon,
  extensions: PuzzlePieceIcon,
  employee: RobotIcon,
  users: UsersThreeIcon,
  folders: FoldersIcon,
  folder: FolderOpenIcon,
  branch: GitBranchIcon,
  sourceBranch: GitForkIcon,
  chat: ChatCircleDotsIcon,
  browser: GlobeSimpleIcon,
  terminal: TerminalWindowIcon,
  review: GitDiffIcon,
  delivery: GitPullRequestIcon,
  search: MagnifyingGlassIcon,
  tasks: ListChecksIcon,
  source: FileCodeIcon,
  commands: PlayCircleIcon,
  copy: CopySimpleIcon,
  external: ArrowSquareOutIcon,
  edit: PencilSimpleIcon,
  computer: DesktopIcon,
  loading: SpinnerGapIcon,
  error: WarningCircleIcon,
  clean: CheckCircleIcon,
  unavailable: MinusCircleIcon,
};

export type WorkspaceIconName = keyof typeof workspaceIcons;

/** 文字旁默认 16px。独立工具栏由布局统一控制尺寸，状态图标允许调用方提供读屏说明。 */
export function WorkspaceIcon({ name, ...props }: Omit<IconProps, 'children' | 'name'> & { name: WorkspaceIconName }) {
  const Icon = workspaceIcons[name];
  return <Icon aria-hidden="true" focusable="false" size={16} weight="regular" {...props} />;
}
