import type { GeneratedVideoCodeDocument } from './codeVideoSchema';
import type { SceneDocument } from './sceneSchema';

export type AspectRatio = '9:16' | '16:9' | '1:1' | '4:5';
export type DurationPreset = 'auto' | '15s' | '30s' | '60s' | 'custom';
export type ProjectMode = 'idea' | 'script' | 'upload';
export type ProjectStatus = 'draft' | 'queued' | 'processing' | 'ready' | 'failed';
export type KeyType = 'free' | 'paid';
export type VideoResolution = '480p' | '720p' | '1080p';
export type VideoFps = 24 | 30;
export type ThemePreference = 'dark' | 'light' | 'system';

export type SkillFitLevel = 'high' | 'medium' | 'low';

export interface SkillOutlineItem {
  id: string;
  index: number;
  fileName: string;
  title: string;
  firstLine: string;
  charCount: number;
  approxTokens: number;
}

export interface SkillKeywordEntry {
  sectionId: string;
  keywords: string[];
}

export interface SkillMetaRecord {
  id: string;
  name: string;
  fileNames: string[];
  totalBytes: number;
  sectionCount: number;
  outline: SkillOutlineItem[];
  keywordIndex: SkillKeywordEntry[];
  contentHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface SkillSectionRecord {
  id: string;
  skillId: string;
  index: number;
  fileName: string;
  title: string;
  text: string;
  charCount: number;
}

export interface SkillDirectionNotes {
  tone: string;
  structure: string;
  pacing: string;
  visualNotes: string;
  lookHint?: string | null;
}

export interface SkillBrief {
  polishedText: string;
  direction: SkillDirectionNotes;
  appliedSections: string[];
  howApplied: string;
  fit: SkillFitLevel;
  warnings: string[];
}

export interface LegacySkillSnapshot {
  id: string;
  name: string;
  category?: string;
  targetPlatform?: string;
  polishingPrompt?: string;
}

export interface Profile {
  id: string;
  name: string | null;
  avatar_url: string | null;
}

export interface ProjectSceneData {
  prompt?: string;
  script?: string;
  uploadedFileName?: string;
  uploadedFileType?: 'text' | 'image';
  uploadedImageId?: string;
  uploadedTextPreview?: string;
  uploadedImagePreview?: string;
  customDurationSeconds?: number;
  resolution?: VideoResolution;
  fps?: VideoFps;
  templateId?: string;
  /** Legacy ignored fields kept for reading old saved projects */
  style?: string;
  paletteId?: string;
  pace?: string;
  generatedScene?: SceneDocument;
  generatedCode?: GeneratedVideoCodeDocument;
  generatedModelUsed?: string;
  skillId?: string;
  skillName?: string;
  skillContentHash?: string;
  skillBrief?: SkillBrief;
  /** Legacy field kept read-only for older saved projects */
  skillSnapshot?: LegacySkillSnapshot;
  originalIdeaOrScript?: string;
  polishedIdeaOrScript?: string;
}

export interface ProjectRecord {
  id: string;
  user_id: string;
  title: string;
  mode: ProjectMode;
  aspect: AspectRatio;
  duration: string;
  model: string | null;
  scene: ProjectSceneData | string | null;
  status: ProjectStatus;
  created_at: string;
  unsynced?: boolean;
  syncError?: string;
}

export interface SaveErrorInfo {
  code?: string;
  message: string;
  timestamp: string;
}

export type ExportPhase = 'configure' | 'encode' | 'flush' | 'finalize' | 'transfer';

export interface ExportErrorInfo {
  phase: ExportPhase;
  frameIndex: number;
  errorName: string;
  errorMessage: string;
  attempt?: number;
  attemptLabel?: string;
  codec?: string;
  timestamp: string;
}

export interface EngineCallLogItem {
  id: string;
  label: string;
  startMs: number;
  durationMs: number;
  model: string;
  attempts?: number;
  waitedMs?: number;
  modelChain?: string[];
  usedFallback?: boolean;
  promptTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  finishReason: string;
  status: 'ok' | 'salvaged' | 'error' | 'timeout' | 'aborted';
  error?: string;
}

export type QualityMode = 'fast' | 'best';

export interface ContentGuardCounts {
  emptyFixed: number;
  placeholderFixed: number;
  languageFixed: number;
  rewrittenShots: number;
  dropped: number;
}

export interface EngineGenerationReport {
  calls: number;
  attemptsPerCall?: number[];
  waitedMs?: number;
  modelChain?: string[];
  usedFallback?: boolean;
  factsCoveredPct?: number;
  promptTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  totalTokens: number;
  finishReason: string;
  stageTimesMs: Record<string, number>;
  modelUsed: string;
  look: string;
  shotsPerKind: Record<string, number>;
  componentsUsed: Record<string, number>;
  qualityFixes: number;
  fallbackUsed: boolean;
  fallbackReason?: string;
  lastError?: string;
  errorClass?: string;
  qualityMode?: QualityMode;
  freeShotsCount?: number;
  contentGuardCounts?: ContentGuardCounts;
  reviewTokens?: number;
  reviewDurationMs?: number;
  reviewSkippedReason?: string;
  staticFixes?: number;
  requestedDurationSec?: number;
  actualDurationSec?: number;
  shotsPlannedCount?: number;
  shotsKeptCount?: number;
  wordBudgetTrims?: number;
  lengthDropsCount?: number;
  warnings?: string[];
  textOnlyBeforePercent?: number;
  textOnlyAfterPercent?: number;
  deadlineMs?: number;
  totalDurationMs?: number;
  callTimeline: EngineCallLogItem[];
  createdAt: string;
}

export interface ExportedVideoRecord {
  id: string;
  projectId: string;
  title: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  fps: number;
  duration: number;
  engine: 'webcodecs' | 'mediarecorder';
  createdAt: string;
}

export interface GeminiModel {
  id: string;
  name: string;
  displayName: string;
  description: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportedGenerationMethods: string[];
}

export interface RecentAccount {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  lastUsedAt: string;
}

export interface VideoTemplate {
  id: string;
  title: string;
  subtitle: string;
  category: string;
  aspect: AspectRatio;
  duration: DurationPreset;
  mode: ProjectMode;
  starterContent: string;
  gradientClass: string;
  accentHex: string;
}

export interface ToastItem {
  id: string;
  type: 'info' | 'success' | 'warning' | 'error';
  title: string;
  message?: string;
  durationMs?: number;
  actionLabel?: string;
  onAction?: () => void;
}

export interface AppSettings {
  keyType: KeyType;
  selectedModel: string;
  backupEnabled: boolean;
  retryCount: 1 | 2 | 3;
  fallbackOrder: string[];
  defaultResolution: VideoResolution;
  defaultFps: VideoFps;
  lowEndMode: boolean;
  lowEndAutoDetected: boolean;
  quality: QualityMode;
  /** Legacy field kept for reading/migrating saved settings */
  reviewWithAi?: boolean;
  theme: ThemePreference;
}

export interface NewProjectDraft {
  id?: string;
  title: string;
  mode: ProjectMode;
  aspect: AspectRatio;
  duration: DurationPreset;
  customDurationSeconds: number;
  promptText: string;
  scriptText: string;
  uploadedFileName: string;
  uploadedFileType: 'text' | 'image' | null;
  uploadedImageId: string;
  uploadedTextContent: string;
  uploadedImageDataUrl: string;
  templateId?: string;
  selectedSkillId?: string | null;
  skillName?: string | null;
  skillContentHash?: string | null;
  skillBrief?: SkillBrief | null;
  skillSnapshot?: LegacySkillSnapshot | null;
  originalIdeaOrScript?: string;
  polishedIdeaOrScript?: string;
  generatedScene: SceneDocument | null;
  generatedCode: GeneratedVideoCodeDocument | null;
  generatedModelUsed: string | null;
}
