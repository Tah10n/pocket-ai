import { DEFAULT_TTS_PROFILE_ID, type TtsExecutionProfile } from './TtsExecutionProfiles';

/** Distinguish the updated pairs from any local weights installed by a previous QA build. */
export function getAndroidQaTtsModelId(profile: TtsExecutionProfile): string {
  const isDefault = profile.id === DEFAULT_TTS_PROFILE_ID;
  const fixture = isDefault || profile.family === 'bluemagpie' ? profile.flow : profile.id;
  const changed = isDefault || profile.family === 'neutts' || profile.family === 'qwen3_tts';
  return `pocket-ai/android-qa-tts-${fixture}${changed ? '-v2' : ''}`;
}
