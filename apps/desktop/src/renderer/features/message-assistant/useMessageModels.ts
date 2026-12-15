import type { InputSuggestionModelOption } from '@astra/shared';
import { useEffect, useState } from 'react';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';

/** 收件箱只维护一份模型目录，切换联系人不会重新探测账号。 */
export function useMessageModels(client: Pick<MessageAssistantApiClient, 'loadMessageModels'> | null, active: boolean) {
  const [models, setModels] = useState<InputSuggestionModelOption[]>([]);
  const [catalog, setCatalog] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!client || !active) return;
    const controller = new AbortController();
    setCatalog('loading');
    void client
      .loadMessageModels(reload > 0, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setModels(result.items);
        setCatalog(result.items.length ? 'ready' : 'failed');
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalog('failed');
      });
    return () => controller.abort();
  }, [client, active, reload]);
  return { models, catalog, refreshed: reload > 0, refresh: () => setReload((value) => value + 1) };
}
export type MessageModels = ReturnType<typeof useMessageModels>;
