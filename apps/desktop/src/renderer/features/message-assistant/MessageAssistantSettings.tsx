import { TrialModels } from './ExtractionEditor.js';
import { automationNeedsModel } from '@astra/shared';
import type { Libraries } from './ProcessingSteps.js';
import type { MessageModels } from './useMessageModels.js';
import { defaultMessageAiSettings, validMessageAutoReplySettings } from '@astra/shared';
import type { MessageAutoReplySettings } from '@astra/shared';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import { useEffect, useState, type ReactNode } from 'react';
import { AutoReplySettings } from './AutoReplySettings.js';
import type { PersonalScheduleAccount, MessageSourceSnapshot } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { SettingsModelSelect } from '../../settings/SettingsModelSelect.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { DwsCliSetup } from '../../settings/DwsCliSetup.js';
import { DwsCliAuth } from '../../settings/DwsCliAuth.js';
import type { PersonalScheduleApiClient } from '../schedule/personalScheduleApiClient.js';
import { sourceLabel, defaultPreferences, preferenceKey, replyStyles, type Preferences } from './messageAssistantModel.js';

export type AccountReader =
  | (Pick<PersonalScheduleApiClient, 'loadPersonalScheduleAccounts' | 'loadDwsCliStatus' | 'installDwsCli' | 'cancelDwsCliInstall' | 'loadDwsCliAuthStatus' | 'startDwsCliAuth' | 'cancelDwsCliAuth'> &
      Pick<
        MessageAssistantApiClient,
        'loadMessageModels' | 'clearReplyHabits' | 'loadMessageAutoReply' | 'saveMessageAutoReply' | 'searchMessageAutoReplyBases' | 'loadMessageAutoReplyTables' | 'previewExtraction' | 'loadMessageAutomationRecords'
      >)
  | null;
const sections = ['account', 'filter', 'autoReply', 'reply', 'sources', 'alerts', 'privacy'] as const;
export type SettingsSection = (typeof sections)[number];
type Flag = { [K in keyof Preferences]: Preferences[K] extends boolean ? K : never }[keyof Preferences];

