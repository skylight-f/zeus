import { useCallback, useEffect, useMemo, useState } from 'react';
import { FolderOpenIcon as FolderOpen } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { TrashIcon as Trash } from '@phosphor-icons/react/dist/csr/Trash';
import { AstraSelect, Button, FormDialog, MotionPresence, formatVisibleApplicationError } from '../toolPageHost.js';
import type { McpConfigurationCatalog, NativeConversationAppClient, PluginDescriptor } from '../toolPageHost.js';

type ConfigSource = 'astra' | 'codex';
type SourceFilter = 'all' | 'plugin' | ConfigSource;

type McpRow = {
  id: string;
  name: string;
  kind: SourceFilter;
  sourceName: string;
  transport: string;
  enabled: boolean | null;
  restricted?: boolean;
  unavailable?: boolean;
  pluginId?: string;
  config?: { source: ConfigSource; path: string };
};

type McpCatalogClient = Pick<NativeConversationAppClient, 'loadCodexMcpConfiguration' | 'removeCodexMcpServer'>;

/** MCP 目录汇总插件和配置文件中的服务，配置与服务保持各自真实来源。 */
export function McpCatalog(props: {
  client: McpCatalogClient | null;
  plugins: PluginDescriptor[];
  zh: boolean;
  refreshRevision: number;
  pluginsLoading: boolean;
  pluginsFailed: boolean;
  onManagePlugin(id: string): void;
  onOpenDirectory?: (path: string) => Promise<{ opened: boolean; path?: string; error?: string }>;
}) {
  const zh = props.zh;
  const [catalog, setCatalog] = useState<McpConfigurationCatalog | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [onlyEnabled, setOnlyEnabled] = useState(false);
  const [localRevision, setLocalRevision] = useState(0);
  const [pendingRemoval, setPendingRemoval] = useState<McpRow | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!props.client) {
      setCatalog(null);
      return;
    }
    setLoading(true);
    setFailed(false);
    try {
      setCatalog(await props.client.loadCodexMcpConfiguration());
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [props.client]);

  useEffect(() => {
    void load();
  }, [load, props.refreshRevision, localRevision]);

  const sourceLabel = (kind: SourceFilter): string => {
    if (kind === 'plugin') return zh ? '插件' : 'Plugin';
    if (kind === 'astra') return zh ? 'Astra 配置' : 'Astra config';
    if (kind === 'codex') return zh ? '原 Codex 配置' : 'Codex config';
    return zh ? '全部来源' : 'All sources';
  };

  const rows = useMemo(() => {
    const list: McpRow[] = [];
    for (const descriptor of props.plugins) {
      const servers = [
        ...descriptor.revision.components.mcpServers.map((server) => ({ id: server.id, name: server.name, transport: server.transport })),
        ...descriptor.connectors
          .filter((connector) => connector.connected && !descriptor.revision.components.mcpServers.some((server) => server.id === connector.connectorId))
          .map((connector) => ({
            id: connector.connectorId,
            name: connector.appTechnicalId,
            transport: typeof connector.serverConfig.command === 'string' ? 'stdio' : typeof connector.serverConfig.url === 'string' ? 'http' : 'unknown',
          })),
      ];
      for (const server of servers) {
        const policies = descriptor.mcpPolicies.filter((policy) => policy.serverId === server.id);
        const wildcard = policies.find((policy) => policy.toolName === '*');
        const enabled = descriptor.plugin.enabled && (wildcard?.enabled !== false || policies.some((policy) => policy.toolName !== '*' && policy.enabled));
        list.push({
          id: `plugin:${descriptor.plugin.id}:${server.id}`,
          name: server.name,
          kind: 'plugin',
          sourceName: descriptor.plugin.displayName || descriptor.plugin.name,
          transport: server.transport,
          enabled,
          restricted: policies.some((policy) => !policy.enabled || policy.approvalMode === 'deny'),
          unavailable: descriptor.plugin.connectionState !== 'ready',
          pluginId: descriptor.plugin.id,
        });
      }
    }
    for (const server of catalog?.servers ?? []) {
      const source = catalog?.sources.find((item) => item.source === server.source);
      list.push({
        id: `${server.source}:${server.name}`,
        name: server.name,
        kind: server.source,
        sourceName: sourceLabel(server.source),
        transport: server.transport,
        enabled: server.enabled,
        config: { source: server.source, path: source?.path ?? '' },
      });
    }
    return list;
  }, [catalog, props.plugins, zh]);

  const scoped = rows.filter((row) => sourceFilter === 'all' || row.kind === sourceFilter);
  const visible = scoped.filter((row) => !onlyEnabled || row.enabled !== false);
  const busy = loading || props.pluginsLoading;
  const hasError = failed || props.pluginsFailed || Boolean(catalog?.sources.some((item) => item.status === 'invalid' || item.status === 'unreadable'));

  const openDirectory = async (path: string) => {
    if (!props.onOpenDirectory) return;
    setPathError(null);
    try {
      const result = await props.onOpenDirectory(path);
      if (!result.opened) setPathError(result.error || (zh ? '无法打开目录。' : 'Could not open the directory.'));
    } catch (reason) {
      setPathError(formatVisibleApplicationError(reason, zh ? 'zh-CN' : 'en'));
    }
  };

  const remove = async () => {
    if (!pendingRemoval?.config || !props.client || removing) return;
    setRemoving(true);
    setRemovalError(null);
    try {
      await props.client.removeCodexMcpServer({ source: pendingRemoval.config.source, name: pendingRemoval.name });
      setPendingRemoval(null);
      setLocalRevision((value) => value + 1);
    } catch (reason) {
      setRemovalError(formatVisibleApplicationError(reason, zh ? 'zh-CN' : 'en'));
    } finally {
      setRemoving(false);
    }
  };

  return (
    <section className="skills-catalog extension-catalog extension-mcp-catalog" aria-label={zh ? 'MCP 服务' : 'MCP services'} aria-busy={busy}>
      <div className="extension-mcp-fixed">
        <div className="skills-section-heading">
          <div>
            <h2>{zh ? 'MCP 服务' : 'MCP services'}</h2>
            <p>
              {zh
                ? '查看插件与 Codex 配置文件中的 MCP。插件附带的 MCP 随插件安装和卸载；配置文件中的 MCP 可直接卸载。启用状态来自配置，实际连接结果以会话运行详情为准。'
                : 'MCP servers from plugins and Codex configuration files. Plugin MCP servers follow their plugin; configuration entries can be removed here. Enablement comes from config; check conversation runtime details for connection results.'}
            </p>
          </div>
          <span className="extension-mcp-count">
            {scoped.filter((row) => row.enabled).length} {zh ? '项已启用' : 'enabled'}
          </span>
        </div>
        <div className="extension-mcp-filters">
          <AstraSelect
            value={sourceFilter}
            onChange={(value) => setSourceFilter(value as SourceFilter)}
            ariaLabel={zh ? '筛选 MCP 来源' : 'Filter MCP sources'}
            size="compact"
            options={(['all', 'plugin', 'astra', 'codex'] as const).map((value) => ({ value, label: sourceLabel(value) }))}
          />
          <label>
            <input type="checkbox" checked={onlyEnabled} onChange={(event) => setOnlyEnabled(event.currentTarget.checked)} /> {zh ? '仅显示已启用' : 'Enabled only'}
          </label>
        </div>
        {!props.client ? <p role="status">{zh ? '本地服务尚未连接。' : 'The local service is not connected.'}</p> : null}
        {busy ? <p role="status">{zh ? '正在读取 MCP 配置…' : 'Reading MCP configuration…'}</p> : null}
        {failed ? (
          <p className="skills-inline-error" role="alert">
            {zh ? 'MCP 配置读取失败，请刷新重试。' : 'Could not read MCP configuration. Refresh to retry.'}
          </p>
        ) : null}
        {props.pluginsFailed ? (
          <p className="skills-inline-error" role="status">
            {zh ? '插件服务列表暂未更新；以下保留上次结果。' : 'Plugin services could not be refreshed; showing the last result.'}
          </p>
        ) : null}
        {pathError ? (
          <p className="skills-inline-error" role="alert">
            {pathError}
          </p>
        ) : null}
      </div>
      <div className="extension-mcp-scroll">
        {visible.length > 0 ? (
          <ul className="extension-mcp-list">
            {visible.map((row) => (
              <li key={row.id} className="extension-component-row">
                <span>
                  <strong>{row.name}</strong>
                  <small>
                    {sourceLabel(row.kind)}
                    {row.kind === 'plugin' ? ` · ${row.sourceName}` : ''} · {row.transport === 'unknown' ? (zh ? '连接方式未指定' : 'Unspecified transport') : row.transport.toUpperCase()}
                    {row.config?.path ? (
                      <>
                        {' · '}
                        <code>{row.config.path}</code>
                      </>
                    ) : null}
                  </small>
                  {row.unavailable ? <small>{zh ? '所属插件尚未就绪，请查看插件详情。' : 'The plugin is not ready. Check its details.'}</small> : null}
                </span>
                <span>
                  <span className="extension-mcp-status">
                    {row.enabled === null ? (zh ? '配置需检查' : 'Check configuration') : row.enabled ? (zh ? '配置已启用' : 'Enabled in config') : zh ? '已停用' : 'Disabled'}
                    {row.restricted && row.enabled ? (zh ? ' · 有工具限制' : ' · Tool restrictions') : ''}
                  </span>
                  {row.pluginId ? (
                    <Button variant="secondary" size="compact" onClick={() => props.onManagePlugin(row.pluginId!)}>
                      {zh ? '插件详情' : 'Plugin details'}
                    </Button>
                  ) : null}
                  {row.config ? (
                    <>
                      {props.onOpenDirectory && row.config.path ? (
                        <Button variant="secondary" size="compact" onClick={() => void openDirectory(row.config!.path)}>
                          <FolderOpen aria-hidden="true" /> {zh ? '打开配置目录' : 'Open config folder'}
                        </Button>
                      ) : null}
                      <Button
                        variant="danger"
                        size="compact"
                        onClick={() => {
                          setRemovalError(null);
                          setPendingRemoval(row);
                        }}
                      >
                        <Trash aria-hidden="true" /> {zh ? '卸载' : 'Uninstall'}
                      </Button>
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        ) : !busy && props.client && catalog && !hasError ? (
          <p className="skills-empty-state">{onlyEnabled ? (zh ? '此来源没有已启用的 MCP 服务。' : 'No enabled MCP services for this source.') : zh ? '此来源没有 MCP 服务。' : 'No MCP services for this source.'}</p>
        ) : null}
        {catalog ? (
          <details className="extension-mcp-sources">
            <summary>{zh ? '配置文件来源' : 'Configuration files'}</summary>
            <dl>
              {catalog.sources.map((item) => (
                <div key={`${item.source}:${item.path}`}>
                  <dt>{sourceLabel(item.source)}</dt>
                  <dd>
                    <code>{item.path}</code>
                    {item.status === 'missing' ? (zh ? ' · 文件不存在' : ' · File not found') : null}
                    {item.status === 'loaded' && props.onOpenDirectory ? (
                      <>
                        {' '}
                        <Button variant="secondary" size="compact" onClick={() => void openDirectory(item.path)}>
                          <FolderOpen aria-hidden="true" /> {zh ? '打开配置目录' : 'Open config folder'}
                        </Button>
                      </>
                    ) : null}
                  </dd>
                  {item.status === 'invalid' || item.status === 'unreadable' ? (
                    <dd role="alert" className="skills-inline-error">
                      {zh ? '配置格式无效或不可读取，请修复后刷新。' : 'Invalid or unreadable configuration. Fix it and refresh.'}
                    </dd>
                  ) : null}
                </div>
              ))}
            </dl>
          </details>
        ) : null}
      </div>
      <MotionPresence>
        {pendingRemoval?.config ? (
          <FormDialog
            title={zh ? `卸载 MCP 服务“${pendingRemoval.name}”？` : `Uninstall MCP server “${pendingRemoval.name}”?`}
            description={
              pendingRemoval.config.source === 'codex'
                ? zh
                  ? `将从 ${pendingRemoval.config.path} 删除 [mcp_servers.${pendingRemoval.name}] 及其子表，其他配置保留。此文件与 Codex 桌面端共用，Codex 中的同名 MCP 也会被移除。`
                  : `This removes [mcp_servers.${pendingRemoval.name}] and its subtables from ${pendingRemoval.config.path}. Other settings stay intact. The file is shared with the Codex desktop app, so the same MCP server is removed there too.`
                : zh
                  ? `将从 ${pendingRemoval.config.path} 删除 [mcp_servers.${pendingRemoval.name}] 及其子表，其他配置保留。重新加载 Codex 配置或重启 Astra 后生效。`
                  : `This removes [mcp_servers.${pendingRemoval.name}] and its subtables from ${pendingRemoval.config.path}. Other settings stay intact. Reload the Codex configuration or restart Astra to apply it.`
            }
            zh={zh}
            busy={removing}
            danger
            submitLabel={zh ? '卸载' : 'Uninstall'}
            onClose={() => {
              if (!removing) setPendingRemoval(null);
            }}
            onSubmit={(event) => {
              event.preventDefault();
              void remove();
            }}
          >
            {removalError ? (
              <p className="skills-inline-error" role="alert">
                {removalError}
              </p>
            ) : null}
          </FormDialog>
        ) : null}
      </MotionPresence>
    </section>
  );
}
