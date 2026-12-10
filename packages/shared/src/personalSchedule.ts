/** 日程看板的状态由用户在本机维护。 */
export const personalScheduleStages = ['todo', 'doing', 'done'] as const;
export type PersonalScheduleStage = (typeof personalScheduleStages)[number];

export interface PersonalScheduleAccount {
  profile: string;
  label: string;
}

export interface PersonalScheduleEvent {
  id: string;
  sourceId: string;
  seriesId: string | null;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  sourceStatus: 'available' | 'cancelled' | 'missing';
  stage: PersonalScheduleStage;
}

export interface PersonalScheduleSnapshot {
  account: PersonalScheduleAccount | null;
  range: { start: string; end: string } | null;
  events: PersonalScheduleEvent[];
  syncedAt: string | null;
  syncing: boolean;
  connected: boolean;
  error: 'cli_missing' | 'profiles_unavailable' | 'calendar_unavailable' | 'stream_unavailable' | null;
}