export function MessageAssistantSettings({
  libraries,
  zh,
  client,
  source,
  initial,
  first,
  modelCatalog: { models, catalog, refreshed, refresh },
  onClose,
  onSave,
}: {
  libraries: Libraries;
  zh: boolean;
  client: AccountReader;
  source: MessageSourceSnapshot | null;
  initial: Preferences;
  first: SettingsSection;
  modelCatalog: MessageModels;
  onClose(): void;
  onSave(prefs: Preferences): Promise<void>;
}) {
  const [clearing, setClearing] = useState(false);
  const [section, setSection] = useState(first);
  const [prefs, setPrefs] = useState(initial);
  const [accounts, setAccounts] = useState<PersonalScheduleAccount[]>(source?.account ? [source.account] : []);
  const [notice, setNotice] = useState('');
  const [cliMissing, setCliMissing] = useState(false);
  const [showAuth, setShowAuth] = useState(false);
  const [autoAuth, setAutoAuth] = useState(false);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [autoReply, setAutoReply] = useState<MessageAutoReplySettings | null>(null);
  const [autoReplyFailed, setAutoReplyFailed] = useState(false);
  const labels = zh ? ['钉钉账号', '监听与过滤', '自动化', '分析与回复', '关联资料', '通知', '隐私'] : ['DingTalk', 'Filters', 'Automation', 'Replies', 'Sources', 'Alerts', 'Privacy'];
  const preparedAutoReply = autoReply
    ? {
        ...autoReply,
        rules: autoReply.rules.map((rule) => ({
          ...rule,
          name: rule.name.trim(),
          keywords: rule.match === 'any' ? [] : rule.keywords.map((keyword) => keyword.trim()).filter(Boolean),
          ...(rule.match === 'ai' ? { intent: (rule.intent ?? '').trim() } : {}),
          actions: rule.actions.map((action) =>
            action.type === 'reply'
              ? { ...action, reply: action.reply.trim() }
              : {
                  ...action,
                  baseId: action.baseId.trim(),
                  baseName: action.baseName.trim(),
                  tableId: action.tableId.trim(),
                  tableName: action.tableName.trim(),
                  fields: action.fields.map((field) => ({
                    ...field,
                    fieldName: field.fieldName.trim(),
                    type: field.type.trim(),
                    ...(field.instruction !== undefined ? { instruction: field.instruction.trim() } : {}),
                    ...(field.value !== undefined ? { value: field.value.trim() } : {}),
                  })),
                },
          ),
        })),
      }
    : null;
  const autoReplyNeedsModel = Boolean(preparedAutoReply?.enabled && preparedAutoReply.rules.some((rule) => rule.enabled && automationNeedsModel(rule)) && !prefs.model.trim());
  useEffect(() => {
    if (!client) return;
    let active = true;
    client
      .loadMessageAutoReply()
      .then((value) => {
        if (active) setAutoReply(value);
      })
      .catch(() => {
        if (active) setAutoReplyFailed(true);
      });
    return () => {
      active = false;
    };
  }, [client]);
  function change(update: Partial<Preferences>) {
    setPrefs((old) => ({ ...old, ...update }));
  }
  async function checkAccounts(autoStartAuth = false) {
    if (!client) return;
    setLoading(true);
    setNotice('');
    setCliMissing(false);
    setShowAuth(false);
    setAutoAuth(autoStartAuth);
    setAccounts([]);
    try {
      const result = await client.loadPersonalScheduleAccounts();
      setCliMissing(result.error === 'cli_missing');
      if (result.error === 'cli_missing') {
        setNotice(zh ? '未找到钉钉 DWS CLI。' : 'DingTalk DWS CLI not found.');
      } else if (result.error) {
        setNotice(zh ? '读取失败，请检查 DWS 登录。' : 'Check your DWS sign-in.');
        setShowAuth(result.error === 'profiles_unavailable');
      } else {
        setAccounts(result.accounts);
        setShowAuth(result.accounts.length === 0);
        if (!result.accounts.length) setNotice(zh ? '还没有授权钉钉账号，请先完成钉钉授权。' : 'No authorized DingTalk account yet. Complete authorization first.');
        else if (prefs.profile && !result.accounts.some((item) => item.profile === prefs.profile)) setNotice(zh ? '之前选择的账号不可用，请重新选择。' : 'The previous account is unavailable. Select another account.');
      }
    } catch {
      setNotice(zh ? '读取失败，请检查后台连接。' : 'Cannot reach the local service.');
    } finally {
      setLoading(false);
    }
  }
  function row(label: string, control: ReactNode) {
    return (
      <label className="ma-option">
        <span>{label}</span>
        {control}
      </label>
    );
  }
  function flag(key: Flag, label: string) {
    return row(label, <input type="checkbox" checked={prefs[key]} onChange={(event) => change({ [key]: event.target.checked })} />);
  }
  function choice(key: 'mergeSeconds' | 'style' | 'alerts', label: string, options: { value: string; label: string }[]) {
    return row(
      label,
      <select value={prefs[key]} onChange={(event) => change({ [key]: event.target.value })}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>,
    );
  }
  return (
    <FormDialog
      className="ma-dialog ma-settings"
      title={zh ? '消息助理设置' : 'Message assistant settings'}
      zh={zh}
      busy={loading}
      onClose={onClose}
      submitDisabled={
        !client || !source || !preparedAutoReply || !validMessageAutoReplySettings(preparedAutoReply) || autoReplyNeedsModel || (prefs.automatic && !prefs.model) || (prefs.listening && (!prefs.profile || (!prefs.direct && !prefs.mentions)))
      }
      submitLabel={
        prefs.listening && !source?.settings.listening ? (zh ? '保存并开始监听' : 'Save and listen') : !prefs.listening && source?.settings.listening ? (zh ? '保存并停止监听' : 'Save and stop') : zh ? '保存偏好' : 'Save preferences'
      }
      onSubmit={async (event) => {
        event.preventDefault();
        if (!client || !preparedAutoReply || autoReplyNeedsModel || !validMessageAutoReplySettings(preparedAutoReply)) return;
        setLoading(true);
        try {
          localStorage.setItem(preferenceKey, JSON.stringify({ ...prefs, ...defaultMessageAiSettings, listening: false, profile: '' }));
          await client.saveMessageAutoReply(preparedAutoReply);
          await onSave(prefs);
        } catch {
          setError(true);
        } finally {
          setLoading(false);
        }
      }}
    >
      <p className="ma-hint">
        {zh
          ? '开启后，Astra 运行期间会接收选定范围的新消息并保存到本机，重启后自动恢复，启动和重连时最多补收近 30 分钟。停止监听保留历史。发送与表格写入仅在配置并启用自动化规则后发生。'
          : 'Listen while Astra runs and resume on restart. New messages are saved locally. Catch-up covers up to 30 minutes. Sending and table writes only happen for enabled automations.'}
        {prefs.listening && !prefs.direct && !prefs.mentions && <strong>{zh ? '请至少选择一种监听范围。' : 'Choose at least one source.'}</strong>}
        {prefs.listening && !prefs.profile && <strong>{zh ? '请先选择账号。' : 'Select an account.'}</strong>}
      </p>
      <div className="ma-settings-layout">
        <nav aria-label={zh ? '设置分类' : 'Settings sections'}>
          {sections.map((key, index) => (
            <Button key={key} type="button" unstyled aria-pressed={section === key} onClick={() => setSection(key)}>
              {labels[index]}
            </Button>
          ))}
        </nav>
        <div className="ma-options">
          {section === 'account' && (
            <>
              <strong>
                {zh ? '个人钉钉' : 'DingTalk'} · {source ? sourceLabel(source.state, zh) : '…'}
              </strong>
              <p>{zh ? '读取本机 DWS 账号。切换账号会切换收件箱，不影响日程。' : 'List local DWS accounts without reading chats or changing your calendar account.'}</p>
              <Button disabled={!client} busy={loading} onClick={() => void checkAccounts()}>
                {zh ? '读取钉钉账号' : 'List accounts'}
              </Button>
              {!client && <p>{zh ? '后台服务未连接' : 'Local service offline'}</p>}
              {cliMissing && client ? (
                <DwsCliSetup client={client} zh={zh} onReady={() => void checkAccounts(true)} />
              ) : (
                <>
                  <div role="status">{notice}</div>
                  {showAuth && client ? <DwsCliAuth client={client} zh={zh} autoStart={autoAuth} onAuthorized={() => void checkAccounts()} /> : null}
                </>
              )}
              {accounts.length > 0 &&
                row(
                  zh ? '收件箱账号' : 'Account',
                  <select value={accounts.some((item) => item.profile === prefs.profile) ? prefs.profile : ''} onChange={(event) => change({ ...defaultMessageAiSettings, profile: event.target.value, listening: false })}>
                    <option value="">{zh ? '未选择' : 'None'}</option>
                    {accounts.map((item) => (
                      <option key={item.profile} value={item.profile}>
                        {item.label}
                      </option>
                    ))}
                  </select>,
                )}
              {flag('listening', zh ? '实时监听钉钉消息' : 'Listen for new messages')}
              <Button size="compact" onClick={() => setSection('filter')}>
                {zh ? '选择监听范围' : 'Choose scope'} · {[prefs.direct && (zh ? '私聊' : 'Direct'), prefs.mentions && (zh ? '群聊 @ 我' : 'Mentions')].filter(Boolean).join(' / ') || '—'}
              </Button>
              {prefs.profile && !accounts.length && <Button onClick={() => change({ ...defaultMessageAiSettings, profile: '', listening: false })}>{zh ? '清除首选账号' : 'Forget preferred account'}</Button>}
            </>
          )}
          {section === 'filter' && (
            <>
              {flag('direct', zh ? '私聊消息' : 'Direct messages')}
              {flag('mentions', zh ? '群聊中 @ 我' : 'Group mentions')}
              {flag('mentionAll', zh ? '@所有人' : '@everyone')}
              {flag('skipBots', zh ? '过滤带标识的机器人和系统通知' : 'Skip bots and system notices')}
              {choice(
                'mergeSeconds',
                zh ? '连续消息合并间隔' : 'Merge interval',
                ['0', '5', '10', '30'].map((value) => ({ value, label: value + (zh ? ' 秒' : ' s') })),
              )}
              <p>{zh ? '同一人连续发来的消息会等待上述间隔再分析和提醒。' : 'Analysis and notifications wait this long after the last message from the same sender.'}</p>
            </>
          )}
          {section === 'autoReply' && (
            <>
              {autoReply ? (
                <TrialModels.Provider value={{ models, catalog }}>
                  <AutoReplySettings libraries={libraries} zh={zh} client={client} value={autoReply} model={prefs.model} onConfigureModel={() => setSection('reply')} onChange={setAutoReply} />
                </TrialModels.Provider>
              ) : autoReplyFailed ? (
                <p role="alert">{zh ? '读取自动化设置失败，请重新打开设置。' : 'Could not load automation settings. Reopen settings and retry.'}</p>
              ) : (
                <p>{zh ? '正在读取自动化设置…' : 'Loading automation settings…'}</p>
              )}
            </>
          )}
          {section === 'reply' && (
            <>
              {flag('automatic', zh ? '自动分析新消息并拟回复' : 'Analyze incoming messages')}
              <div className="ma-option">
                <span>{zh ? '全局默认模型' : 'Default model'}</span>
                <SettingsModelSelect
                  zh={zh}
                  ariaLabel={zh ? '全局默认模型' : 'Default model'}
                  placeholder={zh ? '选择模型' : 'Select model'}
                  models={models}
                  value={prefs.model}
                  loading={catalog === 'loading'}
                  disabled={!client}
                  onChange={(model) => change({ model })}
                />
              </div>
              {catalog === 'loading' && <p>{zh ? '正在读取模型…' : 'Loading models…'}</p>}
              {catalog === 'failed' && <p role="status">{zh ? '暂时没有可用模型。请在设置中添加模型连接，或登录 Codex、CodeBuddy 后刷新。' : 'Add a model connection or sign in to Codex or CodeBuddy in Settings, then refresh.'}</p>}
              {catalog === 'ready' && (refreshed || prefs.model.startsWith('codebuddy:')) && !models.some((item) => item.sourceId === 'codebuddy') && (
                <p role="status">{zh ? '未找到 CodeBuddy 模型。请在「设置 → 模型供应商 → CodeBuddy」检查连接后刷新。' : 'No CodeBuddy models found. Check the connection in Settings → Model providers → CodeBuddy, then refresh.'}</p>
              )}
              {catalog !== 'loading' && (
                <Button type="button" size="compact" onClick={refresh}>
                  {zh ? '刷新模型列表' : 'Refresh models'}
                </Button>
              )}
              {prefs.automatic && !prefs.model && <p role="alert">{zh ? '请选择模型后保存。' : 'Choose a model before saving.'}</p>}
              <p>
                {zh
                  ? '开启后，新收到或手动添加的消息会发给所选模型，包含同一来源最近 8 条来信和 8 条已发或手动记录的回复、回复偏好和已开启的关联资料，可能产生费用。支持图片的模型接收原图，其他模型接收本机识别的文字。手动分析还包含备注和草稿。自动分析与拟回复不会自动发送，发送和表格写入由「自动执行」规则控制。'
                  : 'The selected model receives up to eight incoming messages and eight sent or manually recorded replies from the same source plus your preferences and enabled context. Images are included when supported. Otherwise, locally recognized text is used. Manual analysis includes notes and draft. Charges may apply. Analysis alone never sends; replies and table writes come from Automation rules.'}
              </p>
              {choice('style', zh ? '全局回复风格' : 'Default reply style', replyStyles(zh))}
              <label>
                {zh ? '全局补充要求' : 'Default instructions'}
                <textarea rows={3} maxLength={500} value={prefs.instruction} onChange={(event) => change({ instruction: event.target.value })} placeholder={zh ? '例如，先确认需求范围，不承诺日期' : 'For example, clarify scope first.'} />
              </label>
              <p>
                {zh
                  ? '聊天框可为每位联系人单独选择模型和风格。跟随全局时使用这里的设置，单独设置的风格会替代全局风格和补充要求。'
                  : 'Set a model and style per contact in the reply box. A contact style replaces both the default style and instructions.'}
              </p>
              {flag('learnStyle', zh ? '学习我的回复习惯' : 'Learn from my replies')}
              <p>
                {zh
                  ? '开启后，只学习已确认发出且经过你撰写或修改的回复，也可在草稿下主动学习。每条来信保留一份风格统计，最近 50 份用于生成，不保留额外原文。'
                  : 'Learn from your own sent replies or explicitly selected drafts. The latest 50 samples contribute style statistics only.'}
              </p>
              {source && source.settings.profile === prefs.profile && source.habits.count > 0 && (
                <>
                  <p>
                    {zh ? '学习样本' : 'Samples'} · {source.habits.count} · {source.habits.summary}
                  </p>
                  <Button
                    type="button"
                    size="compact"
                    onClick={async () => {
                      if (!clearing) {
                        setClearing(true);
                        return;
                      }
                      setLoading(true);
                      try {
                        await client?.clearReplyHabits(prefs.profile);
                        setClearing(false);
                      } catch {
                        setError(true);
                      } finally {
                        setLoading(false);
                      }
                    }}
                  >
                    {clearing ? (zh ? '确认清除本账号的学习记录' : 'Confirm clearing samples') : zh ? '清除学习记录' : 'Clear learned style'}
                  </Button>
                </>
              )}
            </>
          )}
          {section === 'sources' && (
            <>
              {flag('linkThreads', zh ? '跨会话关联' : 'Related conversations')}
              {flag('sourceCode', zh ? '项目代码和 Git 记录' : 'Project code and Git history')}
              {flag('knowledge', zh ? 'Astra 知识库' : 'Astra knowledge')}
              <p>
                {zh
                  ? '先在会话中关联资料。开启后，手动和自动分析都会把关联来信、所选知识库的匹配段落、关联项目已提交的代码或文档片段及提交标题按所选范围发给模型。请仅开启允许分享的来源。'
                  : 'Enabled links, selected library excerpts and matching committed code, documents and Git subjects go to the model during automatic and manual analysis. Only enable sources you can share.'}
              </p>
              <p>{zh ? '语雀、禅道和 Apifox 直连暂未启用。可将项目文档导入 Astra 知识库。' : 'Yuque, ZenTao and Apifox are not connected. Import documents into Astra Knowledge.'}</p>
            </>
          )}
          {section === 'alerts' && <p>{zh ? '需开启 Astra 和系统通知权限。Astra 在后台时提醒，关闭 AI 时仅重要消息按群聊 @ 处理。' : 'Requires system and Astra notifications. Background only. Without AI, mentions count as important.'}</p>}
          {section === 'alerts' && (
            <>
              {choice('alerts', zh ? '桌面通知' : 'Desktop alerts', [
                { value: 'important', label: zh ? '仅重要消息' : 'Important only' },
                { value: 'all', label: zh ? '全部消息' : 'All messages' },
                { value: 'off', label: zh ? '关闭' : 'Off' },
              ])}
              {flag('hideContent', zh ? '隐藏通知正文' : 'Hide message previews')}
              {flag('quiet', zh ? '定时免打扰' : 'Quiet hours')}
              {prefs.quiet && (
                <>
                  {row(zh ? '开始' : 'Start', <input required type="time" value={prefs.quietFrom} onChange={(event) => change({ quietFrom: event.target.value })} />)}
                  {row(zh ? '结束' : 'End', <input required type="time" value={prefs.quietTo} onChange={(event) => change({ quietTo: event.target.value })} />)}
                </>
              )}
            </>
          )}
          {section === 'privacy' && (
            <>
              <strong>{zh ? '本机存储' : 'Local storage'}</strong>
              <p>{zh ? '消息、草稿、备注和关联保存在本机数据库，按钉钉账号隔离。移除整个会话可清除本地记录，不影响钉钉。' : 'Messages, drafts, notes and links are saved locally by account. Removing a thread does not affect DingTalk.'}</p>
              <p>
                {zh
                  ? '仅在使用所选模型分析消息、生成回复或自动执行规则时访问对应能力。自动回复和表格写入只由已启用的规则触发。'
                  : 'The selected model is used only for enabled analysis, replies or automation rules. Automatic replies and table writes only come from enabled rules.'}
              </p>
              <Button onClick={() => setPrefs(defaultPreferences)}>{zh ? '恢复默认偏好' : 'Reset preferences'}</Button>
            </>
          )}
        </div>
      </div>
      {error && <p role="alert">{zh ? '保存失败，请检查钉钉账号与本机服务。' : 'Could not save local preferences.'}</p>}
    </FormDialog>
  );
}
