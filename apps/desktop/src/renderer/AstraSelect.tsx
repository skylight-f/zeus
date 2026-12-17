import { useWindowDocument } from './ui/windowDocument.js';
import { createPortal } from 'react-dom';
import { PushPinIcon } from '@phosphor-icons/react/dist/csr/PushPin';
import { useMotionPresence } from './ui/useMotionPresence.js';

import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Button } from './ui/Button.js';

export interface AstraSelectOption<T extends string> {
  value: T;
  label: string;
  /** 身份类选项可提供头像，名称仍作为搜索与无障碍标签。 */
  icon?: ReactNode;
  /** 模型选中值与展开项显示同一个供应商图标。 */
  showIconInTrigger?: boolean;
  color?: string;
  disabled?: boolean;
  group?: string;
  searchText?: string;
  /** 选项的补充说明，独立于分组标题。 */
  description?: string;
}

/** 可选的本机置顶偏好；相同存储键的选择入口共用顺序。 */
export interface AstraSelectPinning {
  /** 持久化完整选项身份，不按显示名称合并。 */
  storageKey: string;
  /** 顶部分组标题。 */
  groupLabel: string;
  /** 置顶操作文案。 */
  pinLabel: string;
  /** 取消置顶操作文案。 */
  unpinLabel: string;
  /** 存储失败时的可见说明。 */
  saveErrorLabel: string;
}

export interface AstraSelectProps<T extends string> {
  ariaLabel: string;
  ariaDescribedBy?: string;
  value: T;
  selectedValues?: readonly T[];
  options: readonly AstraSelectOption<T>[];
  onChange: (value: T) => void;
  triggerLabel?: string;
  triggerIcon?: ReactNode;
  triggerClassName?: string;
  triggerTitle?: string;
  /** 显式功能提示优先于 triggerTitle，两种入口均使用统一延迟气泡。 */
  triggerTooltip?: string;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  hideSelectedLabel?: boolean;
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  searchPlaceholder?: string;
  emptyLabel?: string;
  searchable?: boolean;
  /** 远程搜索由调用方提供匹配结果，允许空列表打开。 */
  searchMaxLength?: number;
  onRemoteSearch?: (query: string) => void;
  popoverMinWidth?: number;
  /** 浮层横向限制在触发器最近匹配的面板内，未匹配时沿用窗口边界。 */
  popoverBoundarySelector?: string;
  /** 浮层箭头对齐触发器的起始、中部或末端交互区。 */
  popoverArrowAlignment?: 'start' | 'center' | 'end';
  /** 启用后使用包含选择与置顶按钮的对话框，避免在选项内嵌套按钮。 */
  pinning?: AstraSelectPinning;
  /** 弹层的局部外观，不影响同一选择器的其他使用位置。 */
  popoverClassName?: string;
  /** 列表之外的标题和操作区域，清除操作不应作为可选值。 */
  header?: ReactNode;
  /** 列表之外的独立操作区域，例如筛选结果的显示开关；函数形式可主动关闭浮层。 */
  footer?: ReactNode | ((close: () => void) => ReactNode);
  size: 'compact' | 'regular' | 'roomy';
  /** 临时入口挂载后直接展示选项。 */
  defaultOpen?: boolean;
  /** 通知临时入口浮层已关闭。 */
  onOpenChange?: (open: boolean) => void;
}

interface AstraSelectPopoverLayout {
  top: number;
  left: number;
  width: number;
  arrowLeft: number;
  placement: 'top' | 'bottom';
}

const tabbableSelector = ['a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])', 'textarea:not([disabled])', '[contenteditable="true"]', '[tabindex]:not([tabindex="-1"])'].join(',');

/** 焦点立即转交，关闭后不留下可回到旧菜单的延迟任务。 */
function focusElement(element: HTMLElement | undefined): void {
  if (!element || typeof window === 'undefined') return;
  element.focus({ preventScroll: true });
}

/** 本机偏好按字符串数组读取；损坏或不可访问的存储不影响模型选择。 */
function readPinnedValues(storageKey: string): string[] {
  try {
    /** 外部存储只接受非空字符串身份，并去除重复记录。 */
    const values: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(values) ? [...new Set(values.filter((value): value is string => typeof value === 'string' && value.length > 0))] : [];
  } catch {
    return [];
  }
}

