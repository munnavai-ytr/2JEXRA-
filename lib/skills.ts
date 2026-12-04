import type {
  AspectRatio,
  DurationPreset,
  SkillCategory,
  SkillPlatform,
  SkillRecord,
} from './types';

export const SKILL_CATEGORIES: readonly SkillCategory[] = [
  'General',
  'Kids Story',
  'Religious Story',
  'Educational Story',
  'Science Story',
  'Music',
  'Business',
  'Technology',
  'Others',
] as const;

export const SKILL_PLATFORMS: readonly SkillPlatform[] = [
  'YouTube Shorts',
  'YouTube Video',
  'TikTok',
  'Instagram Reels',
  'Facebook',
  'Others',
] as const;

export const SKILL_NAME_MAX = 100;
export const SKILL_DESCRIPTION_MAX = 1000;
export const SKILL_PROMPT_MAX = 3000;
export const MAX_SKILLS_PER_USER = 30;

export type SkillValidationField =
  | 'name'
  | 'description'
  | 'category'
  | 'targetPlatform'
  | 'polishingPrompt'
  | 'limit';

export interface SkillDraftInput {
  name: string;
  description?: string;
  category: string;
  targetPlatform: string;
  polishingPrompt: string;
}

export interface SkillValidationResult {
  valid: boolean;
  errors: Partial<Record<SkillValidationField, string>>;
  normalized: {
    name: string;
    description: string;
    category: SkillCategory;
    targetPlatform: SkillPlatform;
    polishingPrompt: string;
  };
}

export function isSkillCategory(val: string): val is SkillCategory {
  return (SKILL_CATEGORIES as readonly string[]).includes(val);
}

export function isSkillPlatform(val: string): val is SkillPlatform {
  return (SKILL_PLATFORMS as readonly string[]).includes(val);
}

export function validateSkillInput(
  input: SkillDraftInput,
  options?: {
    isCreate?: boolean;
    activeSkillCount?: number;
  }
): SkillValidationResult {
  const errors: Partial<Record<SkillValidationField, string>> = {};

  const name = (input.name ?? '').trim();
  const description = (input.description ?? '').trim();
  const polishingPrompt = (input.polishingPrompt ?? '').trim();
  const category = isSkillCategory(input.category) ? input.category : 'General';
  const targetPlatform = isSkillPlatform(input.targetPlatform)
    ? input.targetPlatform
    : 'YouTube Shorts';

  if (!name) {
    errors.name = 'Skill name is required.';
  } else if (name.length > SKILL_NAME_MAX) {
    errors.name = `Skill name must be ${SKILL_NAME_MAX} characters or fewer.`;
  }

  if (description.length > SKILL_DESCRIPTION_MAX) {
    errors.description = `Description must be ${SKILL_DESCRIPTION_MAX} characters or fewer.`;
  }

  if (!isSkillCategory(input.category)) {
    errors.category = 'Choose a valid category.';
  }

  if (!isSkillPlatform(input.targetPlatform)) {
    errors.targetPlatform = 'Choose a valid target platform.';
  }

  if (!polishingPrompt) {
    errors.polishingPrompt = 'Polishing prompt is required.';
  } else if (polishingPrompt.length > SKILL_PROMPT_MAX) {
    errors.polishingPrompt = `Polishing prompt must be ${SKILL_PROMPT_MAX} characters or fewer.`;
  }

  if (
    options?.isCreate &&
    typeof options.activeSkillCount === 'number' &&
    options.activeSkillCount >= MAX_SKILLS_PER_USER
  ) {
    errors.limit = `You can save up to ${MAX_SKILLS_PER_USER} Skills. Delete an unused Skill first.`;
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized: {
      name,
      description,
      category,
      targetPlatform,
      polishingPrompt,
    },
  };
}

