import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { isMacOSPlatform } from '../../platform.js';
import { SearchAddon } from '@xterm/addon-search';
import type { Terminal } from '@xterm/xterm';
import { MagnifyingGlassIcon as MagnifyingGlass } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { ArrowUpIcon as ArrowUp } from '@phosphor-icons/react/dist/csr/ArrowUp';
import { ArrowDownIcon as ArrowDown } from '@phosphor-icons/react/dist/csr/ArrowDown';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import './terminal.css';
import { Button } from '../../ui/Button.js';

/** 两个终端入口共用搜索状态，绑定和释放只针对现有 xterm 实例。 */
export function useTerminalSearch(activeId: string | null, visible: boolean, focusRequest = 0) {
  const [bindings, setBindings] = useState(new Map<string, { terminal: Terminal; addon: SearchAddon }>());
  const binding = activeId ? bindings.get(activeId) : undefined;
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState(true);

  /** 每个分屏只安装一次插件，非活动分屏完成加载时不会改变焦点。 */
  const bind = useCallback((id: string, terminal: Terminal): (() => void) => {
    const addon = new SearchAddon();
    terminal.loadAddon(addon);
    setBindings((current) => new Map(current).set(id, { terminal, addon }));
    return () => {
      addon.dispose();
      setBindings((current) => {
        if (current.get(id)?.addon !== addon) return current;
        const next = new Map(current);
        next.delete(id);
        return next;
      });
    };
  }, []);

  const focus = useCallback(() => {
    if (visible) binding?.terminal.focus();
  }, [binding, visible]);

  useEffect(() => {
    setOpen(false);
    setQuery('');
    setFound(true);
    focus();
  }, [focus, focusRequest]);

  /** 只清理由搜索生成的命中，不影响另一个分屏的文本选择。 */
  useEffect(() => {
    if (!open || !binding) return;
    return () => {
      if (binding.terminal.element?.isConnected) binding.addon.findNext('');
    };
  }, [open, binding]);

  const find = useCallback(
    (text: string, previous = true, incremental = false) => {
      if (!binding) return;
      setQuery(text);
      setFound(previous ? binding.addon.findPrevious(text, { incremental }) : binding.addon.findNext(text));
    },
    [binding],
  );

  const openSearch = useCallback(() => {
    if (!binding) return;
    const selection = binding.terminal.getSelection();
    if (!open && selection && !/[\r\n]/u.test(selection)) find(selection, true, true);
    else if (!open && query) find(query, true, true);
    setOpen(true);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [binding, find, open, query]);

  const closeSearch = useCallback(() => {
    binding?.addon.clearDecorations();
    binding?.terminal.clearSelection();
    setOpen(false);
    focus();
  }, [binding, focus]);

  /** 捕获终端范围内的查找与关闭按键，阻止其进入 xterm 输入处理。 */
  function onKeyDownCapture(event: KeyboardEvent<HTMLElement>): void {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    const shortcut = isMacOSPlatform() ? event.metaKey && !event.ctrlKey && !event.shiftKey : event.ctrlKey && !event.metaKey;
    if (shortcut && !event.altKey && event.key.toLowerCase() === 'f' && binding) {
      event.preventDefault();
      event.stopPropagation();
      openSearch();
    } else if (open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSearch();
    }
  }

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [open]);

  return { ready: Boolean(binding), focus, open, query, found, inputRef, bind, openSearch, closeSearch, find, onKeyDownCapture };
}

/** 工具栏入口始终可发现，查询只在用户打开时覆盖于终端顶部。 */
export function TerminalSearchButton(props: { search: ReturnType<typeof useTerminalSearch>; language: 'zh-CN' | 'en-US' }) {
  /** 中英文入口共用相同操作和无障碍状态。 */
  const label = props.language === 'zh-CN' ? '搜索终端内容' : 'Search terminal contents';
  return (
    <Button unstyled className="astra-terminal-action" type="button" data-icon-tooltip={label} aria-label={label} aria-expanded={props.search.open} disabled={!props.search.ready} onClick={props.search.openSearch}>
      <MagnifyingGlass aria-hidden="true" />
    </Button>
  );
}

/** 搜索栏不占终端网格高度，打开或关闭不会改变 PTY 尺寸。 */
export function TerminalSearchBar(props: { search: ReturnType<typeof useTerminalSearch>; language: 'zh-CN' | 'en-US' }) {
  /** 搜索控件和提示与界面语言一致。 */
  const zh = props.language === 'zh-CN';
  /** 共享控制器承载查询，终端面板仅提供布局和入口。 */
  const search = props.search;
  if (!search.open) return null;
  return (
    <div className="astra-terminal-search-bar" role="search" aria-label={zh ? '终端搜索' : 'Terminal search'}>
      <input
        ref={search.inputRef}
        type="search"
        aria-label={zh ? '搜索终端内容' : 'Search terminal contents'}
        placeholder={zh ? '搜索终端内容' : 'Search terminal contents'}
        value={search.query}
        onChange={(event) => search.find(event.currentTarget.value, true, true)}
        onKeyDown={(event) => {
          // 输入框内的前后查找不提交表单，也不把回车交给 Shell。
          if (event.nativeEvent.isComposing || event.key !== 'Enter') return;
          event.preventDefault();
          event.stopPropagation();
          search.find(search.query, !event.shiftKey);
        }}
      />
      {search.query && !search.found ? <span role="status">{zh ? '未找到' : 'No matches'}</span> : null}
      <Button unstyled type="button" aria-label={zh ? '上一个匹配' : 'Previous match'} data-icon-tooltip={zh ? '上一个匹配' : 'Previous match'} disabled={!search.query} onClick={() => search.find(search.query, true)}>
        <ArrowUp aria-hidden="true" />
      </Button>
      <Button unstyled type="button" aria-label={zh ? '下一个匹配' : 'Next match'} data-icon-tooltip={zh ? '下一个匹配' : 'Next match'} disabled={!search.query} onClick={() => search.find(search.query, false)}>
        <ArrowDown aria-hidden="true" />
      </Button>
      <Button unstyled type="button" aria-label={zh ? '关闭搜索' : 'Close search'} data-icon-tooltip={zh ? '关闭搜索' : 'Close search'} onClick={search.closeSearch}>
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
