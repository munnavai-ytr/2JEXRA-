'use client';

import { useCallback, useMemo, useState } from 'react';
import {
  Check,
  CloudOff,
  Copy,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  createSkillId,
  getActiveSkills,
  MAX_SKILLS_PER_USER,
} from '@/lib/skills';
import type { SkillRecord } from '@/lib/types';
import {
  hasSupabaseEnv,
  saveSkillWithLocalMirror,
  syncAndMergeSkills,
} from '@/services/supabase';
import { useAppStore } from '@/store/useAppStore';
import { SkillCreatorSheet } from './SkillCreatorSheet';

interface SkillSheetProps {
  open: boolean;
  selectedSkillId: string | null;
  activeModel?: string;
  onClose: () => void;
  onSelectSkill: (skill: SkillRecord | null) => void;
}

export function SkillSheet({
  open,
  selectedSkillId,
  activeModel,
  onClose,
  onSelectSkill,
}: SkillSheetProps) {
  const user = useAppStore((s) => s.user);
  const skills = useAppStore((s) => s.skills);
  const skillsSyncStatus = useAppStore((s) => s.skillsSyncStatus);
  const skillsSyncError = useAppStore((s) => s.skillsSyncError);
  const setSkills = useAppStore((s) => s.setSkills);
  const upsertSkillInStore = useAppStore((s) => s.upsertSkillInStore);
  const setSkillsSyncState = useAppStore((s) => s.setSkillsSyncState);
  const addToast = useAppStore((s) => s.addToast);

  const userId = user?.id ?? null;

  const [creatorOpen, setCreatorOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<SkillRecord | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [retryingSync, setRetryingSync] = useState(false);
  const [workingId, setWorkingId] = useState<string | null>(null);

  const activeSkills = useMemo(() => getActiveSkills(skills), [skills]);
  const limitReached = activeSkills.length >= MAX_SKILLS_PER_USER;

  const handleRetrySync = useCallback(async () => {
    setRetryingSync(true);
    try {
      const res = await syncAndMergeSkills(userId);
      setSkills(res.skills);
      setSkillsSyncState(res.status, res.error?.formatted ?? null);
      if (res.status === 'synced') {
        addToast({ type: 'success', title: 'Skills synced' });
      } else if (res.status === 'failed') {
        addToast({
          type: 'error',
          title: 'Sync failed',
          message: res.error?.formatted || 'Could not reach Supabase.',
        });
      }
    } finally {
      setRetryingSync(false);
    }
  }, [userId, setSkills, setSkillsSyncState, addToast]);

  const handleDuplicate = useCallback(
    async (skill: SkillRecord) => {
      if (activeSkills.length >= MAX_SKILLS_PER_USER) {
        addToast({
          type: 'warning',
          title: `Limit of ${MAX_SKILLS_PER_USER} Skills reached`,
          message: 'Delete an unused Skill before duplicating.',
        });
        return;
      }
      setWorkingId(skill.id);
      try {
        const nowIso = new Date().toISOString();
        const copy: SkillRecord = {
          ...skill,
          id: createSkillId(),
          ownerId: userId ?? 'guest',
          name: `${skill.name} (Copy)`.slice(0, 100),
          createdAt: nowIso,
          updatedAt: nowIso,
          deleted: false,
          synced: false,
        };
        const saved = await saveSkillWithLocalMirror(userId, copy);
        upsertSkillInStore(saved.record);
        setSkillsSyncState(saved.status, saved.error?.formatted ?? null);
        addToast({ type: 'success', title: 'Skill duplicated' });
      } catch (err) {
        addToast({
          type: 'error',
          title: 'Duplicate failed',
          message: err instanceof Error ? err.message : 'Could not duplicate Skill.',
        });
      } finally {
        setWorkingId(null);
      }
    },
    [activeSkills.length, userId, upsertSkillInStore, setSkillsSyncState, addToast]
  );

  const handleDelete = useCallback(
    async (skill: SkillRecord) => {
      setWorkingId(skill.id);
      try {
        const tombstoned: SkillRecord = {
          ...skill,
          updatedAt: new Date().toISOString(),
          deleted: true,
          synced: false,
        };
        const saved = await saveSkillWithLocalMirror(userId, tombstoned);
        upsertSkillInStore(saved.record);
        setSkillsSyncState(saved.status, saved.error?.formatted ?? null);
        if (selectedSkillId === skill.id) {
          onSelectSkill(null);
        }
        setConfirmDeleteId(null);
        addToast({ type: 'success', title: 'Skill deleted' });
      } catch (err) {
        addToast({
          type: 'error',
          title: 'Delete failed',
          message: err instanceof Error ? err.message : 'Could not delete Skill.',
        });
      } finally {
        setWorkingId(null);
      }
    },
    [
      userId,
      selectedSkillId,
      onSelectSkill,
      upsertSkillInStore,
      setSkillsSyncState,
      addToast,
    ]
  );

  if (!open) return null;

  const canCloudSync = Boolean(userId && hasSupabaseEnv());
  const syncLabel = !canCloudSync
    ? 'Saved on this device'
    : skillsSyncStatus === 'synced'
      ? 'Synced'
      : skillsSyncStatus === 'failed'
        ? 'Sync failed'
        : 'Saved on this device';

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-black/65 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-sheet-title"
      >
        <div className="w-full sm:max-w-lg max-h-[88dvh] rounded-t-[20px] sm:rounded-[20px] bg-[var(--jx-surface)] border border-[var(--jx-border)] flex flex-col overflow-hidden shadow-2xl">
          {/* Header */}
          <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--jx-border)] flex items-center justify-between gap-3 shrink-0">
            <div className="min-w-0">
              <h2
                id="skill-sheet-title"
                className="text-base font-display font-semibold text-[var(--jx-text)]"
              >
                Your Skills ({activeSkills.length}/{MAX_SKILLS_PER_USER})
              </h2>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--jx-text-3)]">
                <span>{syncLabel}</span>
                {canCloudSync && skillsSyncStatus === 'failed' && (
                  <button
                    type="button"
                    onClick={() => void handleRetrySync()}
                    disabled={retryingSync}
                    className="inline-flex items-center gap-1 font-semibold text-[var(--jx-accent)] hover:underline"
                    title={skillsSyncError || undefined}
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${retryingSync ? 'animate-spin' : ''}`}
                    />
                    <span>Retry</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={limitReached}
                onClick={() => {
                  setEditingSkill(null);
                  setCreatorOpen(true);
                }}
                className="min-h-[44px] px-3.5 rounded-xl jexra-gradient text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New Skill</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close Skills sheet"
                className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--jx-surface-2)] text-[var(--jx-text-2)] hover:text-[var(--jx-text)] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Skill List */}
          <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
            {canCloudSync && skillsSyncStatus === 'failed' && skillsSyncError && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/25 px-3 py-2 flex items-center justify-between gap-2 text-xs text-amber-700 dark:text-amber-300">
                <div className="flex items-center gap-2 min-w-0">
                  <CloudOff className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    Working from device copy ({skillsSyncError})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRetrySync()}
                  disabled={retryingSync}
                  className="min-h-[36px] px-2.5 rounded-lg bg-amber-500/20 font-semibold shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            {/* No Skill option */}
            <button
              type="button"
              onClick={() => {
                onSelectSkill(null);
                onClose();
              }}
              className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-3 transition-colors ${
                !selectedSkillId
                  ? 'border-[#F5C451]/50 bg-[#F5C451]/10'
                  : 'border-[var(--jx-border)] bg-[var(--jx-surface-2)] hover:opacity-90'
              }`}
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--jx-text)]">
                  No Skill
                </p>
                <p className="text-[11px] text-[var(--jx-text-3)]">
                  Use your raw idea or script directly without polishing
                </p>
              </div>
              {!selectedSkillId && (
                <Check className="w-4 h-4 text-[var(--jx-accent)] shrink-0" />
              )}
            </button>

            {activeSkills.length === 0 ? (
              <div className="rounded-2xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] p-6 text-center space-y-3">
                <Sparkles className="w-5 h-5 text-[var(--jx-accent)] mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-[var(--jx-text)]">
                    No private Skills yet
                  </p>
                  <p className="text-xs text-[var(--jx-text-2)] leading-relaxed max-w-xs mx-auto">
                    Create a Skill to automatically polish your raw idea or script into an engaging story before video generation.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditingSkill(null);
                    setCreatorOpen(true);
                  }}
                  className="min-h-[44px] px-4 rounded-xl jexra-gradient text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Create First Skill</span>
                </button>
              </div>
            ) : (
              activeSkills.map((skill) => {
                const selected = selectedSkillId === skill.id;
                const isConfirmingDelete = confirmDeleteId === skill.id;

                return (
                  <div
                    key={skill.id}
                    className={`rounded-xl border p-3 space-y-2 transition-colors ${
                      selected
                        ? 'border-[#F5C451]/60 bg-[#F5C451]/10'
                        : 'border-[var(--jx-border)] bg-[var(--jx-surface-2)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectSkill(skill);
                          onClose();
                        }}
                        className="flex-1 min-w-0 text-left space-y-1"
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-[var(--jx-text)] truncate">
                            {skill.name}
                          </span>
                          {selected && (
                            <Check className="w-3.5 h-3.5 text-[var(--jx-accent)] shrink-0" />
                          )}
                        </div>
                        <p className="text-[11px] text-[var(--jx-text-3)]">
                          {skill.category} · {skill.targetPlatform}
                        </p>
                        {skill.description && (
                          <p className="text-xs text-[var(--jx-text-2)] line-clamp-2 leading-relaxed">
                            {skill.description}
                          </p>
                        )}
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingSkill(skill);
                            setCreatorOpen(true);
                          }}
                          aria-label={`Edit ${skill.name}`}
                          className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] text-[var(--jx-text-2)] hover:text-[var(--jx-text)] flex items-center justify-center"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={workingId === skill.id || limitReached}
                          onClick={() => void handleDuplicate(skill)}
                          aria-label={`Duplicate ${skill.name}`}
                          className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] text-[var(--jx-text-2)] hover:text-[var(--jx-text)] flex items-center justify-center disabled:opacity-40"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmDeleteId((prev) =>
                              prev === skill.id ? null : skill.id
                            )
                          }
                          aria-label={`Delete ${skill.name}`}
                          className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] text-rose-500 hover:bg-rose-500/10 flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {isConfirmingDelete && (
                      <div className="pt-2 border-t border-rose-500/20 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-rose-500 font-medium">
                          Delete &ldquo;{skill.name}&rdquo;?
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[40px] px-3 rounded-lg bg-[var(--jx-surface)] border border-[var(--jx-border)] text-xs font-medium text-[var(--jx-text)]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={workingId === skill.id}
                            onClick={() => void handleDelete(skill)}
                            className="min-h-[40px] px-3 rounded-lg bg-rose-500/15 border border-rose-500/30 text-xs font-semibold text-rose-500"
                          >
                            {workingId === skill.id ? 'Deleting...' : 'Delete'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {creatorOpen && (
        <SkillCreatorSheet
          key={editingSkill?.id ?? 'new'}
          open={creatorOpen}
          initialSkill={editingSkill}
          activeCount={activeSkills.length}
          activeModel={activeModel}
          onClose={() => {
            setCreatorOpen(false);
            setEditingSkill(null);
          }}
          onSaved={(savedSkill) => {
            setCreatorOpen(false);
            setEditingSkill(null);
            onSelectSkill(savedSkill);
          }}
        />
      )}
    </>
  );
}
