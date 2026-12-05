import type { SkillMetaRecord } from './types';

export const SKILL_NAME_MAX = 100;

export function createSkillId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const hex = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-8${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

export function validateSkillName(name: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = (name ?? '').trim();
  if (!normalized) {
    return { valid: false, normalized, error: 'Skill name is required.' };
  }
  if (normalized.length > SKILL_NAME_MAX) {
    return {
      valid: false,
      normalized,
      error: `Skill name must be ${SKILL_NAME_MAX} characters or fewer.`,
    };
  }
  return { valid: true, normalized };
}

export function getActiveSkills(skills: readonly SkillMetaRecord[]): SkillMetaRecord[] {
  return [...skills].sort(
    (a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || '')
  );
}

export function formatSkillBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Estimates IndexedDB footprint (UTF-16 string storage + section index + outline).
 */
export function estimateSkillStorageFootprint(totalFileBytes: number): number {
  return Math.max(8192, Math.ceil(totalFileBytes * 2.35) + 64 * 1024);
}

/**
 * Checks real browser storage availability via navigator.storage.estimate() before saving.
 * Never imposes any arbitrary app file size cap.
 */
export async function checkDeviceStorageForSkill(
  totalFileBytes: number
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.storage ||
    typeof navigator.storage.estimate !== 'function'
  ) {
    return { ok: true };
  }

  try {
    const estimate = await navigator.storage.estimate();
    const quota = estimate.quota;
    const usage = estimate.usage ?? 0;
    if (typeof quota === 'number' && quota > 0) {
      const available = Math.max(0, quota - usage);
      const needed = estimateSkillStorageFootprint(totalFileBytes);
      if (needed > available) {
        return {
          ok: false,
          message: `Not enough storage space on this device. About ${formatSkillBytes(
            needed
          )} is needed, and ${formatSkillBytes(available)} is available.`,
        };
      }
    }
  } catch {
    // Proceed and let IndexedDB QuotaExceededError handle any actual storage exhaustion
  }

  return { ok: true };
}
