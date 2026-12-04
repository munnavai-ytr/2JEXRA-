'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  FlaskConical,
  Loader2,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import {
  createSkillId,
  getCategoryTryOutSample,
  getPlatformSuggestion,
  MAX_SKILLS_PER_USER,
  SKILL_CATEGORIES,
  SKILL_DESCRIPTION_MAX,
  SKILL_NAME_MAX,
  SKILL_PLATFORMS,
  SKILL_PROMPT_MAX,
  validateSkillInput,
} from '@/lib/skills';
import type { SkillCategory, SkillPlatform, SkillRecord } from '@/lib/types';
import {
  draftSkillPromptWithAi,
  polishTextWithSkill,
} from '@/services/skills/polishService';
import { saveSkillWithLocalMirror } from '@/services/supabase';
import { useAppStore } from '@/store/useAppStore';

interface SkillCreatorSheetProps {
  open: boolean;
  initialSkill?: SkillRecord | null;
  activeCount: number;
  activeModel?: string;
  onClose: () => void;
  onSaved: (skill: SkillRecord) => void;
}

export function SkillCreatorSheet({
  open,
  initialSkill,
  activeCount,
  activeModel,
  onClose,
  onSaved,
}: SkillCreatorSheetProps) {
  const user = useAppStore((s) => s.user);
  const hasApiKey = useAppStore((s) => s.hasApiKey);
  const upsertSkillInStore = useAppStore((s) => s.upsertSkillInStore);
  const setSkillsSyncState = useAppStore((s) => s.setSkillsSyncState);
  const addToast = useAppStore((s) => s.addToast);

  const isEdit = Boolean(initialSkill);

  const [name, setName] = useState(initialSkill?.name ?? '');
  const [description, setDescription] = useState(initialSkill?.description ?? '');
  const [category, setCategory] = useState<SkillCategory>(
    initialSkill?.category ?? 'General'
  );
  const [targetPlatform, setTargetPlatform] = useState<SkillPlatform>(
    initialSkill?.targetPlatform ?? 'YouTube Shorts'
  );
  const [polishingPrompt, setPolishingPrompt] = useState(
    initialSkill?.polishingPrompt ?? ''
  );

  const [categoryMenuOpen, setCategoryMenuOpen] = useState(false);
  const [platformMenuOpen, setPlatformMenuOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Write with AI inline assistant
  const [aiWriterOpen, setAiWriterOpen] = useState(false);
  const [aiRoughGoal, setAiRoughGoal] = useState('');
  const [aiDrafting, setAiDrafting] = useState(false);
  const [aiDraftError, setAiDraftError] = useState('');
  const aiWriterAbortRef = useRef<AbortController | null>(null);

  // Try Out drawer
  const [tryOutOpen, setTryOutOpen] = useState(false);
  const [tryOutInput, setTryOutInput] = useState(() =>
    getCategoryTryOutSample(initialSkill?.category ?? 'General', 'en')
  );
  const [tryOutOutput, setTryOutOutput] = useState('');
  const [tryOutRunning, setTryOutRunning] = useState(false);
  const [tryOutError, setTryOutError] = useState('');
  const tryOutAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      aiWriterAbortRef.current?.abort();
      tryOutAbortRef.current?.abort();
    };
  }, []);

  const isDirty = useMemo(() => {
    const baseName = initialSkill?.name ?? '';
    const baseDesc = initialSkill?.description ?? '';
    const baseCat = initialSkill?.category ?? 'General';
    const basePlat = initialSkill?.targetPlatform ?? 'YouTube Shorts';
    const basePrompt = initialSkill?.polishingPrompt ?? '';
    return (
      name !== baseName ||
      description !== baseDesc ||
      category !== baseCat ||
      targetPlatform !== basePlat ||
      polishingPrompt !== basePrompt
    );
  }, [name, description, category, targetPlatform, polishingPrompt, initialSkill]);

  if (!open) return null;

  const platformSuggestion = getPlatformSuggestion(targetPlatform);

  const handleRequestClose = () => {
    if (isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    aiWriterAbortRef.current?.abort();
    tryOutAbortRef.current?.abort();
    onClose();
  };

  const handleWriteWithAi = async () => {
    if (!hasApiKey) {
      setAiDraftError('Add your Gemini API key in Settings to use Write with AI.');
      return;
    }
    setAiDraftError('');
    setAiDrafting(true);
    aiWriterAbortRef.current?.abort();
    const controller = new AbortController();
    aiWriterAbortRef.current = controller;

    try {
      const res = await draftSkillPromptWithAi({
        name,
        description,
        category,
        targetPlatform,
        roughIdea: aiRoughGoal,
        model: activeModel || undefined,
        signal: controller.signal,
        onChunk: (partial) => {
          setPolishingPrompt(partial.slice(0, SKILL_PROMPT_MAX));
        },
      });
      if (!res.ok) {
        setAiDraftError(res.error);
      } else {
        setPolishingPrompt(res.prompt);
        setErrors((prev) => ({ ...prev, polishingPrompt: '' }));
        setAiWriterOpen(false);
        addToast({
          type: 'success',
          title: 'Draft added to Polishing Prompt',
          message: 'Review or tweak it before saving.',
        });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setAiDraftError(
        err instanceof Error ? err.message : 'Could not draft polishing prompt.'
      );
    } finally {
      setAiDrafting(false);
    }
  };

  const handleRunTryOut = async () => {
    if (!hasApiKey) {
      setTryOutError('Add your Gemini API key in Settings to test this Skill.');
      return;
    }
    if (!polishingPrompt.trim()) {
      setTryOutError('Enter a Polishing Prompt first so Try Out knows how to polish.');
      return;
    }
    if (!tryOutInput.trim()) {
      setTryOutError('Enter or load sample text to test.');
      return;
    }

    setTryOutError('');
    setTryOutOutput('');
    setTryOutRunning(true);
    tryOutAbortRef.current?.abort();
    const controller = new AbortController();
    tryOutAbortRef.current = controller;

    try {
      const res = await polishTextWithSkill({
        rawText: tryOutInput,
        skill: {
          id: initialSkill?.id ?? 'preview',
          name: name.trim() || 'Preview Skill',
          category,
          targetPlatform,
          polishingPrompt: polishingPrompt.trim(),
        },
        model: activeModel || undefined,
        signal: controller.signal,
        onChunk: (partial) => setTryOutOutput(partial),
        timeoutMs: 25_000,
      });

      if (!res.ok) {
        setTryOutError(res.reason || res.error || 'Could not polish sample text.');
      } else {
        setTryOutOutput(res.polishedText);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setTryOutError(
        err instanceof Error ? err.message : 'Try Out failed. Please try again.'
      );
    } finally {
      setTryOutRunning(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateSkillInput(
      { name, description, category, targetPlatform, polishingPrompt },
      { isCreate: !isEdit, activeSkillCount: activeCount }
    );

    if (!validation.valid) {
      setErrors(validation.errors as Record<string, string>);
      return;
    }

    setSaving(true);
    setErrors({});

    try {
      const nowIso = new Date().toISOString();
      const record: SkillRecord = {
        id: initialSkill?.id ?? createSkillId(),
        ownerId: user?.id ?? initialSkill?.ownerId ?? 'guest',
        name: validation.normalized.name,
        description: validation.normalized.description,
        category: validation.normalized.category,
        targetPlatform: validation.normalized.targetPlatform,
        polishingPrompt: validation.normalized.polishingPrompt,
        createdAt: initialSkill?.createdAt ?? nowIso,
        updatedAt: nowIso,
        deleted: false,
        synced: false,
      };

      const saved = await saveSkillWithLocalMirror(user?.id ?? null, record);
      upsertSkillInStore(saved.record);
      setSkillsSyncState(saved.status, saved.error?.formatted ?? null);

      addToast({
        type: saved.status === 'failed' ? 'warning' : 'success',
        title: isEdit ? 'Skill updated' : 'Skill saved',
        message:
          saved.status === 'synced'
            ? 'Synced to your account.'
            : saved.status === 'failed'
              ? 'Saved on this device (cloud sync failed).'
              : 'Saved on this device.',
      });

      onSaved(saved.record);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not save Skill',
        message: err instanceof Error ? err.message : 'Unexpected storage error.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="skill-creator-title"
    >
      <div className="w-full sm:max-w-2xl h-[94dvh] sm:h-auto sm:max-h-[90dvh] rounded-t-[20px] sm:rounded-[20px] bg-[var(--jx-surface)] border border-[var(--jx-border)] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--jx-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="skill-creator-title"
              className="text-base font-display font-semibold text-[var(--jx-text)] truncate"
            >
              {isEdit ? 'Edit Skill' : 'Create Skill'}
            </h2>
            <p className="text-[11px] text-[var(--jx-text-3)] truncate">
              Polishes your idea or script before video generation ({activeCount}/{MAX_SKILLS_PER_USER})
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setTryOutOpen((v) => !v)}
              className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                tryOutOpen
                  ? 'border-[#F5C451]/50 bg-[#F5C451]/10 text-[var(--jx-accent)]'
                  : 'border-[var(--jx-border)] bg-[var(--jx-surface-2)] text-[var(--jx-text)] hover:opacity-90'
              }`}
            >
              <FlaskConical className="w-3.5 h-3.5 shrink-0" />
              <span>Try Out</span>
            </button>

            <button
              type="button"
              onClick={handleRequestClose}
              aria-label="Close Skill Creator"
              className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--jx-surface-2)] text-[var(--jx-text-2)] hover:text-[var(--jx-text)] flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Unsaved discard guard */}
        {confirmDiscard && (
          <div className="px-4 sm:px-5 py-3 bg-amber-500/10 border-b border-amber-500/25 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <span className="text-xs font-medium text-amber-700 dark:text-amber-300">
              Discard unsaved changes to this Skill?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="min-h-[44px] px-3 rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] text-xs font-medium text-[var(--jx-text)]"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={() => {
                  aiWriterAbortRef.current?.abort();
                  tryOutAbortRef.current?.abort();
                  onClose();
                }}
                className="min-h-[44px] px-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs font-semibold text-rose-600 dark:text-rose-400"
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Content */}
        <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {errors.limit && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/10 border border-rose-500/25 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errors.limit}</span>
            </div>
          )}

          {/* Try Out Drawer */}
          {tryOutOpen && (
            <section className="rounded-2xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-[var(--jx-text)]">
                    Test Skill with Sample Text
                  </h3>
                  <p className="text-[11px] text-[var(--jx-text-3)]">
                    Preview how your Polishing Prompt rewrites raw input before saving.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setTryOutInput(getCategoryTryOutSample(category, 'en'));
                      setTryOutError('');
                    }}
                    className="min-h-[36px] px-2.5 rounded-lg bg-[var(--jx-surface)] border border-[var(--jx-border)] text-[11px] font-medium text-[var(--jx-text)]"
                  >
                    English sample
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTryOutInput(getCategoryTryOutSample(category, 'bn'));
                      setTryOutError('');
                    }}
                    className="min-h-[36px] px-2.5 rounded-lg bg-[var(--jx-surface)] border border-[var(--jx-border)] text-[11px] font-medium text-[var(--jx-text)]"
                  >
                    বাংলা নমুনা
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="skill-tryout-in"
                    className="block text-[11px] font-medium text-[var(--jx-text-2)]"
                  >
                    Before (original sample)
                  </label>
                  <textarea
                    id="skill-tryout-in"
                    rows={4}
                    value={tryOutInput}
                    onChange={(e) => setTryOutInput(e.target.value)}
                    placeholder="Type or load sample text..."
                    className="w-full rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] p-3 text-xs sm:text-sm leading-relaxed text-[var(--jx-text)] placeholder:text-[var(--jx-text-3)] focus:outline-none focus:ring-2 focus:ring-[#F5C451]/50"
                  />
                </div>

                <div className="space-y-1">
                  <span className="block text-[11px] font-medium text-[var(--jx-text-2)]">
                    After (polished preview)
                  </span>
                  <div className="min-h-[110px] max-h-48 overflow-y-auto rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] p-3 text-xs sm:text-sm leading-relaxed text-[var(--jx-text)] whitespace-pre-wrap">
                    {tryOutOutput || (
                      <span className="text-[var(--jx-text-3)]">
                        Tap &ldquo;Run Try Out&rdquo; to preview the polished result.
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {tryOutError && (
                <div
                  role="alert"
                  className="rounded-xl bg-rose-500/10 border border-rose-500/25 px-3 py-2 text-xs text-rose-600 dark:text-rose-400"
                >
                  {tryOutError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                {tryOutRunning ? (
                  <button
                    type="button"
                    onClick={() => tryOutAbortRef.current?.abort()}
                    className="min-h-[44px] px-4 rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] text-xs font-semibold text-[var(--jx-text)]"
                  >
                    Cancel
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleRunTryOut()}
                    className="min-h-[44px] px-4 rounded-xl jexra-gradient text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Run Try Out</span>
                  </button>
                )}
              </div>
            </section>
          )}

          {/* Name */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="skill-name"
                className="text-xs font-medium text-[var(--jx-text)]"
              >
                Skill Name <span className="text-rose-500">*</span>
              </label>
              <span className="font-mono text-[11px] text-[var(--jx-text-3)]">
                {name.length}/{SKILL_NAME_MAX}
              </span>
            </div>
            <input
              id="skill-name"
              type="text"
              maxLength={SKILL_NAME_MAX}
              placeholder="e.g. Dramatic Bengali Kids Storyteller"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (errors.name) setErrors((prev) => ({ ...prev, name: '' }));
              }}
              className="w-full min-h-[44px] rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] px-3.5 text-sm leading-relaxed text-[var(--jx-text)] placeholder:text-[var(--jx-text-3)] focus:outline-none focus:ring-2 focus:ring-[#F5C451]/50"
            />
            {errors.name && (
              <p className="mt-1 text-xs text-rose-500">{errors.name}</p>
            )}
          </div>

          {/* Category & Target Platform (Custom Accessible Pickers — no native <select>) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Category Picker */}
            <div className="relative">
              <span className="block text-xs font-medium text-[var(--jx-text)] mb-1.5">
                Category
              </span>
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={categoryMenuOpen}
                onClick={() => {
                  setCategoryMenuOpen((v) => !v);
                  setPlatformMenuOpen(false);
                }}
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] text-sm text-[var(--jx-text)] flex items-center justify-between gap-2"
              >
                <span className="truncate">{category}</span>
                <ChevronDown className="w-4 h-4 text-[var(--jx-text-3)] shrink-0" />
              </button>

              {categoryMenuOpen && (
                <div
                  role="listbox"
                  aria-label="Skill category"
                  className="absolute left-0 right-0 mt-1.5 z-30 max-h-56 overflow-y-auto rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] shadow-xl p-1"
                >
                  {SKILL_CATEGORIES.map((cat) => {
                    const selected = cat === category;
                    return (
                      <button
                        key={cat}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          setCategory(cat);
                          setCategoryMenuOpen(false);
                        }}
                        className={`w-full min-h-[44px] px-3 rounded-lg text-left text-xs font-medium flex items-center justify-between ${
                          selected
                            ? 'bg-[var(--jx-surface-2)] text-[var(--jx-accent)] font-semibold'
                            : 'text-[var(--jx-text)] hover:bg-[var(--jx-surface-2)]'
                        }`}
                      >
                        <span>{cat}</span>
                        {selected && <Check className="w-3.5 h-3.5" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Target Platform Picker */}
            <div className="relative">
              <span className="block text-xs font-medium text-[var(--jx-text)] mb-1.5">
                Target Platform
              </span>
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={platformMenuOpen}
                onClick={() => {
                  setPlatformMenuOpen((v) => !v);
                  setCategoryMenuOpen(false);
                }}
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] text-sm text-[var(--jx-text)] flex items-center justify-between gap-2"
              >
                <span className="truncate">{targetPlatform}</span>
                <ChevronDown className="w-4 h-4 text-[var(--jx-text-3)] shrink-0" />
              </button>

              {platformMenuOpen && (
                <div
                  role="listbox"
                  aria-label="Target platform"
                  className="absolute left-0 right-0 mt-1.5 z-30 max-h-56 overflow-y-auto rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] shadow-xl p-1"
                >
                  {SKILL_PLATFORMS.map((plat) => {
                    const selected = plat === targetPlatform;
                    return (
                      <button
                        key={plat}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          setTargetPlatform(plat);
                          setPlatformMenuOpen(false);
                        }}
                        className={`w-full min-h-[44px] px-3 rounded-lg text-left text-xs font-medium flex items-center justify-between ${
                          selected
                            ? 'bg-[var(--jx-surface-2)] text-[var(--jx-accent)] font-semibold'
                            : 'text-[var(--jx-text)] hover:bg-[var(--jx-surface-2)]'
                        }`}
                      >
                        <span>{plat}</span>
                        {selected && <Check className="w-3.5 h-3.5" />}
                      </button>
                    );
                  })}
                </div>
              )}

              {platformSuggestion && (
                <p className="mt-1 text-[11px] text-[var(--jx-text-3)]">
                  Suggested when selected: {platformSuggestion.summary}
                </p>
              )}
            </div>
          </div>

          {/* Description (optional) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="skill-description"
                className="text-xs font-medium text-[var(--jx-text)]"
              >
                Short Description <span className="text-[var(--jx-text-3)]">(optional)</span>
              </label>
              <span className="font-mono text-[11px] text-[var(--jx-text-3)]">
                {description.length}/{SKILL_DESCRIPTION_MAX}
              </span>
            </div>
            <textarea
              id="skill-description"
              rows={2}
              maxLength={SKILL_DESCRIPTION_MAX}
              placeholder="Briefly note when you use this Skill..."
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                if (errors.description) setErrors((prev) => ({ ...prev, description: '' }));
              }}
              className="w-full rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] p-3 text-sm leading-relaxed text-[var(--jx-text)] placeholder:text-[var(--jx-text-3)] focus:outline-none focus:ring-2 focus:ring-[#F5C451]/50"
            />
            {errors.description && (
              <p className="mt-1 text-xs text-rose-500">{errors.description}</p>
            )}
          </div>

          {/* Polishing Prompt + Write with AI helper */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="skill-prompt"
                className="text-xs font-medium text-[var(--jx-text)]"
              >
                Polishing Prompt <span className="text-rose-500">*</span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAiWriterOpen((v) => !v);
                    setAiDraftError('');
                  }}
                  className="min-h-[36px] px-2.5 rounded-lg bg-[var(--jx-surface-2)] border border-[var(--jx-border)] text-xs font-semibold text-[var(--jx-accent)] inline-flex items-center gap-1.5 hover:opacity-90"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  <span>Write with AI</span>
                </button>
                <span className="font-mono text-[11px] text-[var(--jx-text-3)]">
                  {polishingPrompt.length}/{SKILL_PROMPT_MAX}
                </span>
              </div>
            </div>

            {aiWriterOpen && (
              <div className="rounded-xl bg-[var(--jx-surface-2)] border border-[#F5C451]/30 p-3 space-y-2.5">
                <p className="text-xs font-medium text-[var(--jx-text)]">
                  Describe how this Skill should polish ideas/scripts
                </p>
                <textarea
                  rows={2}
                  value={aiRoughGoal}
                  onChange={(e) => setAiRoughGoal(e.target.value)}
                  placeholder="e.g. Start with a curious 2-second hook, use warm simple words for kids, keep Bengali natural and end with a gentle moral."
                  className="w-full rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] p-2.5 text-xs sm:text-sm leading-relaxed text-[var(--jx-text)] placeholder:text-[var(--jx-text-3)] focus:outline-none focus:ring-2 focus:ring-[#F5C451]/50"
                />
                {aiDraftError && (
                  <p className="text-xs text-rose-500">{aiDraftError}</p>
                )}
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      aiWriterAbortRef.current?.abort();
                      setAiWriterOpen(false);
                    }}
                    className="min-h-[40px] px-3 rounded-lg text-xs font-medium text-[var(--jx-text-2)]"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    disabled={aiDrafting || !aiRoughGoal.trim()}
                    onClick={() => void handleWriteWithAi()}
                    className="min-h-[40px] px-3.5 rounded-xl jexra-gradient text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {aiDrafting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Drafting...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Generate Prompt</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            <textarea
              id="skill-prompt"
              rows={6}
              maxLength={SKILL_PROMPT_MAX}
              placeholder="Write plain-text instructions for how AI should rewrite and improve your idea or script before video generation..."
              value={polishingPrompt}
              onChange={(e) => {
                setPolishingPrompt(e.target.value);
                if (errors.polishingPrompt) {
                  setErrors((prev) => ({ ...prev, polishingPrompt: '' }));
                }
              }}
              className="w-full rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] p-3.5 text-sm leading-relaxed text-[var(--jx-text)] placeholder:text-[var(--jx-text-3)] focus:outline-none focus:ring-2 focus:ring-[#F5C451]/50"
            />
            {errors.polishingPrompt && (
              <p className="text-xs text-rose-500">{errors.polishingPrompt}</p>
            )}
          </div>

          {/* Footer Buttons */}
          <div className="pt-2 flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--jx-border)]">
            <button
              type="button"
              onClick={handleRequestClose}
              className="min-h-[44px] px-4 rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] text-xs font-medium text-[var(--jx-text)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] px-5 rounded-xl jexra-gradient text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{isEdit ? 'Save Changes' : 'Save Skill'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
