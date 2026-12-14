import { createHash } from 'node:crypto';
import { access, opendir, stat } from 'node:fs/promises';
import { constants, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isManagedWorkspaceId, type ProjectLocationCheck } from '@astra/shared';
import type { AstraProjectRecord, ProjectRepository } from '@astra/storage';
import type { ProjectConfigSnapshot } from './projectCore.js';

type LocationRepository = Pick<ProjectRepository, 'findByLocalPath' | 'relocationStatus'>;

// 目录丢失时只看同级，不递归、不跟随符号链接，也不运行仓库中的命令。
async function siblingRepositories(localPath: string, registered: string[]): Promise<string[]> {
  const parent = dirname(localPath);
  const candidates = new Set(registered);
  if (!registered.length && parent !== dirname(parent)) {
    try {
      const siblings = await opendir(parent);
      let budget = 96;
      for await (const entry of siblings) {
        if (--budget < 0) break;
        if (entry.isDirectory() && !entry.name.startsWith('.') && join(parent, entry.name) !== localPath) candidates.add(join(parent, entry.name));
      }
    } catch {
      // 上级目录没有列举权限时仍可手动选择。
    }
  }
  const paths = await Promise.all(
    [...candidates].map(async (path) => {
      try {
        const marker = await stat(join(path, '.git'));
        if (marker.isDirectory()) await access(join(path, '.git', 'HEAD'), constants.R_OK);
        return marker.isFile() || marker.isDirectory() ? path : null;
      } catch {
        return null;
      }
    }),
  );
  return paths.filter((path): path is string => path !== null);
}

/** 相邻的仓库只是候选，不凭目录名推断项目身份。 */
export async function checkProjectLocation(project: AstraProjectRecord, config: ProjectConfigSnapshot, projects: Pick<ProjectRepository, 'search'>): Promise<ProjectLocationCheck> {
  const { localPath } = project;
  let reason: ProjectLocationCheck['reason'] = null;
  try {
    if (!(await stat(localPath)).isDirectory()) reason = 'missing';
    else {
      await access(localPath, constants.R_OK | constants.X_OK);
      if (config.vcs.isGitRepository && config.vcs.gitRoot) {
        try {
          await stat(join(config.vcs.gitRoot, '.git'));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          reason = 'repository';
        }
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    reason = code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'inaccessible';
  }
  if (!reason || reason === 'inaccessible') return { reason, candidates: [] };
  const nearby = projects.search().filter((item) => !isManagedWorkspaceId(item.id) && item.id !== project.id && dirname(item.localPath) === dirname(localPath));
  const candidates = config.vcs.isGitRepository
    ? await siblingRepositories(
        localPath,
        nearby.map((item) => item.localPath),
      )
    : [];
  return { reason, candidates };
}

/** 确认绑定目录实体、双方版本和历史数量，防止预览后目录被替换或归属改变。 */
export function previewRelocation(project: AstraProjectRecord, destination: string, projects: LocationRepository): NonNullable<ProjectLocationCheck['preview']> {
  const path = realpathSync(resolve(destination));
  const info = statSync(path, { bigint: true });
  if (!info.isDirectory() || path === project.localPath) throw new Error('请选择不同的项目目录。');
  const target = projects.findByLocalPath(path, project.id) ?? projects.findByLocalPath(resolve(destination), project.id);
  if (target && target.localPath !== path) throw new Error('请先检查目标项目的符号链接。');
  if (target && isManagedWorkspaceId(target.id)) throw new Error('不能使用内部工作区。');
  const { counts, blocked } = projects.relocationStatus(project.id, target?.id);
  const owner = target && counts ? { id: target.id, name: target.name, ...counts } : undefined;
  const token = createHash('sha256')
    .update(JSON.stringify([project.id, project.localPath, project.updatedAt, path, String(info.dev), String(info.ino), owner, target?.updatedAt, blocked]))
    .digest('hex');
  return { path, token, owner, blocked };
}
