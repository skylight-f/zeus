import { useEffect, useRef, useState } from 'react';
import type { DingTalkContact, DingTalkDepartment, DingTalkDepartmentMember } from '@astra/shared';
import { Tree, type TreeDataNode } from '@skylight-f/tl-design';
import { Button } from '../../ui/Button.js';
import { TLDesignScope } from '../../ui/TLDesignScope.js';
import type { AppShellSettings } from '../settings/settingsContracts.js';
import { MessageAvatar } from './MessageAvatar.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';

type Props = {
  zh: boolean;
  client: MessageAssistantApiClient;
  profile: string;
  appearance: AppShellSettings['appearance'];
  selected: DingTalkContact | null;
  onSelect(contact: DingTalkContact): void;
};

type DeptNode = {
  key: string;
  title: string;
  kind: 'dept' | 'member';
  checkable?: boolean;
  isLeaf?: boolean;
  children?: DeptNode[];
  member?: DingTalkDepartmentMember;
};

const rootDept: DingTalkDepartment = { deptId: '1', name: '' };
const memberKey = (deptId: string, userId: string) => `member:${deptId}:${userId}`;

function rootNode(zh: boolean): DeptNode {
  return { key: rootDept.deptId, title: zh ? '通讯录' : 'Directory', kind: 'dept', checkable: false, isLeaf: false };
}

function toDeptNodes(items: DingTalkDepartment[]): DeptNode[] {
  return items.map((dept) => ({ key: dept.deptId, title: dept.name, kind: 'dept', checkable: false, isLeaf: false }));
}

function toMemberNode(deptId: string, member: DingTalkDepartmentMember): DeptNode {
  return { key: memberKey(deptId, member.userId), title: member.name, kind: 'member', member, isLeaf: true };
}

/** 在已加载的部门树中定位节点并更新，保持未变化的分支引用不变。 */
function patchDeptNode(list: DeptNode[], key: string, patch: (node: DeptNode) => DeptNode): DeptNode[] {
  let changed = false;
  const next = list.map((node) => {
    if (node.key === key) {
      changed = true;
      return patch(node);
    }
    if (!node.children) return node;
    const children = patchDeptNode(node.children, key, patch);
    if (children === node.children) return node;
    changed = true;
    return { ...node, children };
  });
  return changed ? next : list;
}

