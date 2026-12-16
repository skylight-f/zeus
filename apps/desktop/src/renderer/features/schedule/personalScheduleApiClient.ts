import type { DwsCliAuthStatus, DwsCliStatus, PersonalScheduleAccount, PersonalScheduleResponse, PersonalScheduleSnapshot, PersonalScheduleStage } from '@astra/shared';
import { jsonRequest, type LocalApiTransport } from '../../transport/localApiTransport.js';

export interface PersonalScheduleApiClient {
  loadPersonalSchedule(): Promise<PersonalScheduleSnapshot>;
  loadPersonalScheduleAccounts(): Promise<{ accounts: PersonalScheduleAccount[]; error: PersonalScheduleSnapshot['error'] }>;
  connectPersonalSchedule(profile: string | null): Promise<PersonalScheduleSnapshot>;
  refreshPersonalSchedule(): Promise<PersonalScheduleSnapshot>;
  updatePersonalScheduleStage(profile: string, id: string, stage: PersonalScheduleStage): Promise<PersonalScheduleSnapshot>;
  respondPersonalScheduleEvent(profile: string, id: string, response: PersonalScheduleResponse): Promise<PersonalScheduleSnapshot>;
  loadDwsCliStatus(): Promise<DwsCliStatus>;
  installDwsCli(): Promise<DwsCliStatus>;
  cancelDwsCliInstall(): Promise<DwsCliStatus>;
  loadDwsCliAuthStatus(): Promise<DwsCliAuthStatus>;
  startDwsCliAuth(): Promise<DwsCliAuthStatus>;
  cancelDwsCliAuth(): Promise<DwsCliAuthStatus>;
}

export function createPersonalScheduleApiClient(transport: LocalApiTransport): PersonalScheduleApiClient {
  const base = '/api/personal-schedule';
  return {
    loadPersonalSchedule: () => transport.request(base),
    loadPersonalScheduleAccounts: () => transport.request(`${base}/accounts`),
    connectPersonalSchedule: (profile) => transport.request(`${base}/connection`, jsonRequest('PUT', { profile })),
    refreshPersonalSchedule: () => transport.request(`${base}/refresh`, jsonRequest('POST', {})),
    updatePersonalScheduleStage: (profile, id, stage) => transport.request(`${base}/event-stage`, jsonRequest('PUT', { profile, id, stage })),
    respondPersonalScheduleEvent: (profile, id, response) => transport.request(`${base}/event-response`, jsonRequest('PUT', { profile, id, response })),
    loadDwsCliStatus: () => transport.request('/api/dws-cli/status'),
    installDwsCli: () => transport.request('/api/dws-cli/install', jsonRequest('POST', {})),
    cancelDwsCliInstall: () => transport.request('/api/dws-cli/cancel', jsonRequest('POST', {})),
    loadDwsCliAuthStatus: () => transport.request('/api/dws-cli/auth/status'),
    startDwsCliAuth: () => transport.request('/api/dws-cli/auth/start', jsonRequest('POST', {})),
    cancelDwsCliAuth: () => transport.request('/api/dws-cli/auth/cancel', jsonRequest('POST', {})),
  };
}
