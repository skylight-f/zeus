import { useState } from 'react';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import type { ProjectRecord } from '../apiClient.js';
import { NativeControlRow, NativeSettingsPane } from '../features/workspace/workspaceSupport.js';
import { Button } from '../ui/Button.js';
import { FormDialog } from '../ui/FormDialog.js';

export function ProjectSettingsPane(props: {
  title: string;
  zh: boolean;
  projects: ProjectRecord[];
  currentId: string | null;
  busy: boolean;
  onCreate?: () => void;
  onRename?: (id: string, name: string) => Promise<void>;
  onDelete?: (id: string) => Promise<boolean>;
}) {
  const { zh, projects, title, busy } = props;
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<{ id: string; action: 'rename' | 'delete' }>();
  const [name, setName] = useState('');
  const search = zh ? '搜索项目名称或路径' : 'Search by project name or path';
  const term = query.trim().toLocaleLowerCase();
  const matches = projects.filter((project) => `${project.name} ${project.localPath}`.toLocaleLowerCase().includes(term));
  const target = projects.find((project) => project.id === dialog?.id);
  const deleting = dialog?.action === 'delete';
  const renameLabel = zh ? '重命名' : 'Rename';
  const deleteLabel = zh ? '删除' : 'Delete';

  async function submit() {
    if (!target || busy) return;
    if (deleting) {
      if (!(await props.onDelete?.(target.id))) return;
    } else {
      try {
        await props.onRename?.(target.id, name.trim());
      } catch {
        // 工作区统一展示错误，保留输入以便重试。
        return;
      }
    }
    setDialog(undefined);
  }

  return (
    <section className="settings-product-pane" aria-label={title}>
      <header className="settings-page-heading">
        <h2 className="settings-page-title">{title}</h2>
        <Button onClick={props.onCreate} disabled={busy || !props.onCreate}>
          {zh ? '添加项目' : 'Add project'}
        </Button>
      </header>
      <section className="settings-product-section">
        <span className="settings-query-field">
          <MagnifyingGlassIcon aria-hidden="true" />
          <input className="settings-query-control" type="search" aria-label={search} placeholder={search} value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
        </span>
        <NativeSettingsPane label={zh ? '项目列表' : 'Projects'}>
          {matches.map((project) => (
            <NativeControlRow key={project.id} title={project.id === props.currentId ? `${project.name} ${zh ? '（当前项目）' : '(Current)'}` : project.name} description={project.localPath}>
              <Button
                size="compact"
                disabled={busy || !props.onRename}
                aria-label={`${renameLabel} ${project.name}`}
                onClick={() => {
                  setName(project.name);
                  setDialog({ id: project.id, action: 'rename' });
                }}
              >
                {renameLabel}
              </Button>
              <Button size="compact" disabled={busy || !props.onDelete} aria-label={`${deleteLabel} ${project.name}`} onClick={() => setDialog({ id: project.id, action: 'delete' })}>
                {deleteLabel}
              </Button>
            </NativeControlRow>
          ))}
          {!matches.length && <p role="status">{term ? (zh ? '没有匹配的项目' : 'No matching projects') : zh ? '暂无项目' : 'No projects yet'}</p>}
        </NativeSettingsPane>
      </section>
      {target && (
        <FormDialog
          zh={zh}
          busy={busy}
          danger={deleting}
          title={deleting ? (zh ? '删除项目' : 'Delete project') : zh ? '重命名项目' : 'Rename project'}
          description={
            deleting
              ? zh
                ? `确定从 Astra 删除「${target.name}」？本地目录和文件会保留。此操作无法在应用内撤销。`
                : `Remove “${target.name}” from Astra? Local files and folders will be kept. This cannot be undone in the app.`
              : zh
                ? '只更改显示名称，保留原目录名。'
                : 'Only the display name changes. The folder keeps its name.'
          }
          submitLabel={deleting ? (zh ? '确认删除' : 'Delete') : zh ? '保存' : 'Save'}
          submitDisabled={!deleting && (!name.trim() || name.trim() === target.name)}
          onClose={() => setDialog(undefined)}
          onSubmit={submit}
        >
          <span className="astra-form-description" style={{ overflowWrap: 'anywhere' }}>
            {target.localPath}
          </span>
          {!deleting && (
            <label>
              {zh ? '项目名称' : 'Project name'}
              <input required value={name} onChange={(event) => setName(event.currentTarget.value)} />
            </label>
          )}
        </FormDialog>
      )}
    </section>
  );
}
