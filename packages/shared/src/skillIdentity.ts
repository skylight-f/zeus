export interface AstraPluginSkillReference {
  kind: 'skill';
  id: string;
}

export function isAstraNativeSkillId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);
}

export function isAstraPluginSkillId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512) return false;
  const parts = value.split(':');
  return parts.length === 4 && parts[0] === 'plugin' && parts[2] === 'skill' && isValidPluginSkillPart(parts[1]) && isValidPluginSkillPart(parts[3]);
}

export function isAstraSkillId(value: unknown): value is string {
  return isAstraNativeSkillId(value) || isAstraPluginSkillId(value);
}

/** 将统一 Skill 目录身份还原为两条既有运行时协议。 */
export function splitAstraSkillIds(values: readonly string[]): { nativeSkillIds: string[]; pluginReferences: AstraPluginSkillReference[]; invalidIds: string[] } {
  const nativeSkillIds: string[] = [];
  const pluginReferences: AstraPluginSkillReference[] = [];
  const invalidIds: string[] = [];
  for (const value of values) {
    if (isAstraNativeSkillId(value)) nativeSkillIds.push(value);
    else if (isAstraPluginSkillId(value)) pluginReferences.push({ kind: 'skill', id: value });
    else invalidIds.push(value);
  }
  return { nativeSkillIds, pluginReferences, invalidIds };
}

function isValidPluginSkillPart(value: string | undefined): value is string {
  if (!value) return false;
  return Array.from(value).every((character) => !/\s/u.test(character) && character.charCodeAt(0) > 31 && character.charCodeAt(0) !== 127);
}
