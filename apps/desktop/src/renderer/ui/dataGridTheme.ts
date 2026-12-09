import { themeQuartz } from 'ag-grid-community';

/** 数据表共用 Astra 色板、字体和紧凑表头，业务视图可调整行高和网格线。 */
export const dataGridTheme = themeQuartz.withParams({
  backgroundColor: 'var(--astra-product-canvas)',
  dataBackgroundColor: 'var(--astra-product-canvas)',
  oddRowBackgroundColor: 'var(--astra-product-canvas)',
  foregroundColor: 'var(--astra-product-text)',
  headerBackgroundColor: 'var(--astra-card-background)',
  headerTextColor: 'var(--astra-product-muted)',
  borderColor: 'var(--astra-card-border)',
  accentColor: 'var(--astra-accent)',
  rowHoverColor: 'color-mix(in srgb, var(--astra-product-text) 3%, var(--astra-product-canvas))',
  fontFamily: 'inherit',
  fontSize: 12,
  headerFontSize: 11,
  rowHeight: 40,
  // 表格键盘焦点由各视图的局部样式提示。
  rangeSelectionBorderColor: 'transparent',
  headerHeight: 32,
  cellHorizontalPadding: 10,
  wrapperBorder: false,
  wrapperBorderRadius: 0,
  rowBorder: false,
  headerRowBorder: false,
  columnBorder: false,
  headerColumnResizeHandleColor: 'var(--astra-control-accent)',
});