export function createSkillId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const hex = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-8${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

export function countActiveSkills(skills: readonly SkillRecord[]): number {
  let count = 0;
  for (const skill of skills) {
    if (!skill.deleted) count += 1;
  }
  return count;
}

export function getActiveSkills(skills: readonly SkillRecord[]): SkillRecord[] {
  return skills
    .filter((s) => !s.deleted)
    .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));
}

function toTimestampMs(iso: string | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function skillsContentEqual(a: SkillRecord, b: SkillRecord): boolean {
  return (
    a.name === b.name &&
    a.description === b.description &&
    a.category === b.category &&
    a.targetPlatform === b.targetPlatform &&
    a.polishingPrompt === b.polishingPrompt &&
    a.deleted === b.deleted
  );
}

/**
 * Deterministic last-write-wins merge by updatedAt.
 * Deletions use a tombstone (`deleted: true`): once deleted with equal or newer updatedAt,
 * a deleted Skill never comes back.
 */
export function mergeSkillsLastWriteWins(
  localSkills: readonly SkillRecord[],
  remoteSkills: readonly SkillRecord[]
): SkillRecord[] {
  const merged = new Map<string, SkillRecord>();

  for (const remote of remoteSkills) {
    merged.set(remote.id, {
      ...remote,
      synced: true,
      syncError: undefined,
    });
  }

  for (const local of localSkills) {
    const remote = merged.get(local.id);
    if (!remote) {
      if (!local.synced) {
        merged.set(local.id, { ...local });
      }
      continue;
    }

    const localMs = toTimestampMs(local.updatedAt);
    const remoteMs = toTimestampMs(remote.updatedAt);

    if (localMs > remoteMs) {
      merged.set(local.id, {
        ...local,
        synced: skillsContentEqual(local, remote),
      });
    } else if (remoteMs > localMs) {
      merged.set(local.id, {
        ...remote,
        ownerId: local.ownerId ?? remote.ownerId,
        synced: true,
        syncError: undefined,
      });
    } else {
      if (local.deleted && !remote.deleted) {
        merged.set(local.id, {
          ...local,
          deleted: true,
          synced: false,
        });
      } else if (remote.deleted) {
        merged.set(local.id, {
          ...remote,
          ownerId: local.ownerId ?? remote.ownerId,
          deleted: true,
          synced: true,
          syncError: undefined,
        });
      } else if (!local.synced) {
        merged.set(local.id, {
          ...local,
          synced: skillsContentEqual(local, remote),
        });
      } else {
        merged.set(local.id, {
          ...remote,
          ownerId: local.ownerId ?? remote.ownerId,
          synced: true,
          syncError: undefined,
        });
      }
    }
  }

  return Array.from(merged.values()).sort(
    (a, b) => toTimestampMs(b.updatedAt) - toTimestampMs(a.updatedAt)
  );
}

export interface PlatformSuggestion {
  aspect: AspectRatio;
  duration: DurationPreset;
  customDurationSeconds?: number;
  summary: string;
}

export function getPlatformSuggestion(platform: SkillPlatform): PlatformSuggestion | null {
  switch (platform) {
    case 'YouTube Shorts':
    case 'TikTok':
    case 'Instagram Reels':
      return {
        aspect: '9:16',
        duration: '60s',
        summary: '9:16 · up to 60s',
      };
    case 'YouTube Video':
      return {
        aspect: '16:9',
        duration: 'auto',
        summary: '16:9 · Auto length',
      };
    case 'Facebook':
      return {
        aspect: '4:5',
        duration: '60s',
        summary: '4:5 · up to 60s',
      };
    case 'Others':
    default:
      return null;
  }
}

const CATEGORY_SAMPLES_EN: Record<SkillCategory, string> = {
  General:
    'Morning habits shape your focus. Start with 10 minutes of sunlight, 500 ml of water, and your hardest task before checking messages.',
  'Kids Story':
    'A tiny paper boat named Milo sailed out of a rain puddle to find the ocean, meeting a sleepy frog and a lantern bug along the way.',
  'Religious Story':
    'During a dry season, a traveler shared his last jug of water with a thirsty stranger, and the village remembered his kindness for generations.',
  'Educational Story':
    'Why does the sky look blue during noon and orange at sunset? Sunlight scatters off air molecules, bending shorter blue waves much more.',
  'Science Story':
    'In 1928, one forgotten petri dish with a speck of mold stopped bacteria from growing and launched the era of penicillin antibiotics.',
  Music:
    'One 4-chord progression built the backbone of dozens of iconic pop songs because it balances tension and warm resolution.',
  Business:
    'A neighborhood bakery doubled daily repeat orders in 30 days by texting fresh-batch alerts to regular customers every morning at 8 AM.',
  Technology:
    'Solid-state batteries replace liquid electrolytes with ceramic layers, packing more energy safely and cutting charging times in half.',
  Others:
    'Three overlooked details inside everyday objects that quietly save hours of effort every week.',
};

const CATEGORY_SAMPLES_BN: Record<SkillCategory, string> = {
  General:
    'প্রতিদিন সকালের প্রথম ৩০ মিনিট ঠিক করে আপনার পুরো দিন কেমন যাবে। ফোন দেখার আগে পানি পান করুন, সূর্যের আলো নিন আর সবচেয়ে জরুরি কাজটি শুরু করুন।',
  'Kids Story':
    'ছোট্ট কাগজের নৌকা মিলো বৃষ্টির জমে থাকা পানিতে ভেসে বেরিয়ে পড়ল সমুদ্র খুঁজতে। পথে সে দেখা পেল এক ঘুমন্ত ব্যাঙ আর জোনাকি বন্ধুর।',
  'Religious Story':
    'প্রচণ্ড খরার সময় এক পথিক তার শেষ কলসির পানিটুকু তৃষ্ণার্ত মানুষকে দিয়ে দিলেন। তার সেই নিঃস্বার্থ দয়া পুরো গ্রামের মানুষের মন জয় করে নিল।',
  'Educational Story':
    'দুপুরে আকাশ নীল দেখায় কিন্তু সূর্যাস্তে কমলা হয়ে যায় কেন? বাতাসের কণা সূর্যের ছোট নীল তরঙ্গ বেশি ছড়িয়ে দেয় বলেই রঙ বদলায়।',
  'Science Story':
    '১৯২৮ সালে ল্যাবে ভুলে রেখে যাওয়া একটি পেট্রি ডিশের ছত্রাক ব্যাকটেরিয়া ধ্বংস করে দিয়েছিল। সেখান থেকেই জন্ম নেয় জীবনরক্ষাকারী পেনিসিলিন।',
  Music:
    'মাত্র চারটি কর্ডের সহজ সুরে কেন শত শত জনপ্রিয় গান তৈরি হয়? কারণ এই সুর মনকে উত্তেজনা থেকে শান্ত সমাপ্তিতে নিয়ে আসে।',
  Business:
    'একটি ছোট বেকারি প্রতিদিন সকাল ৮টায় নিয়মিত ক্রেতাদের তাজা রুটির বার্তা পাঠিয়ে মাত্র ৩০ দিনে বিক্রি দ্বিগুণ করে ফেলেছিল।',
  Technology:
    'সলিড-স্টেট ব্যাটারি তরলের বদলে সিরামিক স্তর ব্যবহার করে, ফলে কম সময়ে চার্জ হয় আর নিরাপত্তাও থাকে অনেক বেশি।',
  Others:
    'আমাদের চারপাশের এমন তিনটি ছোট অভ্যাস, যেগুলো নীরবে প্রতি সপ্তাহে কয়েক ঘণ্টা সময় বাঁচিয়ে দেয়।',
};

export function getCategoryTryOutSample(
  category: SkillCategory,
  language: 'en' | 'bn' = 'en'
): string {
  return language === 'bn' ? CATEGORY_SAMPLES_BN[category] : CATEGORY_SAMPLES_EN[category];
}
