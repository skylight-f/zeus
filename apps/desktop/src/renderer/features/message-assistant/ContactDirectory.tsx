import { useEffect, useRef, useState } from 'react';
import type { DingTalkContact, DingTalkDepartment, DingTalkDepartmentMember } from '@astra/shared';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { Button } from '../../ui/Button.js';
import { MessageAvatar } from './MessageAvatar.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';

type Props = {
  zh: boolean;
  client: MessageAssistantApiClient;
  profile: string;
  selected: DingTalkContact | null;
  onSelect(contact: DingTalkContact): void;
};

const rootDept: DingTalkDepartment = { deptId: '1', name: '' };

/** 钉钉通讯录浏览：好友列表与组织架构（部门逐层进入、直属成员）。 */
export function ContactDirectory({ zh, client, profile, selected, onSelect }: Props) {
  const [tab, setTab] = useState<'org' | 'friends'>('org');

  const [friends, setFriends] = useState<DingTalkContact[]>([]);
  const [friendCursor, setFriendCursor] = useState<string | undefined>();
  const [friendsLoaded, setFriendsLoaded] = useState(false);
  const [friendsLoading, setFriendsLoading] = useState(false);
  const [friendsMoreLoading, setFriendsMoreLoading] = useState(false);
  const [friendsError, setFriendsError] = useState(false);
  const [friendsAttempt, setFriendsAttempt] = useState(0);

  const [path, setPath] = useState<DingTalkDepartment[]>([rootDept]);
  const currentDept = path[path.length - 1] ?? rootDept;
  const [depts, setDepts] = useState<DingTalkDepartment[]>([]);
  const [members, setMembers] = useState<DingTalkDepartmentMember[]>([]);
  const [orgLoading, setOrgLoading] = useState(true);
  const [orgError, setOrgError] = useState(false);
  const [orgAttempt, setOrgAttempt] = useState(0);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolveError, setResolveError] = useState('');
  const resolveAbort = useRef<AbortController | null>(null);

  useEffect(() => () => resolveAbort.current?.abort(), []);

  useEffect(() => {
    if (tab !== 'friends' || friendsLoaded) return;
    const controller = new AbortController();
    setFriendsLoading(true);
    setFriendsError(false);
    client
      .listMessageContactFriends(profile, undefined, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        setFriends(page.items);
        setFriendCursor(page.nextCursor);
        setFriendsLoaded(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFriendsError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setFriendsLoading(false);
      });
    return () => controller.abort();
  }, [tab, friendsLoaded, friendsAttempt, client, profile]);

  useEffect(() => {
    const controller = new AbortController();
    setOrgLoading(true);
    setOrgError(false);
    setResolvingId(null);
    setResolveError('');
    Promise.all([client.listMessageDepartments(profile, currentDept.deptId, controller.signal), client.listMessageDepartmentMembers(profile, currentDept.deptId, controller.signal)])
      .then(([deptResult, memberResult]) => {
        if (controller.signal.aborted) return;
        setDepts(deptResult.items);
        setMembers(memberResult.items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setOrgError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setOrgLoading(false);
      });
    return () => controller.abort();
  }, [currentDept.deptId, orgAttempt, client, profile]);

  async function loadMoreFriends() {
    setFriendsMoreLoading(true);
    setFriendsError(false);
    try {
      const page = await client.listMessageContactFriends(profile, friendCursor, new AbortController().signal);
      setFriends((previous) => {
        const seen = new Set(previous.map((item) => item.openDingTalkId));
        return [...previous, ...page.items.filter((item) => !seen.has(item.openDingTalkId))];
      });
      setFriendCursor(page.nextCursor);
    } catch {
      setFriendsError(true);
    } finally {
      setFriendsMoreLoading(false);
    }
  }

  async function pickMember(member: DingTalkDepartmentMember) {
    resolveAbort.current?.abort();
    const controller = new AbortController();
    resolveAbort.current = controller;
    setResolveError('');
    setResolvingId(member.userId);
    try {
      const contact = await client.resolveMessageContact(profile, member.userId, member.name, controller.signal);
      if (controller.signal.aborted) return;
      if (!contact) {
        setResolveError(zh ? `未能匹配 ${member.name} 的钉钉发送身份，请清除搜索框后按姓名搜索选择。` : `Could not match a DingTalk send identity for ${member.name}. Search by name instead.`);
        return;
      }
      onSelect(contact);
    } catch {
      if (!controller.signal.aborted) setResolveError(zh ? '无法解析该联系人的钉钉发送身份，请稍后重试或按姓名搜索。' : 'Could not resolve this contact. Retry or search by name.');
    } finally {
      if (!controller.signal.aborted) setResolvingId(null);
    }
  }

  return (
    <div className="ma-directory">
      <div className="ma-segments" role="tablist" aria-label={zh ? '通讯录' : 'Directory'}>
        <Button unstyled type="button" role="tab" aria-selected={tab === 'org'} aria-pressed={tab === 'org'} onClick={() => setTab('org')}>
          {zh ? '组织架构' : 'Organization'}
        </Button>
        <Button unstyled type="button" role="tab" aria-selected={tab === 'friends'} aria-pressed={tab === 'friends'} onClick={() => setTab('friends')}>
          {zh ? '好友' : 'Friends'}
        </Button>
      </div>
      {tab === 'org' ? (
        <>
          <nav className="ma-directory-path" aria-label={zh ? '部门路径' : 'Department path'}>
            {path.map((dept, index) => {
              const last = index === path.length - 1;
              const label = index === 0 ? (zh ? '通讯录' : 'Directory') : dept.name;
              return (
                <span className="ma-directory-crumb" key={dept.deptId}>
                  {index > 0 && <CaretRightIcon size={12} aria-hidden="true" />}
                  {last ? (
                    <strong>{label}</strong>
                  ) : (
                    <Button
                      unstyled
                      type="button"
                      onClick={() => {
                        setResolveError('');
                        setPath(path.slice(0, index + 1));
                      }}
                    >
                      {label}
                    </Button>
                  )}
                </span>
              );
            })}
          </nav>
          <div className="ma-contact-list" role="listbox" aria-label={zh ? '部门与成员' : 'Departments and members'}>
            {orgLoading && <p className="ma-contact-empty">{zh ? '加载中…' : 'Loading…'}</p>}
            {orgError && (
              <p className="ma-contact-empty" role="alert">
                {zh ? '无法读取组织架构，请稍后重试。' : 'Could not load the directory.'}{' '}
                <Button size="compact" type="button" onClick={() => setOrgAttempt((value) => value + 1)}>
                  {zh ? '重试' : 'Retry'}
                </Button>
              </p>
            )}
            {!orgLoading && !orgError && (
              <>
                {depts.length > 0 && <small className="ma-directory-heading">{zh ? '下级部门' : 'Sub-departments'}</small>}
                {depts.map((dept) => (
                  <Button
                    unstyled
                    type="button"
                    role="option"
                    aria-selected={false}
                    key={dept.deptId}
                    className="ma-contact-item"
                    onClick={() => {
                      setResolveError('');
                      setPath([...path, dept]);
                    }}
                  >
                    <span className="ma-directory-mark">
                      <CaretRightIcon size={14} aria-hidden="true" />
                    </span>
                    <span className="ma-contact-meta">
                      <strong>{dept.name}</strong>
                      <small>{zh ? '部门' : 'Department'}</small>
                    </span>
                  </Button>
                ))}
                {members.length > 0 && <small className="ma-directory-heading">{zh ? '本部门成员' : 'Members'}</small>}
                {members.map((member) => (
                  <Button
                    unstyled
                    type="button"
                    role="option"
                    aria-selected={member.userId === selected?.userId}
                    data-selected={member.userId === selected?.userId ? 'true' : undefined}
                    key={member.userId}
                    className="ma-contact-item"
                    onClick={() => void pickMember(member)}
                  >
                    <MessageAvatar name={member.name} />
                    <span className="ma-contact-meta">
                      <strong>{member.name}</strong>
                      <small>{resolvingId === member.userId ? (zh ? '正在匹配钉钉发送身份…' : 'Resolving send identity…') : member.userId}</small>
                    </span>
                  </Button>
                ))}
                {!depts.length && !members.length && <p className="ma-contact-empty">{zh ? '该部门暂无可查看的下级部门或成员' : 'No sub-departments or members'}</p>}
              </>
            )}
          </div>
          {resolveError && (
            <p className="ma-hint" role="alert">
              {resolveError}
            </p>
          )}
        </>
      ) : (
        <>
          <div className="ma-contact-list" role="listbox" aria-label={zh ? '钉钉好友' : 'DingTalk friends'}>
            {friendsLoading && <p className="ma-contact-empty">{zh ? '加载中…' : 'Loading…'}</p>}
            {friendsError && !friends.length && (
              <p className="ma-contact-empty" role="alert">
                {zh ? '无法读取钉钉好友，请稍后重试。' : 'Could not load friends.'}{' '}
                <Button
                  size="compact"
                  type="button"
                  onClick={() => {
                    setFriendsError(false);
                    setFriendsAttempt((value) => value + 1);
                  }}
                >
                  {zh ? '重试' : 'Retry'}
                </Button>
              </p>
            )}
            {!friendsLoading && !friendsError && !friends.length && <p className="ma-contact-empty">{zh ? '暂无钉钉好友' : 'No friends'}</p>}
            {friends.map((friend) => (
              <Button
                unstyled
                type="button"
                role="option"
                aria-selected={selected?.openDingTalkId === friend.openDingTalkId}
                data-selected={selected?.openDingTalkId === friend.openDingTalkId ? 'true' : undefined}
                key={friend.openDingTalkId}
                className="ma-contact-item"
                onClick={() => onSelect(friend)}
              >
                <MessageAvatar name={friend.name} />
                <span className="ma-contact-meta">
                  <strong>{friend.name}</strong>
                  <small>{zh ? '钉钉好友' : 'Friend'}</small>
                </span>
              </Button>
            ))}
            {friendsError && friends.length > 0 && (
              <p className="ma-contact-empty" role="alert">
                {zh ? '加载更多好友失败，请重试。' : 'Could not load more friends.'}
              </p>
            )}
            {friendCursor && (
              <Button size="compact" type="button" busy={friendsMoreLoading} disabled={friendsMoreLoading} onClick={() => void loadMoreFriends()}>
                {friendsMoreLoading ? (zh ? '加载中…' : 'Loading…') : zh ? '加载更多' : 'Load more'}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
