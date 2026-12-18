/** 一个公历日期在法定节假日体系中的标注类别。 */
export type ChineseHolidayKind = 'festival' | 'rest' | 'work' | 'none';

/** 节假日标注结果：kind 决定样式，text 决定展示文案。 */
export interface ChineseHolidayMark {
  kind: ChineseHolidayKind;
  /** 节日正日为节日名；假期其余日为「休」；调休上班日为「班」；无标注为空串。 */
  text: string;
}

/** 单年度的国务院放假安排。所有日期为 'YYYY-MM-DD' 字符串。 */
interface ChineseHolidayYear {
  /** 节日正日 -> 节日名称。 */
  festivals: Record<string, string>;
  /** 放假区间，含起止日；单日放假用 [同一天, 同一天] 表示。 */
  ranges: ReadonlyArray<readonly [string, string]>;
  /** 调休上班日。 */
  workdays: readonly string[];
}

/**
 * 历年放假安排。权威来源为国务院办公厅当年部分节假日安排通知：
 * - 2025：国办发明电（2024-11-12）
 * - 2026：国办发明电〔2025〕7号（2025-11-04）
 * - 2027：国办发明电〔2026〕10号（2026-11-05）
 *
 * 仅收录已发布通知的年份；新增年份须按当年通知补录。2027 年春节农历日期以通知为准
 * （除夕 02-05、初一 02-06），与 ICU 农历在腊月大小月上有一天差异。
 */
const holidayYears: Readonly<Record<number, ChineseHolidayYear>> = {
  2025: {
    festivals: {
      '2025-01-01': '元旦',
      '2025-01-28': '除夕',
      '2025-01-29': '春节',
      '2025-04-04': '清明',
      '2025-05-01': '劳动节',
      '2025-05-31': '端午',
      '2025-10-01': '国庆',
      '2025-10-06': '中秋',
    },
    ranges: [
      ['2025-01-01', '2025-01-01'],
      ['2025-01-28', '2025-02-04'],
      ['2025-04-04', '2025-04-06'],
      ['2025-05-01', '2025-05-05'],
      ['2025-05-31', '2025-06-02'],
      ['2025-10-01', '2025-10-08'],
    ],
    workdays: ['2025-01-26', '2025-02-08', '2025-04-27', '2025-09-28', '2025-10-11'],
  },
  2026: {
    festivals: {
      '2026-01-01': '元旦',
      '2026-02-16': '除夕',
      '2026-02-17': '春节',
      '2026-04-05': '清明',
      '2026-05-01': '劳动节',
      '2026-06-19': '端午',
      '2026-09-25': '中秋',
      '2026-10-01': '国庆',
    },
    ranges: [
      ['2026-01-01', '2026-01-03'],
      ['2026-02-15', '2026-02-23'],
      ['2026-04-04', '2026-04-06'],
      ['2026-05-01', '2026-05-05'],
      ['2026-06-19', '2026-06-21'],
      ['2026-09-25', '2026-09-27'],
      ['2026-10-01', '2026-10-07'],
    ],
    workdays: ['2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10'],
  },
  2027: {
    festivals: {
      '2027-01-01': '元旦',
      '2027-02-05': '除夕',
      '2027-02-06': '春节',
      '2027-04-05': '清明',
      '2027-05-01': '劳动节',
      '2027-06-09': '端午',
      '2027-09-15': '中秋',
      '2027-10-01': '国庆',
    },
    ranges: [
      ['2027-01-01', '2027-01-03'],
      ['2027-02-05', '2027-02-13'],
      ['2027-04-03', '2027-04-05'],
      ['2027-05-01', '2027-05-05'],
      ['2027-06-09', '2027-06-09'],
      ['2027-09-15', '2027-09-15'],
      ['2027-10-01', '2027-10-07'],
    ],
    workdays: ['2027-01-31', '2027-02-14', '2027-05-08', '2027-09-26', '2027-10-09'],
  },
};

/** 模块加载时把放假区间展开成日粒度集合，使查询统一为 O(1) 命中。 */
interface HolidayIndex {
  festivals: Map<string, string>;
  restDays: Set<string>;
  workdays: Set<string>;
}

/** 用 UTC 逐日推进，规避本地时区与夏令时对日期字符串的影响；单日区间自然得到一天。 */
function expandRange(start: string, end: string): string[] {
  const days: string[] = [];
  const last = new Date(`${end}T00:00:00Z`).getTime();
  for (let time = new Date(`${start}T00:00:00Z`).getTime(); time <= last; time += 86_400_000) {
    days.push(new Date(time).toISOString().slice(0, 10));
  }
  return days;
}

const holidayIndex = new Map<number, HolidayIndex>(
  Object.entries(holidayYears).map(([year, data]) => [
    Number(year),
    {
      festivals: new Map(Object.entries(data.festivals)),
      restDays: new Set(data.ranges.flatMap(([start, end]) => expandRange(start, end))),
      workdays: new Set(data.workdays),
    },
  ]),
);

const NO_HOLIDAY: ChineseHolidayMark = Object.freeze({ kind: 'none', text: '' });

/**
 * 查询公历日期的法定节假日标注，优先级为：节日正日 > 调休上班日 > 放假区间 > 无。
 * 未收录年份或未命中的日期返回 kind='none'，由调用方回退到农历。
 * 日期字段使用本地 getter，与日历组件的 dayKey() 和 new Date(y, m, d) 保持一致。
 */
export function queryChineseHoliday(date: Date): ChineseHolidayMark {
  const year = date.getFullYear();
  const index = holidayIndex.get(year);
  if (!index) return NO_HOLIDAY;
  const key = `${year}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const name = index.festivals.get(key);
  if (name) return { kind: 'festival', text: name };
  if (index.workdays.has(key)) return { kind: 'work', text: '班' };
  if (index.restDays.has(key)) return { kind: 'rest', text: '休' };
  return NO_HOLIDAY;
}
