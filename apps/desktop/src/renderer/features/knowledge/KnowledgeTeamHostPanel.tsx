import { knowledgeShareRoles, type KnowledgeLibrary, type KnowledgeShareRole, type KnowledgeTeamHostStatus } from '@astra/shared';
import { useEffect, useState } from 'react';
import { Button } from '../../ui/Button.js';
import { teamRoleLabel, useTeamAction } from './knowledgeTeamUi.js';
import type { KnowledgeApiClient } from './knowledgeApiClient.js';

export function KnowledgeTeamHostPanel({ client, libraries, selectedLibrary, zh }: { client: KnowledgeApiClient; libraries: KnowledgeLibrary[]; selectedLibrary: string; zh: boolean }) {
  const [status, setStatus] = useState<KnowledgeTeamHostStatus>();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [port, setPort] = useState('47738');
  const [memberName, setMemberName] = useState('');
  const [invite, setInvite] = useState<{ code: string; memberId: string }>();
  const [copied, setCopied] = useState(false);
  const [memberId, setMemberId] = useState('');
  const [libraryId, setLibraryId] = useState(selectedLibrary);
  const [confirmRevoke, setConfirmRevoke] = useState<string>();
  const { busy, error, run, setError } = useTeamAction(zh);
  const activeMember = status?.members.find((entry) => entry.id === memberId) ?? status?.members[0];
  const activeLibrary = libraries.find((entry) => entry.id === libraryId) ?? libraries[0];
  const grant = status?.grants.find((entry) => entry.memberId === activeMember?.id && entry.libraryId === activeLibrary?.id);

  useEffect(() => {
    let subscribed = true;
    void client
      .getTeamHost()
      .then((result) => {
        if (!subscribed) return;
        setStatus(result);
        setName(result.settings?.name ?? '');
        const savedAddress = result.addresses.find((entry) => entry.address === result.settings?.address);
        setAddress(savedAddress?.address ?? result.addresses[0]?.address ?? '');
        setPort(String(result.settings?.port ?? 47738));
      })
      .catch((failure: unknown) => {
        if (subscribed) setError(failure instanceof Error ? failure.message : zh ? '无法读取托管状态。' : 'Could not load host status.');
      });
    return () => {
      subscribed = false;
    };
  }, [client, setError, zh]);

  return (
    <div className="knowledge-team-stack">
      {status?.running && status.settings ? (
        <div className="knowledge-actions knowledge-team-controls">
          <strong>{status.settings.name}</strong>
          <span role="status">
            {zh ? '托管中' : 'Hosting'} · {status.settings.address}:{status.settings.port}
          </span>
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setStatus(await client.stopTeamHost());
                setInvite(undefined);
              })
            }
          >
            {zh ? '停止托管' : 'Stop hosting'}
          </Button>
        </div>
      ) : (
        <form
          className="knowledge-team-form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => setStatus(await client.startTeamHost({ name, address, port: Number(port) })));
          }}
        >
          <label>
            {zh ? '团队名称' : 'Team name'}
            <input value={name} required maxLength={80} onChange={(event) => setName(event.target.value)} />
          </label>
          <div className="knowledge-team-fields">
            <label>
              {zh ? '监听地址' : 'Listen address'}
              <select value={address} disabled={!status || busy} onChange={(event) => setAddress(event.target.value)}>
                {!address ? <option value="">{zh ? '选择网络地址' : 'Choose a network address'}</option> : null}
                {status?.addresses.map((entry) => (
                  <option value={entry.address} key={entry.address}>
                    {entry.address} · {entry.address === '127.0.0.1' && !zh ? 'This computer' : entry.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {zh ? '端口' : 'Port'}
              <input type="number" value={port} min={1024} max={65535} required onChange={(event) => setPort(event.target.value)} />
            </label>
          </div>
          <p className="knowledge-hint">{zh ? '成员须能访问所选地址。127.0.0.1 仅供本机连接。' : 'Members need network access to this address. 127.0.0.1 is local to this computer.'}</p>
          <Button type="submit" variant="primary" busy={busy} disabled={!address || !name.trim()}>
            {zh ? '启动托管' : 'Start hosting'}
          </Button>
        </form>
      )}
      {status?.running ? (
        <form
          className="knowledge-team-form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const result = await client.inviteTeamMember(memberName);
              setInvite({ code: result.code, memberId: result.member.id });
              setCopied(false);
              setMemberId(result.member.id);
              setMemberName('');
              setStatus(await client.getTeamHost());
            });
          }}
        >
          <label>
            {zh ? '成员名称' : 'Member name'}
            <input value={memberName} maxLength={80} onChange={(event) => setMemberName(event.target.value)} />
          </label>
          <Button type="submit" disabled={busy || !memberName.trim()}>
            {zh ? '生成邀请' : 'Create invitation'}
          </Button>
        </form>
      ) : null}
      {invite ? (
        <section className="knowledge-team-form" aria-label={zh ? '成员邀请' : 'Member invitation'}>
          <label>
            {zh ? '邀请代码' : 'Invitation code'}
            <textarea readOnly rows={3} value={invite.code} onFocus={(event) => event.currentTarget.select()} />
          </label>
          <p className="knowledge-hint">
            {zh ? '请只发给对应成员。首次连接须在 24 小时内完成。分享知识库前，请给该成员授权。' : 'Send this only to the intended member. They need to connect within 24 hours. Grant library access separately.'}
          </p>
          <Button
            onClick={() =>
              void run(async () => {
                await navigator.clipboard.writeText(invite.code);
                setCopied(true);
              })
            }
          >
            {copied ? (zh ? '已复制' : 'Copied') : zh ? '复制邀请' : 'Copy invitation'}
          </Button>
        </section>
      ) : null}
      {status?.members.length ? (
        <section className="knowledge-team-form" aria-label={zh ? '成员与权限' : 'Members and permissions'}>
          <div className="knowledge-team-fields">
            <label>
              {zh ? '成员' : 'Member'}
              <select
                value={activeMember?.id ?? ''}
                disabled={busy}
                onChange={(event) => {
                  setMemberId(event.target.value);
                  setConfirmRevoke(undefined);
                }}
              >
                {status.members.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name} · {entry.joinedAt ? (zh ? '已连接' : 'Joined') : new Date(entry.expiresAt).getTime() <= Date.now() ? (zh ? '邀请已过期' : 'Expired') : zh ? '待连接' : 'Invited'}
                  </option>
                ))}
              </select>
            </label>
            {libraries.length ? (
              <label>
                {zh ? '本地知识库' : 'Local library'}
                <select value={activeLibrary?.id ?? ''} disabled={busy} onChange={(event) => setLibraryId(event.target.value)}>
                  {libraries.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          {activeMember && activeLibrary ? (
            <GrantEditor
              key={`${activeMember.id}:${activeLibrary.id}:${grant?.role ?? ''}`}
              zh={zh}
              busy={busy}
              initial={grant?.role ?? ''}
              save={(role) =>
                void run(async () => {
                  await client.setTeamGrant(activeMember.id, activeLibrary.id, role || null);
                  setStatus(await client.getTeamHost());
                })
              }
            />
          ) : null}
          {activeMember && confirmRevoke === activeMember.id ? (
            <div className="knowledge-actions knowledge-team-controls">
              <span>{zh ? `撤销「${activeMember.name}」的团队访问？` : `Revoke team access for “${activeMember.name}”?`}</span>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await client.revokeTeamMember(activeMember.id);
                    if (invite?.memberId === activeMember.id) setInvite(undefined);
                    setConfirmRevoke(undefined);
                    setStatus(await client.getTeamHost());
                  })
                }
              >
                {zh ? '确认撤销' : 'Confirm revocation'}
              </Button>
              <Button disabled={busy} onClick={() => setConfirmRevoke(undefined)}>
                {zh ? '取消' : 'Cancel'}
              </Button>
            </div>
          ) : activeMember ? (
            <div className="knowledge-actions knowledge-team-controls">
              <Button disabled={busy} onClick={() => void run(async () => setStatus(await client.getTeamHost()))}>
                {zh ? '刷新成员' : 'Refresh members'}
              </Button>
              <Button disabled={busy} variant="danger" onClick={() => setConfirmRevoke(activeMember.id)}>
                {zh ? '撤销成员访问' : 'Revoke member access'}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}
      {error ? (
        <p role="alert" className="knowledge-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function GrantEditor({ initial, save, busy, zh }: { initial: KnowledgeShareRole | ''; save(role: KnowledgeShareRole | ''): void; busy: boolean; zh: boolean }) {
  const [role, setRole] = useState(initial);
  return (
    <form
      className="knowledge-team-form"
      onSubmit={(event) => {
        event.preventDefault();
        save(role);
      }}
    >
      <label>
        {zh ? '知识库权限' : 'Library access'}
        <select value={role} disabled={busy} onChange={(event) => setRole(event.target.value as KnowledgeShareRole | '')}>
          <option value="">{zh ? '无访问权限' : 'No access'}</option>
          {knowledgeShareRoles.map((entry) => (
            <option key={entry} value={entry}>
              {teamRoleLabel(entry, zh)}
            </option>
          ))}
        </select>
      </label>
      <Button type="submit" disabled={busy || role === initial}>
        {zh ? '保存授权' : 'Save access'}
      </Button>
    </form>
  );
}