function filterSelectOptions<T extends string>(options: readonly AstraSelectOption<T>[], query: string): readonly AstraSelectOption<T>[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return options;
  return options.filter((option) => `${option.group ?? ''} ${option.label} ${option.searchText ?? ''} ${option.value}`.toLocaleLowerCase().includes(normalizedQuery));
}

function parseCssPixel(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function measurePopoverContentWidth(popover: HTMLElement, maxWidth: number): number {
  const previousWidth = popover.style.width;
  const previousMinWidth = popover.style.minWidth;
  const previousMaxWidth = popover.style.maxWidth;
  const previousMeasuringState = popover.dataset.astraSelectMeasuring;
  const labelMeasurements: Array<{ option: HTMLElement; clone: HTMLElement }> = [];
  popover.dataset.astraSelectMeasuring = 'true';
  popover.style.width = 'max-content';
  popover.style.minWidth = '0px';
  popover.style.maxWidth = `${maxWidth}px`;

  try {
    for (const label of popover.querySelectorAll<HTMLElement>('.astra-select-option-label')) {
      const option = label.closest<HTMLElement>('.astra-select-option');
      if (!option) continue;
      const clone = label.cloneNode(true) as HTMLElement;
      clone.style.inlineSize = 'max-content';
      clone.style.maxInlineSize = 'none';
      clone.style.minInlineSize = 'max-content';
      clone.style.overflow = 'visible';
      clone.style.pointerEvents = 'none';
      clone.style.position = 'absolute';
      clone.style.textOverflow = 'clip';
      clone.style.visibility = 'hidden';
      clone.style.whiteSpace = 'nowrap';
      popover.appendChild(clone);
      labelMeasurements.push({ option, clone });
    }

    const popoverStyle = popover.ownerDocument.defaultView!.getComputedStyle(popover);
    const popoverHorizontalInset = parseCssPixel(popoverStyle.paddingInlineStart) + parseCssPixel(popoverStyle.paddingInlineEnd) + parseCssPixel(popoverStyle.borderInlineStartWidth) + parseCssPixel(popoverStyle.borderInlineEndWidth);
    const searchRow = popover.querySelector<HTMLElement>('.astra-select-search-row');
    const searchMeasure = popover.querySelector<HTMLElement>('.astra-select-search-width-measure');
    let searchRowWidth = 0;
    if (searchRow && searchMeasure) {
      const searchRowStyle = searchRow.ownerDocument.defaultView!.getComputedStyle(searchRow);
      const searchIcon = searchRow.querySelector<HTMLElement>('.astra-select-search-icon');
      const firstGridTrack = searchRowStyle.gridTemplateColumns.split(' ')[0];
      const searchIconWidth = Math.max(searchIcon?.getBoundingClientRect().width ?? 0, parseCssPixel(firstGridTrack));
      searchRowWidth = parseCssPixel(searchRowStyle.paddingInlineStart) + parseCssPixel(searchRowStyle.paddingInlineEnd) + searchIconWidth + parseCssPixel(searchRowStyle.columnGap) + searchMeasure.getBoundingClientRect().width;
    }
    let optionWidth = 0;
    for (const { option, clone } of labelMeasurements) {
      const optionStyle = option.ownerDocument.defaultView!.getComputedStyle(option);
      const hasColor = option.querySelector('.astra-select-option-color') !== null;
      const markerWidth = hasColor ? 10 : 0;
      // 标记可在文字前后展示，宽度不再依赖最后一列的位置。
      const checkWidth = Math.max(16, option.querySelector('.astra-select-option-check')?.getBoundingClientRect().width ?? 0);
      const gapCount = hasColor ? 2 : 1;
      /** 置顶按钮占据独立列，测量时为图钉和列间距预留空间。 */
      const pinWidth = option.parentElement?.classList.contains('astra-select-option-row') ? 32 : 0;
      const rowWidth =
        parseCssPixel(optionStyle.paddingInlineStart) + parseCssPixel(optionStyle.paddingInlineEnd) + markerWidth + checkWidth + parseCssPixel(optionStyle.columnGap) * gapCount + clone.getBoundingClientRect().width + pinWidth;
      optionWidth = Math.max(optionWidth, rowWidth);
    }
    const measuredWidth = popover.getBoundingClientRect().width;
    return Math.min(Math.max(measuredWidth, optionWidth + popoverHorizontalInset, searchRowWidth + popoverHorizontalInset), maxWidth);
  } finally {
    for (const { clone } of labelMeasurements) clone.remove();
    popover.style.width = previousWidth;
    popover.style.minWidth = previousMinWidth;
    popover.style.maxWidth = previousMaxWidth;
    if (previousMeasuringState === undefined) delete popover.dataset.astraSelectMeasuring;
    else popover.dataset.astraSelectMeasuring = previousMeasuringState;
  }
}

export function AstraSelect<T extends string>(props: AstraSelectProps<T>) {
  /** 下拉的定位、键盘和外部点击使用触发器所在系统窗口。 */
  const document = useWindowDocument();
  /** 业务桥接仍由原 Renderer 管理，这里仅使用目标窗口的 DOM 能力。 */
  const window = document.defaultView!;
  const generatedId = useId();
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const fallbackTriggerRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = props.triggerRef ?? fallbackTriggerRef;
  const searchRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef(new Map<T, HTMLButtonElement>());
  const popoverContentWidthRef = useRef(0);
  const enabledOptions = useMemo(() => props.options.filter((option) => !option.disabled), [props.options]);
  const selectedValues = useMemo(() => new Set(props.selectedValues), [props.selectedValues]);
  const multiple = props.selectedValues !== undefined;
  const searchable = props.searchable ?? (Boolean(props.onRemoteSearch) || props.options.length > 8);
  const selectedOption = props.options.find((option) => option.value === props.value);
  const triggerIcon = (selectedOption?.showIconInTrigger ? selectedOption.icon : undefined) ?? props.triggerIcon;
  const [open, setOpen] = useState(false);
  /** 下拉关闭立即结束交互，视觉内容在退出过渡结束后卸载。 */
  const { ref: popoverRef, present: popoverPresent } = useMotionPresence<HTMLSpanElement>(open);
  const [activeValue, setActiveValue] = useState<T>(props.value);
  const [query, setQuery] = useState('');
  /** 每次打开重新读取，其他模型入口的最新置顶立即可见。 */
  const [pinnedValues, setPinnedValues] = useState<string[]>([]);
  /** 只有持久化成功才更新置顶状态。 */
  const [pinSaveFailed, setPinSaveFailed] = useState(false);
  const [popoverLayout, setPopoverLayout] = useState<AstraSelectPopoverLayout | null>(null);
  /** 已不可用的身份只保留偏好，不重新插入当前可选目录。 */
  const pinnedOptions = useMemo(() => {
    if (!props.pinning) return [];
    /** 置顶只改变所属分组，组内沿用业务目录顺序，不按置顶时间重排。 */
    const pinned = new Set(pinnedValues);
    return props.options.filter((option) => !option.disabled && pinned.has(option.value));
  }, [pinnedValues, props.options, props.pinning]);
  /** 置顶项只出现一次，未置顶项沿用业务原有分组顺序。 */
  const orderedOptions = useMemo(() => [...pinnedOptions, ...props.options.filter((option) => !pinnedOptions.includes(option))], [pinnedOptions, props.options]);
  const visibleOptions = useMemo(() => (searchable && !props.onRemoteSearch ? filterSelectOptions(orderedOptions, query) : orderedOptions), [orderedOptions, query, searchable, props.onRemoteSearch]);
  const enabledVisibleOptions = useMemo(() => visibleOptions.filter((option) => !option.disabled), [visibleOptions]);
  const rootId = `astra-select-${generatedId}`;
  const listboxId = `${rootId}-listbox`;
  const activeOptionIndex = visibleOptions.findIndex((option) => option.value === activeValue);
  const activeOptionId = activeOptionIndex >= 0 ? `${listboxId}-option-${activeOptionIndex}` : undefined;
  const searchPlaceholder = props.searchPlaceholder ?? props.ariaLabel;
  const emptyLabel = props.emptyLabel ?? 'No matching options';

  const focusOption = (value: T) => focusElement(optionRefs.current.get(value));

  const focusAdjacentTabStop = (direction: 1 | -1): boolean => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return false;
    const tabbableElements = Array.from(trigger.ownerDocument.querySelectorAll<HTMLElement>(tabbableSelector)).filter((element) => {
      if (popoverRef.current?.contains(element) || element.hidden || element.closest('[inert], [aria-hidden="true"]')) return false;
      const style = window.getComputedStyle(element);
      return element.checkVisibility() && style.display !== 'none' && style.visibility !== 'hidden' && element.getAttribute('aria-disabled') !== 'true';
    });
    const triggerIndex = tabbableElements.indexOf(trigger);
    const nextElement = triggerIndex >= 0 ? tabbableElements[triggerIndex + direction] : undefined;
    if (!nextElement) return false;
    focusElement(nextElement);
    return true;
  };

  const syncPopoverLayout = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return;
    const triggerRect = trigger.getBoundingClientRect();
    const viewportPadding = 8;
    const popoverGap = 6;
    /** 所属面板的边界避免菜单越过分栏，触发相邻原生网页整体隐藏。 */
    const boundaryRect = props.popoverBoundarySelector ? trigger.closest(props.popoverBoundarySelector)?.getBoundingClientRect() : undefined;
    /** 左侧留白同时受窗口和所属面板约束，单位为 CSS 像素。 */
    const minLeft = Math.max(0, boundaryRect?.left ?? 0) + viewportPadding;
    /** 右侧留白同时受窗口和所属面板约束，单位为 CSS 像素。 */
    const maxRight = Math.min(window.innerWidth, boundaryRect?.right ?? window.innerWidth) - viewportPadding;
    /** 模型长名称截断显示，避免单个长名称把菜单撑成横跨页面的大面板。 */
    const maxWidth = Math.max(0, Math.min(maxRight - minLeft, props.pinning ? 360 : Number.POSITIVE_INFINITY));
    if (popoverRef.current) {
      popoverContentWidthRef.current = Math.max(popoverContentWidthRef.current, measurePopoverContentWidth(popoverRef.current, maxWidth));
    }
    const width = Math.min(Math.max(triggerRect.width, props.popoverMinWidth ?? 0, popoverContentWidthRef.current), maxWidth);
    const left = Math.min(Math.max(triggerRect.left, minLeft), Math.max(minLeft, maxRight - width));
    const triggerInset = Math.min(14, triggerRect.width / 2);
    const arrowAnchor = props.popoverArrowAlignment === 'start' ? triggerRect.left + triggerInset : props.popoverArrowAlignment === 'end' ? triggerRect.right - triggerInset : triggerRect.left + triggerRect.width / 2;
    /** 旋转方块以左上角定位，减去半边长后再限制在浮层圆角以内。 */
    const arrowLeft = Math.min(Math.max(arrowAnchor - left - 4, 12), Math.max(12, width - 20));
    const popoverHeight = popoverRef.current?.offsetHeight ?? 0;
    const bottomTop = triggerRect.bottom + popoverGap;
    const availableBottomHeight = Math.max(0, window.innerHeight - bottomTop - viewportPadding);
    const placement = popoverHeight > 0 && popoverHeight > availableBottomHeight ? 'top' : 'bottom';
    const top = Math.max(viewportPadding, placement === 'top' ? triggerRect.top - popoverGap - popoverHeight : bottomTop);
    const nextLayout: AstraSelectPopoverLayout = {
      top,
      left,
      width,
      arrowLeft,
      placement,
    };
    setPopoverLayout((currentLayout) => {
      if (currentLayout?.top === nextLayout.top && currentLayout.left === nextLayout.left && currentLayout.width === nextLayout.width && currentLayout.arrowLeft === nextLayout.arrowLeft && currentLayout.placement === nextLayout.placement) {
        return currentLayout;
      }
      return nextLayout;
    });
  }, [props.popoverArrowAlignment, props.popoverBoundarySelector, props.popoverMinWidth, props.pinning]);

  const closeListbox = (restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) focusElement(triggerRef.current ?? undefined);
    props.onOpenChange?.(false);
  };

  const openListbox = (nextActiveValue = props.value) => {
    if (props.disabled || (!props.onRemoteSearch && enabledOptions.length === 0)) return;
    const resolvedActiveValue = enabledOptions.some((option) => option.value === nextActiveValue) ? nextActiveValue : (enabledOptions[0]?.value ?? props.value);
    setQuery('');
    props.onRemoteSearch?.('');
    if (props.pinning) setPinnedValues(readPinnedValues(props.pinning.storageKey));
    setPinSaveFailed(false);
    setActiveValue(resolvedActiveValue);
    popoverContentWidthRef.current = 0;
    setPopoverLayout(null);
    setOpen(true);
    props.onOpenChange?.(true);
    // 长列表优先聚焦搜索；任务工具栏这类短列表直接聚焦选项，避免顶部搜索灰区抢占视觉。
    focusElement(searchable ? (searchRef.current ?? undefined) : (optionRefs.current.get(resolvedActiveValue) ?? undefined));
  };

  /** 等触发器挂载后再打开，浮层直接进入所属应用容器。 */
  useEffect(() => {
    if (props.defaultOpen) openListbox();
  }, []);

  const selectOption = (value: T) => {
    props.onChange(value);
    setActiveValue(value);
    if (!multiple) closeListbox();
  };

  /** 置顶只保存显示偏好，不触发模型切换，也不关闭浮层。 */
  const togglePin = (option: AstraSelectOption<T>, button: HTMLButtonElement) => {
    if (!props.pinning || !option.value || option.disabled) return;
    /** 写入前读取最新偏好，保留其他入口或项目中暂不可见的置顶。 */
    const current = readPinnedValues(props.pinning.storageKey);
    /** 新置顶排在末尾，已有置顶的相对顺序保持稳定。 */
    const next = current.includes(option.value) ? current.filter((value) => value !== option.value) : [...current, option.value];
    try {
      window.localStorage.setItem(props.pinning.storageKey, JSON.stringify(next));
      setPinnedValues(next);
      setPinSaveFailed(false);
      window.requestAnimationFrame(() => {
        button.focus({ preventScroll: true });
        // 新置顶先展示顶部分组；大量置顶时仍确保当前图钉处于可见区域。
        if (next.includes(option.value)) popoverRef.current?.querySelector('.astra-select-listbox')?.scrollTo({ top: 0 });
        button.scrollIntoView({ block: 'nearest' });
      });
    } catch {
      setPinSaveFailed(true);
    }
  };

  /** 顶部操作、选项、置顶与底部开关共用 Tab 顺序；离开边界时回到原页面。 */
  const handlePopoverKeyDown = (event: ReactKeyboardEvent<HTMLSpanElement>) => {
    if ((!props.pinning && !props.header && !props.footer) || event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeListbox();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      /** 普通列表保留单焦点导航，置顶对话框保留每个可用按钮的停靠点。 */
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(tabbableSelector)).filter((element) => element.tabIndex >= 0 && !element.matches(':disabled, [aria-disabled="true"]') && element.checkVisibility());
      /** 当前焦点可能落在控件内部，按所属控件计算前后顺序。 */
      const index = controls.findIndex((element) => element.contains(event.target as Node));
      /** 移动方向沿用浏览器的 Tab 与 Shift+Tab 约定。 */
      const direction = event.shiftKey ? -1 : 1;
      /** 到达边界才关闭，列表与独立操作之间可以连续切换。 */
      const next = index >= 0 ? controls[index + direction] : undefined;
      if (next) focusElement(next);
      else {
        closeListbox(false);
        if (!focusAdjacentTabStop(direction)) focusElement(triggerRef.current ?? undefined);
      }
    }
  };

  const moveActiveOption = (direction: 1 | -1 | 'first' | 'last') => {
    if (enabledVisibleOptions.length === 0) return;
    const currentIndex = enabledVisibleOptions.findIndex((option) => option.value === activeValue);
    const nextIndex = direction === 'first' ? 0 : direction === 'last' ? enabledVisibleOptions.length - 1 : Math.min(Math.max(currentIndex + direction, 0), enabledVisibleOptions.length - 1);
    const nextValue = enabledVisibleOptions[nextIndex]?.value;
    if (nextValue === undefined) return;
    setActiveValue(nextValue);
    focusOption(nextValue);
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeListbox();
    } else if (open && event.key === 'Tab') {
      event.preventDefault();
      closeListbox(false);
      if (!focusAdjacentTabStop(event.shiftKey ? -1 : 1)) focusElement(triggerRef.current ?? undefined);
    } else if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openListbox(props.value);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      openListbox(enabledOptions.at(-1)?.value ?? props.value);
    }
  };

  const handleOptionKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, option: AstraSelectOption<T>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeListbox();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveActiveOption(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveActiveOption(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      moveActiveOption('first');
    } else if (event.key === 'End') {
      event.preventDefault();
      moveActiveOption('last');
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!option.disabled) selectOption(option.value);
    } else if (event.key === 'Tab' && !props.pinning && !props.header && !props.footer) {
      event.preventDefault();
      closeListbox(false);
      if (!focusAdjacentTabStop(event.shiftKey ? -1 : 1)) focusElement(triggerRef.current ?? undefined);
    }
  };

  const handleSearchChange = (value: string) => {
    setQuery(value);
    if (props.onRemoteSearch) {
      props.onRemoteSearch(value);
      return;
    }
    const nextVisibleOptions = filterSelectOptions(orderedOptions, value).filter((option) => !option.disabled);
    const selectedVisibleOption = nextVisibleOptions.find((option) => option.value === props.value);
    setActiveValue(selectedVisibleOption?.value ?? nextVisibleOptions[0]?.value ?? props.value);
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeListbox();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      const nextValue = enabledVisibleOptions.find((option) => option.value === activeValue)?.value ?? enabledVisibleOptions[0]?.value;
      if (nextValue !== undefined) {
        setActiveValue(nextValue);
        focusOption(nextValue);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const nextValue = enabledVisibleOptions.at(-1)?.value;
      if (nextValue !== undefined) {
        setActiveValue(nextValue);
        focusOption(nextValue);
      }
    } else if (event.key === 'Enter') {
      const activeOption = enabledVisibleOptions.find((option) => option.value === activeValue);
      if (activeOption && query.trim()) {
        event.preventDefault();
        selectOption(activeOption.value);
      }
    } else if (event.key === 'Tab' && !props.pinning && !props.header && !props.footer) {
      event.preventDefault();
      closeListbox(false);
      if (!focusAdjacentTabStop(event.shiftKey ? -1 : 1)) focusElement(triggerRef.current ?? undefined);
    }
  };

  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsidePointerDown = (event: PointerEvent) => {
      if (event.target && (rootRef.current?.contains(event.target as Node) || popoverRef.current?.contains(event.target as Node))) return;
      closeListbox(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePointerDown, true);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointerDown, true);
  }, [open]);

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    syncPopoverLayout();
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncPopoverLayout);
    if (triggerRef.current) resizeObserver?.observe(triggerRef.current);
    if (popoverRef.current) resizeObserver?.observe(popoverRef.current);
    /** 拖动分栏时触发器宽度可以不变，仍需随所属面板重新定位。 */
    const boundary = props.popoverBoundarySelector ? triggerRef.current?.closest(props.popoverBoundarySelector) : null;
    if (boundary) resizeObserver?.observe(boundary);
    window.addEventListener('resize', syncPopoverLayout);
    document.addEventListener('scroll', syncPopoverLayout, true);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncPopoverLayout);
      document.removeEventListener('scroll', syncPopoverLayout, true);
    };
  }, [open, props.popoverBoundarySelector, searchPlaceholder, searchable, syncPopoverLayout, visibleOptions]);

  // 打开时优先聚焦搜索框或头部输入入口；方向键移动后不能把焦点抢回搜索框。
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    // 选项已挂载即可聚焦，避免旧帧在关闭后把焦点带回退出中的菜单。
    focusElement(searchable ? (searchRef.current ?? undefined) : (popoverRef.current?.querySelector<HTMLInputElement>('.astra-select-header input') ?? optionRefs.current.get(activeValue) ?? undefined));
  }, [open, searchable]);
  useEffect(() => {
    setActiveValue(props.value);
  }, [props.value]);

  useEffect(() => {
    if (!open) return;
    if (enabledVisibleOptions.some((option) => option.value === activeValue)) return;
    setActiveValue(enabledVisibleOptions[0]?.value ?? props.value);
  }, [activeValue, enabledVisibleOptions, open, props.value]);

  // 原生顶层面板中的选择菜单需留在面板内，避免被遮挡或点击时触发外层关闭。
  const portalHost = typeof document === 'undefined' ? null : (rootRef.current?.closest('[data-astra-select-host], .macos-ai-app') ?? document.body);
  const popover = popoverPresent ? (
    <span className={portalHost === document.body ? 'macos-ai-app astra-select-portal-root' : 'astra-select-portal-root'} data-astra-primitive="select-popover" data-control-size={props.size} inert={!open} aria-hidden={!open}>
      <span
        ref={popoverRef}
        id={props.pinning ? `${rootId}-dialog` : undefined}
        role={props.pinning ? 'dialog' : undefined}
        aria-label={props.pinning ? props.ariaLabel : undefined}
        className={`astra-select-popover${props.popoverClassName ? ` ${props.popoverClassName}` : ''}`}
        data-pinnable={props.pinning ? 'true' : undefined}
        onKeyDown={handlePopoverKeyDown}
        data-motion-surface="popover"
        data-motion-state={open ? 'open' : 'closing'}
        data-astra-select-placement={popoverLayout?.placement ?? 'bottom'}
        style={
          popoverLayout
            ? ({
                top: popoverLayout.top,
                left: popoverLayout.left,
                width: popoverLayout.width,
                '--astra-select-arrow-left': `${popoverLayout.arrowLeft}px`,
              } as CSSProperties)
            : { visibility: 'hidden' }
        }
      >
        {props.header ? <span className="astra-select-header">{props.header}</span> : null}
        {searchable ? (
          <span className="astra-select-search-row">
            <span className="astra-select-search-icon" aria-hidden="true" />
            <input
              ref={searchRef}
              className="astra-select-search-input"
              type="search"
              aria-label={searchPlaceholder}
              maxLength={props.searchMaxLength}
              aria-controls={listboxId}
              placeholder={searchPlaceholder}
              value={query}
              onChange={(event) => handleSearchChange(event.currentTarget.value)}
              onKeyDown={handleSearchKeyDown}
            />
            <span className="astra-select-search-width-measure" aria-hidden="true">
              {searchPlaceholder}
            </span>
          </span>
        ) : null}
        {pinSaveFailed ? (
          <span className="astra-select-empty" role="alert">
            {props.pinning?.saveErrorLabel}
          </span>
        ) : null}
        <span id={listboxId} className="astra-select-listbox" role={props.pinning ? 'list' : 'listbox'} aria-label={props.ariaLabel} aria-multiselectable={(!props.pinning && multiple) || undefined}>
          {visibleOptions.length > 0 ? (
            visibleOptions.map((option, index) => {
              const selected = multiple ? selectedValues.has(option.value) : option.value === props.value;
              /** 置顶区与供应商区分开判断，避免名称碰巧相同时合并标题。 */
              const pinned = pinnedOptions.includes(option);
              /** 置顶区也按来源分组，同名模型无需逐行重复标注供应商。 */
              const group = pinned ? [props.pinning?.groupLabel, option.group].filter(Boolean).join(' · ') : option.group;
              /** 操作文案包含来源，读屏与悬停均能区分同名模型。 */
              const optionLabel = `${option.description ?? option.group ?? ''} ${option.label}`.trim();
              return (
                <Fragment key={option.value}>
                  {group && (index === 0 || pinned !== pinnedOptions.includes(visibleOptions[index - 1]!) || visibleOptions[index - 1]?.group !== option.group) ? (
                    <span className="astra-select-option-group" role="presentation">
                      {pinned ? <PushPinIcon size={12} weight="fill" aria-hidden="true" /> : null}
                      {group}
                    </span>
                  ) : null}
                  <span className={props.pinning ? 'astra-select-option-row' : undefined} role={props.pinning ? 'listitem' : 'presentation'}>
                    <Button
                      unstyled
                      ref={(element) => {
                        if (element) optionRefs.current.set(option.value, element);
                        else optionRefs.current.delete(option.value);
                      }}
                      id={`${listboxId}-option-${index}`}
                      type="button"
                      className="astra-select-option"
                      role={props.pinning ? undefined : 'option'}
                      aria-label={optionLabel}
                      aria-selected={props.pinning ? undefined : selected}
                      aria-pressed={props.pinning ? selected : undefined}
                      data-selected={selected}
                      tabIndex={open && (props.pinning || option.value === activeValue) ? 0 : -1}
                      disabled={option.disabled}
                      data-value={option.value}
                      data-icon-tooltip={optionLabel}
                      data-icon-tooltip-provider={option.showIconInTrigger || undefined}
                      onFocus={() => setActiveValue(option.value)}
                      onClick={() => selectOption(option.value)}
                      onKeyDown={(event) => handleOptionKeyDown(event, option)}
                    >
                      {option.icon ? (
                        <span className="astra-select-option-icon" aria-hidden="true">
                          {option.icon}
                        </span>
                      ) : null}
                      {option.color ? <span className="astra-select-option-color" style={{ backgroundColor: option.color }} aria-hidden="true" /> : null}
                      <span className="astra-select-option-label">
                        {option.label}
                        {option.description ? <small className="astra-select-option-description">{option.description}</small> : null}
                      </span>
                      <span className="astra-select-option-check" aria-hidden="true">
                        {selected ? '✓' : ''}
                      </span>
                    </Button>
                    {props.pinning && option.value && !option.disabled ? (
                      <Button
                        unstyled
                        type="button"
                        className="astra-select-pin"
                        aria-label={`${pinned ? props.pinning.unpinLabel : props.pinning.pinLabel} ${optionLabel}`}
                        data-icon-tooltip={`${pinned ? props.pinning.unpinLabel : props.pinning.pinLabel} ${optionLabel}`}
                        data-icon-tooltip-provider={option.showIconInTrigger ? 'parent' : undefined}
                        aria-pressed={pinned}
                        onClick={(event) => togglePin(option, event.currentTarget)}
                      >
                        <PushPinIcon size={15} weight={pinned ? 'fill' : 'regular'} aria-hidden="true" />
                      </Button>
                    ) : null}
                  </span>
                </Fragment>
              );
            })
          ) : (
            <span className="astra-select-empty" role="status">
              {emptyLabel}
            </span>
          )}
        </span>
        {props.footer ? <span className="astra-select-footer">{typeof props.footer === 'function' ? props.footer(() => closeListbox(false)) : props.footer}</span> : null}
      </span>
    </span>
  ) : null;

  return (
    <span
      className={props.className ? `astra-select ${props.className}` : 'astra-select'}
      data-astra-primitive="select"
      data-astra-select-placement={open ? (popoverLayout?.placement ?? 'bottom') : 'bottom'}
      data-control-size={props.size}
      data-open={open || undefined}
      data-value={props.value}
      data-icon-only={props.hideSelectedLabel || undefined}
      style={props.style}
      ref={rootRef}
    >
      {/* 触发器只保留在业务布局中；popover 通过 portal 提升到应用壳层，禁止扩大表单滚动区域。 */}
      <Button
        unstyled
        ref={triggerRef}
        type="button"
        className={props.triggerClassName ? `astra-select-trigger ${props.triggerClassName}` : 'astra-select-trigger'}
        role={props.pinning ? undefined : 'combobox'}
        aria-label={props.ariaLabel}
        aria-describedby={props.ariaDescribedBy}
        aria-haspopup={props.pinning ? 'dialog' : 'listbox'}
        aria-expanded={open}
        aria-controls={props.pinning ? `${rootId}-dialog` : listboxId}
        aria-activedescendant={open && !props.pinning ? activeOptionId : undefined}
        data-icon-tooltip={props.triggerTooltip || props.triggerTitle}
        data-icon-tooltip-provider={selectedOption?.showIconInTrigger || undefined}
        disabled={props.disabled}
        onClick={() => (open ? closeListbox(false) : openListbox(props.value))}
        onKeyDown={handleTriggerKeyDown}
      >
        {triggerIcon ? (
          <span className="astra-select-trigger-icon" aria-hidden="true">
            {triggerIcon}
          </span>
        ) : null}
        {selectedOption?.color ? <span className="astra-select-value-color" style={{ backgroundColor: selectedOption.color }} aria-hidden="true" /> : null}
        {props.hideSelectedLabel ? null : <span className="astra-select-value">{props.triggerLabel ?? selectedOption?.label ?? props.value}</span>}
        <span className="astra-select-chevron" aria-hidden="true" />
      </Button>
      {popover && portalHost ? createPortal(popover, portalHost) : popover}
    </span>
  );
}
