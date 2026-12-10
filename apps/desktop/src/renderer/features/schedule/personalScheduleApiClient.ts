import type { PersonalScheduleAccount, PersonalScheduleSnapshot, PersonalScheduleStage } from '@astra/shared';
import { jsonRequest, type LocalApiTransport } from '../../transport/localApiTransport.js';

export interface PersonalScheduleApiClient {
  loadPersonalSchedule(): Promise<PersonalScheduleSnapshot>;
  loadPersonalScheduleAccounts(): Promise<{ accounts: PersonalScheduleAccount[]; error: PersonalScheduleSnapshot['error'] }>;
  connectPersonalSchedule(profile: string | null): Promise<PersonalScheduleSnapshot>;
  refreshPersonalSchedule(): Promise<PersonalScheduleSnapshot>;
  updatePersonalScheduleStage(profile: string, id: string, stage: PersonalScheduleStage): Promise<PersonalScheduleSnapshot>;
}

export function createPersonalScheduleApiClient(transport: LocalApiTransport): PersonalScheduleApiClient {
  const base = '/api/personal-schedule';
  return {
    loadPersonalSchedule: () => transport.request(base),
    loadPersonalScheduleAccounts: () => transport.request(`${base}/accounts`),
    connectPersonalSchedule: (profile) => transport.request(`${base}/connection`, jsonRequest('PUT', { profile })),
    refreshPersonalSchedule: () => transport.request(`${base}/refresh`, jsonRequest('POST', {})),
    updatePersonalScheduleStage: (profile, id, stage) => transport.request(`${base}/event-stage`, jsonRequest('PUT', { profile, id, stage })),
  };
}
