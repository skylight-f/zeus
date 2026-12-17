import type { SecuritySecretsSnapshot } from '../integrations/integrationContracts.js';
export type {
  ImAgentPresetRef,
  ImConnectionSnapshot,
  ImPairingSessionSnapshot,
  ImWechatLoginSessionSnapshot,
  CreateWechatImConnectionInput,
  ImSettingsSnapshot,
  ImTelegramConnectionLogEntry,
  UpdateTelegramImConnectionInput,
} from '@astra/shared';

import type { ImAgentPresetRef } from '@astra/shared';

export interface ImProjectSelectionOption {
  id: string;
  name: string;
  presets: Array<{ ref: ImAgentPresetRef; name: string }>;
}

export interface SecurityResetResult {
  secrets: SecuritySecretsSnapshot;
}
