import type { GitStatusSummary } from '@astra/git-core';
import { checkProjectLocation, previewRelocation } from './projectLocation.js';
import { isManagedWorkspaceId, type ProjectLocationCheck, automationWorkspaceId } from '@astra/shared';
import type { ProjectConfigSnapshot } from './projectCore.js';
import type { ProjectRepository, ProjectSharedPathRepository, TaskRepository, AstraProjectRecord } from '@astra/storage';

export interface ProjectQueryGitReadEffectPort {
  /** 只读既有 Git 工作区；不得 fetch、修复仓库、更新索引或保存投影。 */
  readOverviewStatus(project: AstraProjectRecord): Promise<GitStatusSummary & { limitation?: string }>;
}

interface ProjectQueryPorts {
  projects: Pick<ProjectRepository, 'search' | 'relocationStatus' | 'findByLocalPath' | 'listArchived' | 'getById'>;
  tasks: Pick<TaskRepository, 'listByProject'>;
  sharedPaths: Pick<ProjectSharedPathRepository, 'listByProject'>;
  readOnlyValidation: boolean;
  readConfig(projectId: string): ProjectConfigSnapshot;
  git: ProjectQueryGitReadEffectPort;
}

/** Project 查询拥有者：聚合复制库投影，并把唯一的 workspace Git 读取暴露为显式 effect port。 */
export class ProjectQueryApplication {
  constructor(private readonly ports: ProjectQueryPorts) {}

  search(query?: string): AstraProjectRecord[] {
    return this.ports.projects.search({ query }).filter((project) => project.id !== automationWorkspaceId);
  }

  listArchived(): AstraProjectRecord[] {
    return this.ports.projects.listArchived();
  }

  readProject(projectId: string): AstraProjectRecord {
    return this.requireProject(projectId);
  }

  readConfig(projectId: string): ProjectConfigSnapshot {
    return this.ports.readConfig(this.requireProject(projectId).id);
  }

  async location(projectId: string, destination?: string): Promise<ProjectLocationCheck> {
    const project = this.requireProject(projectId);
    if (this.ports.readOnlyValidation || isManagedWorkspaceId(projectId)) return { reason: null, candidates: [] };
    if (!destination) return checkProjectLocation(project, this.ports.readConfig(projectId), this.ports.projects);
    try {
      return { reason: null, candidates: [], preview: previewRelocation(project, destination, this.ports.projects) };
    } catch {
      throw queryError('ASTRA_INVALID_PROJECT_PATH', '请选择其他可访问的项目目录。', 400);
    }
  }

  async readOverview(projectId: string): Promise<Record<string, unknown>> {
    const project = this.requireProject(projectId);
    const projectTasks = this.ports.tasks.listByProject(project.id);
    return {
      project,
      git: await this.ports.git.readOverviewStatus(project),
      tasks: {
        total: projectTasks.length,
        byStatus: countTasksByStatus(projectTasks),
        recent: projectTasks.slice(-5).reverse(),
      },
    };
  }

  readWorkspaceConfig(projectId: string): Record<string, unknown> {
    const project = this.requireProject(projectId);
    return {
      projectId: project.id,
      containerPath: project.localPath,
      sharedWritablePaths: this.ports.sharedPaths.listByProject(project.id),
    };
  }

  private requireProject(projectId: string): AstraProjectRecord {
    const project = this.ports.projects.getById(projectId);
    if (!project) throw queryError('ASTRA_PROJECT_NOT_FOUND', 'Project not found', 404);
    return project;
  }
}

function countTasksByStatus(projectTasks: ReturnType<TaskRepository['listByProject']>): Record<string, number> {
  return projectTasks.reduce<Record<string, number>>((counts, task) => {
    counts[task.status] = (counts[task.status] ?? 0) + 1;
    return counts;
  }, {});
}

function queryError(code: string, message: string, statusCode: number): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(message), { code, statusCode });
}
