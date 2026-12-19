import { useState } from 'react';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { GitBranchIcon } from '@phosphor-icons/react/dist/csr/GitBranch';
import { FileCodeIcon } from '@phosphor-icons/react/dist/csr/FileCode';
import { PuzzlePieceIcon } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { Button, officialWorkbench, useOfficialWorkbench, type PluginDescriptor, type PluginMarketplaceCatalog } from '../toolPageHost.js';

type Group = 'plugins' | 'marketplaces';
export type ExtensionItem = {
  id: string;
  name: string;
  description: string;
  info: string;
  workbench?: 'git' | 'source';
  pluginId?: string;
  catalogId?: string;
  entryName?: string;
};

export function useExtensionGroups(zh: boolean, plugins: PluginDescriptor[], marketplaces: PluginMarketplaceCatalog[]) {
  const installed = useOfficialWorkbench();
  const groups: Record<Group, ExtensionItem[]> = { plugins: [], marketplaces: [] };
  if (officialWorkbench) {
    for (const workbench of ['git', 'source'] as const) {
      const source = workbench === 'source';
      const state = source ? installed.source : installed;
      const item = {
        id: 'official:' + workbench,
        workbench,
        name: source ? (zh ? 'Astra 源码' : 'Astra Source') : 'Astra Git',
        description: source ? (zh ? '浏览、搜索和编辑项目文件' : 'Browse, search and edit files') : zh ? '管理分支、提交与代码评审' : 'Branches, commits and code review',
      };
      const present = state?.version || state?.broken;
      if (present) groups.plugins.push({ ...item, info: state.broken ? (zh ? '校验失败' : 'Invalid package') : [state.version, state.entry ? (zh ? '已启用' : 'Enabled') : zh ? '已停用' : 'Disabled'].join(' · ') });
      groups.marketplaces.push({ ...item, info: [zh ? '官方预览' : 'Official preview', present ? (zh ? '已安装' : 'Installed') : ''].filter(Boolean).join(' · ') });
    }
  }
  for (const { plugin, revision } of plugins)
    groups.plugins.push({
      id: 'plugin:' + plugin.id,
      pluginId: plugin.id,
      name: plugin.displayName,
      description: plugin.description || plugin.name,
      info: [revision.version, plugin.scope === 'personal' ? (zh ? '个人' : 'Personal') : zh ? '项目' : 'Project', plugin.enabled ? (zh ? '已启用' : 'Enabled') : zh ? '已停用' : 'Disabled'].filter(Boolean).join(' · '),
    });
  for (const catalog of marketplaces)
    for (const entry of catalog.entries)
      groups.marketplaces.push({
        id: JSON.stringify([catalog.marketplace.id, entry.name]),
        catalogId: catalog.marketplace.id,
        entryName: entry.name,
        name: entry.name,
        description: entry.description || catalog.displayName,
        info: [catalog.displayName, entry.version].filter(Boolean).join(' · '),
      });
  return groups;
}

export function ExtensionSidebar({
  zh,
  groups,
  active,
  refresh,
  busy,
  select,
}: {
  zh: boolean;
  groups: Record<Group, ExtensionItem[]>;
  active?: ExtensionItem;
  refresh(): void;
  busy: boolean;
  select(group: Group, item: ExtensionItem): void;
}) {
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState({ plugins: false, marketplaces: false });
  const term = query.trim().toLowerCase();
  const refreshLabel = zh ? '刷新插件列表' : 'Refresh plugin list';
  return (
    <aside className="extension-browser" aria-label={zh ? '插件浏览器' : 'Plugin browser'}>
      <header>
        <strong>{zh ? '插件' : 'Plugins'}</strong>
        <Button unstyled aria-label={refreshLabel} title={refreshLabel} disabled={busy} onClick={refresh}>
          <ArrowClockwiseIcon size={16} />
        </Button>
      </header>
      <label>
        <MagnifyingGlassIcon size={15} />
        <input type="search" aria-label={zh ? '搜索插件' : 'Search plugins'} placeholder={zh ? '搜索已安装和市场插件' : 'Search installed and marketplace'} value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
      </label>
      {(['plugins', 'marketplaces'] as const).map((group) => {
        const items = groups[group].filter((item) => [item.name, item.description, item.info, item.workbench].join(' ').toLowerCase().includes(term));
        const open = !collapsed[group];
        return (
          <section key={group}>
            <Button unstyled className="extension-group" aria-expanded={open} onClick={() => setCollapsed({ ...collapsed, [group]: open })}>
              <CaretRightIcon size={13} weight="bold" />
              {group === 'plugins' ? (zh ? '已安装' : 'Installed') : zh ? '插件市场' : 'Marketplace'}
              <span>{items.length}</span>
            </Button>
            {open && (
              <div className="extension-results">
                {items.length === 0 && <p>{term ? (zh ? '没有匹配的插件' : 'No matching plugins') : zh ? '暂无插件' : 'No plugins'}</p>}
                {items.map((item) => {
                  const Icon = item.workbench === 'git' ? GitBranchIcon : item.workbench === 'source' ? FileCodeIcon : PuzzlePieceIcon;
                  return (
                    <Button unstyled key={item.id} aria-current={active === item ? 'true' : undefined} title={[item.name, item.description, item.info].join('\n')} onClick={() => select(group, item)}>
                      <Icon size={28} weight="duotone" />
                      <span>
                        <strong>{item.name}</strong>
                        <small>{item.description}</small>
                        <small>{item.info}</small>
                      </span>
                    </Button>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </aside>
  );
}
