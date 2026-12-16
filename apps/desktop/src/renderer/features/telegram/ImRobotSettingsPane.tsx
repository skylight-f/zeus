import { formatVisibleApplicationError } from '../../ui/ApplicationErrorDialog.js';
import { useCallback, useEffect, useState } from 'react';
import { WarningCircleIcon as WarningCircle } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { Button } from '../../ui/Button.js';
import type { ImConnectionSnapshot, ImProjectSelectionOption, ImSettingsSnapshot } from '../../apiClient.js';
import type { AppLanguage } from '../workspace/workspaceCopy.js';
import type { TelegramApiClient } from './telegramApiClient.js';
import { WechatImSettingsSection } from './WechatImSettingsSection.js';
import './imRobotSettings.css';

/** 机器人设置页只接收接口客户端和显示语言。 */
export interface ImRobotSettingsPaneProps {
  onOpenMessages(): void;
  client: TelegramApiClient | null;
  language: AppLanguage;
}

/** 管理微信远程接入与钉钉消息助理入口。 */
export function ImRobotSettingsPane(props: ImRobotSettingsPaneProps) {
  const zh = props.language === 'zh-CN';
  const [snapshot, setSnapshot] = useState<ImSettingsSnapshot | null>(null);
  const [options, setOptions] = useState<ImProjectSelectionOption[]>([]);
  const [error, setError] = useState<string | null>(null);

  /** 同时读取连接和项目选项，供微信扫码接入复用。 */
  const refresh = useCallback(async () => {
    if (!props.client) return;
    const [nextSnapshot, nextOptions] = await Promise.all([props.client.loadImSettings(), props.client.loadImOptions()]);
    setSnapshot(nextSnapshot);
    setOptions(nextOptions);
  }, [props.client]);

  useEffect(() => {
    let active = true;
    if (!props.client) return undefined;
    setError(null);
    void refresh().catch((reason) => {
      if (active) setError(formatVisibleApplicationError(reason, zh ? 'zh-CN' : 'en'));
    });
    return () => {
      active = false;
    };
  }, [props.client, refresh, zh]);

  /** 每个渠道最多保留一个连接；页面只展示微信连接状态。 */
  const wechatConnection = snapshot?.connections.find((candidate) => candidate.channelId === 'wechat') ?? null;

  return (
    <section className="settings-product-pane im-robot-settings" aria-label={zh ? 'IM 接入' : 'IM Integrations'}>
      <header className="im-page-heading">
        <h2 className="settings-page-title">{zh ? 'IM 接入' : 'IM Integrations'}</h2>
        <p>{zh ? '在聊天中交办任务，随时查看项目进展。' : 'Delegate tasks in chat and follow your project’s progress.'}</p>
      </header>

      <section className="im-channel-section">
        <div className="im-platform-bar">
          <div className="im-platform-identity">
            <strong>{zh ? '钉钉' : 'DingTalk'}</strong>
            <span>{zh ? '私聊与群聊 @ 消息' : 'Direct messages and mentions'}</span>
          </div>
          <Button size="compact" onClick={props.onOpenMessages}>
            {zh ? '打开消息助理' : 'Open message assistant'}
          </Button>
        </div>
      </section>

      {!props.client || error ? (
        <div className="im-state-message danger" role="alert">
          <WarningCircle aria-hidden="true" />
          {error ?? (zh ? '无法连接 Astra 后台，暂时不能读取连接状态。' : 'Astra cannot connect to its background service to load the connection status.')}
        </div>
      ) : null}
      {props.client && !snapshot && !error ? (
        <div className="im-empty-state" role="status" aria-busy="true">
          {zh ? '正在读取连接状态…' : 'Loading connection status…'}
        </div>
      ) : null}

      <WechatImSettingsSection
        client={props.client}
        language={props.language}
        options={options}
        connection={wechatConnection}
        onConnectionUpdated={(updated) => upsertConnection(setSnapshot, updated)}
        onConnectionRemoved={(connectionId) => setSnapshot((current) => (current ? { ...current, connections: current.connections.filter((item) => item.id !== connectionId) } : current))}
        onRefreshSettings={refresh}
      />
    </section>
  );
}

/** 用服务端结果替换同一渠道的唯一连接，保留其他渠道连接。 */
function upsertConnection(setter: (value: ImSettingsSnapshot | null | ((current: ImSettingsSnapshot | null) => ImSettingsSnapshot | null)) => void, connection: ImConnectionSnapshot): void {
  setter((current) => (current ? { ...current, connections: [...current.connections.filter((item) => item.channelId !== connection.channelId), connection] } : current));
}