/** 钉钉通讯录浏览：好友列表与组织架构（部门树与可勾选的部门成员）。 */
export function ContactDirectory({ zh, client, profile, appearance, selected, onSelect }: Props) {
  const [tab, setTab] = useState<'org' | 'friends'>('org');

  const [friends, setFriends] = useState<DingTalkContact[]>([]);
  const [friendCursor, setFriendCursor] = useState<string | undefined>();
  const [friendsLoaded, setFriendsLoaded] = useState(false);
  const [friendsLoading, setFriendsLoading] = useState(false);
  const [friendsMoreLoading, setFriendsMoreLoading] = useState(false);
  const [friendsError, setFriendsError] = useState(false);
  const [friendsAttempt, setFriendsAttempt] = useState(0);

  const [deptTree, setDeptTree] = useState<DeptNode[]>([]);
  const [expandedKeys, setExpandedKeys] = useState<string[]>([]);
  const [selectedDeptKey, setSelectedDeptKey] = useState<string | null>(null);
  const [deptLoading, setDeptLoading] = useState(true);
  const [deptError, setDeptError] = useState<{ deptId: string; root?: boolean } | null>(null);
  const [deptAttempt, setDeptAttempt] = useState(0);
  const loadedDepts = useRef(new Set<string>());
  const deptLoads = useRef(new Set<AbortController>());
  const [resolving, setResolving] = useState<{ key: string; userId: string } | null>(null);
  const [checkedMember, setCheckedMember] = useState<{ key: string; userId: string } | null>(null);
  const [resolveError, setResolveError] = useState('');
  const resolveAbort = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      resolveAbort.current?.abort();
      for (const controller of deptLoads.current) controller.abort();
    },
    [],
  );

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
    setDeptLoading(true);
    setDeptError(null);
    Promise.all([client.listMessageDepartments(profile, rootDept.deptId, controller.signal), client.listMessageDepartmentMembers(profile, rootDept.deptId, controller.signal)])
      .then(([deptResult, memberResult]) => {
        if (controller.signal.aborted) return;
        loadedDepts.current.add(rootDept.deptId);
        const children = [...toDeptNodes(deptResult.items), ...memberResult.items.map((member) => toMemberNode(rootDept.deptId, member))];
        setDeptTree([{ ...rootNode(zh), isLeaf: children.length === 0, children }]);
        setExpandedKeys([rootDept.deptId]);
      })
      .catch(() => {
        if (!controller.signal.aborted) setDeptError({ deptId: rootDept.deptId, root: true });
      })
      .finally(() => {
        if (!controller.signal.aborted) setDeptLoading(false);
      });
    return () => controller.abort();
  }, [deptAttempt, client, profile, zh]);

  async function fetchDeptChildren(deptId: string): Promise<void> {
    if (loadedDepts.current.has(deptId)) return;
    const controller = new AbortController();
    deptLoads.current.add(controller);
    try {
      const [deptResult, memberResult] = await Promise.all([client.listMessageDepartments(profile, deptId, controller.signal), client.listMessageDepartmentMembers(profile, deptId, controller.signal)]);
      if (controller.signal.aborted) return;
      loadedDepts.current.add(deptId);
      const children = [...toDeptNodes(deptResult.items), ...memberResult.items.map((member) => toMemberNode(deptId, member))];
      setDeptTree((previous) => patchDeptNode(previous, deptId, (node) => ({ ...node, children, isLeaf: children.length === 0 })));
      setDeptError(null);
    } catch (error) {
      if (controller.signal.aborted) return;
      setDeptError({ deptId });
      setExpandedKeys((previous) => previous.filter((key) => key !== deptId));
      throw error;
    } finally {
      deptLoads.current.delete(controller);
    }
  }

  async function retryDeptLoad() {
    if (!deptError) return;
    const { deptId, root } = deptError;
    setDeptError(null);
    if (root) {
      setDeptAttempt((value) => value + 1);
      return;
    }
    try {
      await fetchDeptChildren(deptId);
      setExpandedKeys((previous) => (previous.includes(deptId) ? previous : [...previous, deptId]));
    } catch {
      // fetchDeptChildren 已记录失败状态，保留错误提示供再次重试。
    }
  }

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

  async function pickMember(member: DingTalkDepartmentMember, nodeKey: string) {
    resolveAbort.current?.abort();
    const controller = new AbortController();
    resolveAbort.current = controller;
    setResolveError('');
    setResolving({ key: nodeKey, userId: member.userId });
    try {
      const contact = await client.resolveMessageContact(profile, member.userId, member.name, controller.signal);
      if (controller.signal.aborted) return;
      if (!contact) {
        setResolveError(zh ? `未能匹配 ${member.name} 的钉钉发送身份，请清除搜索框后按姓名搜索选择。` : `Could not match a DingTalk send identity for ${member.name}. Search by name instead.`);
        return;
      }
      setCheckedMember({ key: nodeKey, userId: member.userId });
      onSelect(contact);
    } catch {
      if (!controller.signal.aborted) setResolveError(zh ? '无法解析该联系人的钉钉发送身份，请稍后重试或按姓名搜索。' : 'Could not resolve this contact. Retry or search by name.');
    } finally {
      if (!controller.signal.aborted) setResolving(null);
    }
  }

  const checkedKeys = resolving ? [resolving.key] : checkedMember && selected?.userId === checkedMember.userId ? [checkedMember.key] : [];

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
          <div className="ma-directory-tree" aria-label={zh ? '部门' : 'Departments'}>
            {deptLoading && <p className="ma-contact-empty">{zh ? '加载中…' : 'Loading…'}</p>}
            {!deptLoading && deptError?.root && (
              <p className="ma-contact-empty" role="alert">
                {zh ? '无法读取组织架构，请稍后重试。' : 'Could not load the directory.'}{' '}
                <Button size="compact" type="button" onClick={retryDeptLoad}>
                  {zh ? '重试' : 'Retry'}
                </Button>
              </p>
            )}
            {!deptLoading && !deptError?.root && (
              <TLDesignScope appearance={appearance}>
                <Tree
                  className="ma-department-tree"
                  blockNode
                  checkable
                  checkStrictly
                  virtual={false}
                  treeData={deptTree as TreeDataNode[]}
                  expandedKeys={expandedKeys}
                  onExpand={(keys) => setExpandedKeys(keys.map(String))}
                  selectedKeys={selectedDeptKey ? [selectedDeptKey] : []}
                  checkedKeys={checkedKeys}
                  titleRender={(node) => {
                    const item = node as unknown as DeptNode;
                    if (item.kind !== 'member' || !item.member) return item.title ?? '';
                    const member = item.member;
                    const busy = resolving?.key === item.key;
                    return (
                      <span className="ma-tree-member">
                        <MessageAvatar name={member.name} size="sm" />
                        <strong>{member.name}</strong>
                        <small>{busy ? (zh ? '正在匹配钉钉发送身份…' : 'Resolving send identity…') : member.userId}</small>
                      </span>
                    );
                  }}
                  onSelect={(keys, info) => {
                    const item = info.node as unknown as DeptNode;
                    if (item.kind === 'member') {
                      if (item.member) void pickMember(item.member, item.key);
                      return;
                    }
                    if (!info.selected) return;
                    const key = String(keys[0] ?? item.key);
                    setSelectedDeptKey(key);
                    setResolveError('');
                  }}
                  onCheck={(_, info) => {
                    const item = info.node as unknown as DeptNode;
                    if (!info.checked || item.kind !== 'member' || !item.member) return;
                    void pickMember(item.member, item.key);
                  }}
                  loadData={(node) => fetchDeptChildren(String(node.key))}
                />
              </TLDesignScope>
            )}
          </div>
          {deptError && !deptError.root && (
            <p className="ma-hint" role="alert">
              {zh ? '无法读取下级部门，请稍后重试。' : 'Could not load sub-departments.'}{' '}
              <Button size="compact" type="button" onClick={retryDeptLoad}>
                {zh ? '重试' : 'Retry'}
              </Button>
            </p>
          )}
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
