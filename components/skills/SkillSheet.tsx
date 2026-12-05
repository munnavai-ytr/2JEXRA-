'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import {
  Check,
  ChevronDown,
  ChevronUp,
  FileUp,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { deleteLocalSkill, renameLocalSkill } from '@/lib/cryptoVault';
import { formatSkillBytes, getActiveSkills, SKILL_NAME_MAX } from '@/lib/skills';
import type { SkillMetaRecord } from '@/lib/types';
import { useAppStore } from '@/store/useAppStore';

const SkillUploadSheet = dynamic(
  () => import('./SkillUploadSheet').then((m) => m.SkillUploadSheet),
  { ssr: false }
);

interface SkillSheetProps {
  open: boolean;
  selectedSkillId: string | null;
  onClose: () => void;
  onSelectSkill: (skill: SkillMetaRecord | null) => void;
}

function formatSkillDate(iso: string): string {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function SkillSheet({
  open,
  selectedSkillId,
  onClose,
  onSelectSkill,
}: SkillSheetProps) {
  const skills = useAppStore((s) => s.skills);
  const skillsLoaded = useAppStore((s) => s.skillsLoaded);
  const upsertSkillInStore = useAppStore((s) => s.upsertSkillInStore);
  const removeSkillFromStore = useAppStore((s) => s.removeSkillFromStore);
  const addToast = useAppStore((s) => s.addToast);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [replaceTarget, setReplaceTarget] = useState<SkillMetaRecord | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [expandedOutlineIds, setExpandedOutlineIds] = useState<Record<string, boolean>>({});

  if (!open) return null;

  const activeSkills = getActiveSkills(skills);

  const handleRenameSubmit = async (skill: SkillMetaRecord) => {
    const trimmed = renameDraft.trim().slice(0, SKILL_NAME_MAX);
    if (!trimmed) {
      addToast({ type: 'warning', title: 'Skill name cannot be empty' });
      return;
    }
    try {
      const updated = await renameLocalSkill(skill.id, trimmed);
      if (updated) {
        upsertSkillInStore(updated);
        if (selectedSkillId === updated.id) {
          onSelectSkill(updated);
        }
        addToast({ type: 'success', title: `Renamed to "${updated.name}"` });
      }
    } catch {
      addToast({ type: 'error', title: 'Could not rename Skill' });
    } finally {
      setRenamingId(null);
    }
  };

  const handleConfirmDelete = async (skill: SkillMetaRecord) => {
    setDeletingId(skill.id);
    try {
      await deleteLocalSkill(skill.id);
      removeSkillFromStore(skill.id);
      if (selectedSkillId === skill.id) {
        onSelectSkill(null);
      }
      addToast({ type: 'info', title: `Deleted "${skill.name}"` });
    } catch {
      addToast({ type: 'error', title: 'Could not delete Skill' });
    } finally {
      setDeletingId(null);
      setConfirmDeleteId(null);
    }
  };

  const toggleOutline = (skillId: string) => {
    setExpandedOutlineIds((prev) => ({ ...prev, [skillId]: !prev[skillId] }));
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-sheet-title"
      >
        <div className="w-full sm:max-w-lg max-h-[90dvh] rounded-t-[20px] sm:rounded-[20px] bg-[var(--jx-surface)] border border-[var(--jx-border)] flex flex-col overflow-hidden shadow-2xl transition-all duration-200 ease-out">
          {/* Drag Handle */}
          <div className="pt-2.5 pb-1 flex justify-center sm:hidden shrink-0">
            <div className="w-10 h-1.5 rounded-full bg-[var(--jx-border)]" />
          </div>

          {/* Header */}
          <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--jx-border)] flex items-center justify-between gap-3 shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Wand2 className="w-4 h-4 text-[var(--jx-accent)] shrink-0" />
                <h2
                  id="skill-sheet-title"
                  className="text-base font-display font-semibold text-[var(--jx-text)]"
                >
                  Skills
                </h2>
              </div>
              <p className="mt-0.5 text-xs text-[var(--jx-text-3)]">
                Skills are stored on this device
              </p>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Skills sheet"
              className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--jx-surface-2)] text-[var(--jx-text-2)] hover:text-[var(--jx-text)] flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
            {/* No Skill Option */}
            <button
              type="button"
              onClick={() => {
                onSelectSkill(null);
                onClose();
              }}
              className={`w-full min-h-[52px] rounded-xl border p-3.5 text-left flex items-center justify-between gap-3 transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)] ${
                !selectedSkillId
                  ? 'border-[var(--jx-accent)] bg-[var(--jx-accent)]/10'
                  : 'border-[var(--jx-border)] bg-[var(--jx-surface-2)] hover:border-[var(--jx-accent)]/50'
              }`}
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-[var(--jx-text)]">No Skill</p>
                <p className="text-xs text-[var(--jx-text-3)]">
                  Use your idea or script directly
                </p>
              </div>
              {!selectedSkillId && <Check className="w-4 h-4 text-[var(--jx-accent)] shrink-0" />}
            </button>

            {/* Skill List */}
            {!skillsLoaded ? (
              <div className="space-y-2.5" aria-label="Loading Skills">
                <div className="h-20 rounded-xl bg-[var(--jx-surface-2)] animate-pulse" />
                <div className="h-20 rounded-xl bg-[var(--jx-surface-2)] animate-pulse" />
              </div>
            ) : activeSkills.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--jx-border)] bg-[var(--jx-surface-2)] p-6 text-center space-y-3">
                <FileUp className="w-6 h-6 text-[var(--jx-accent)] mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-[var(--jx-text)]">
                    No Skills uploaded yet
                  </p>
                  <p className="text-xs text-[var(--jx-text-3)] max-w-xs mx-auto leading-relaxed">
                    Upload a Markdown or text Skill file and the AI will automatically decide how to apply it to your video.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setReplaceTarget(null);
                    setUploadOpen(true);
                  }}
                  className="min-h-[44px] px-4 rounded-xl jexra-gradient text-xs font-semibold inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)]"
                >
                  <Plus className="w-4 h-4" />
                  <span>Upload Skill</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                {activeSkills.map((skill) => {
                  const isSelected = selectedSkillId === skill.id;
                  const isRenaming = renamingId === skill.id;
                  const isConfirmingDelete = confirmDeleteId === skill.id;
                  const isOutlineOpen = Boolean(expandedOutlineIds[skill.id]);

                  return (
                    <div
                      key={skill.id}
                      className={`rounded-xl border p-3.5 space-y-2.5 transition-colors duration-150 ease-out ${
                        isSelected
                          ? 'border-[var(--jx-accent)] bg-[var(--jx-accent)]/10'
                          : 'border-[var(--jx-border)] bg-[var(--jx-surface-2)]'
                      }`}
                    >
                      {isRenaming ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            maxLength={SKILL_NAME_MAX}
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleRenameSubmit(skill);
                              if (e.key === 'Escape') setRenamingId(null);
                            }}
                            aria-label="New Skill name"
                            autoFocus
                            className="flex-1 min-w-0 min-h-[44px] rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] px-3 text-sm text-[var(--jx-text)] focus:outline-none focus:ring-2 focus:ring-[var(--jx-accent)]"
                          />
                          <button
                            type="button"
                            onClick={() => void handleRenameSubmit(skill)}
                            aria-label="Save name"
                            className="min-h-[44px] min-w-[44px] rounded-xl jexra-gradient flex items-center justify-center shrink-0"
                          >
                            <Check className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingId(null)}
                            aria-label="Cancel rename"
                            className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--jx-surface)] border border-[var(--jx-border)] text-[var(--jx-text-2)] flex items-center justify-center shrink-0"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            onSelectSkill(skill);
                            onClose();
                          }}
                          className="w-full text-left flex items-start justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)] rounded-lg"
                        >
                          <div className="min-w-0 space-y-1">
                            <p className="text-sm font-semibold text-[var(--jx-text)] leading-relaxed break-words">
                              {skill.name}
                            </p>
                            <p className="text-xs text-[var(--jx-text-3)] leading-relaxed">
                              {formatSkillBytes(skill.totalBytes)} · {skill.sectionCount}{' '}
                              {skill.sectionCount === 1 ? 'section' : 'sections'}
                              {skill.updatedAt ? ` · ${formatSkillDate(skill.updatedAt)}` : ''}
                            </p>
                          </div>
                          {isSelected && (
                            <Check className="w-4 h-4 text-[var(--jx-accent)] shrink-0 mt-1" />
                          )}
                        </button>
                      )}

                      {/* Collapsed "N sections found" outline toggle */}
                      {skill.outline.length > 0 && (
                        <div className="border-t border-[var(--jx-border)] pt-2">
                          <button
                            type="button"
                            onClick={() => toggleOutline(skill.id)}
                            aria-expanded={isOutlineOpen}
                            className="min-h-[44px] w-full flex items-center justify-between text-xs text-[var(--jx-text-2)] hover:text-[var(--jx-text)] px-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)]"
                          >
                            <span>
                              {skill.sectionCount}{' '}
                              {skill.sectionCount === 1 ? 'section' : 'sections'} found
                            </span>
                            {isOutlineOpen ? (
                              <ChevronUp className="w-4 h-4 text-[var(--jx-text-3)]" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-[var(--jx-text-3)]" />
                            )}
                          </button>
                          {isOutlineOpen && (
                            <ul className="mt-1.5 pl-1 space-y-1 max-h-36 overflow-y-auto">
                              {skill.outline.map((sec, idx) => (
                                <li
                                  key={sec.id}
                                  className="text-xs text-[var(--jx-text-3)] leading-relaxed flex items-start gap-1.5"
                                >
                                  <span className="font-mono text-[11px] shrink-0 pt-0.5">
                                    {idx + 1}.
                                  </span>
                                  <span className="break-words">{sec.title}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      {/* Item Actions: Select, Rename, Replace file, Delete */}
                      {!isRenaming && !isConfirmingDelete && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[var(--jx-border)]">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectSkill(skill);
                              onClose();
                            }}
                            className="min-h-[44px] px-3 rounded-lg bg-[var(--jx-surface)] border border-[var(--jx-border)] text-xs font-semibold text-[var(--jx-text)] hover:border-[var(--jx-accent)]/60"
                          >
                            {isSelected ? 'Selected' : 'Select'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenameDraft(skill.name);
                              setRenamingId(skill.id);
                              setConfirmDeleteId(null);
                            }}
                            className="min-h-[44px] px-3 rounded-lg bg-[var(--jx-surface)] border border-[var(--jx-border)] text-xs font-medium text-[var(--jx-text-2)] hover:text-[var(--jx-text)] inline-flex items-center gap-1.5"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Rename</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReplaceTarget(skill);
                              setUploadOpen(true);
                            }}
                            className="min-h-[44px] px-3 rounded-lg bg-[var(--jx-surface)] border border-[var(--jx-border)] text-xs font-medium text-[var(--jx-text-2)] hover:text-[var(--jx-text)] inline-flex items-center gap-1.5"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>Replace file</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(skill.id)}
                            aria-label={`Delete ${skill.name}`}
                            className="min-h-[44px] min-w-[44px] ml-auto px-2.5 rounded-lg bg-[var(--jx-surface)] border border-[var(--jx-border)] text-xs font-medium text-rose-500 hover:bg-rose-500/10 flex items-center justify-center"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}

                      {/* Confirm Delete Dialog */}
                      {isConfirmingDelete && (
                        <div className="pt-2 border-t border-rose-500/25 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs text-rose-500 font-medium">
                            Delete &ldquo;{skill.name}&rdquo; from this device?
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="min-h-[44px] px-3 rounded-lg bg-[var(--jx-surface)] border border-[var(--jx-border)] text-xs font-medium text-[var(--jx-text-2)]"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={deletingId === skill.id}
                              onClick={() => void handleConfirmDelete(skill)}
                              className="min-h-[44px] px-3 rounded-lg bg-rose-500/15 border border-rose-500/30 text-xs font-semibold text-rose-500"
                            >
                              {deletingId === skill.id ? 'Deleting...' : 'Delete'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Sticky Footer */}
          <div
            className="px-4 sm:px-5 py-3.5 border-t border-[var(--jx-border)] flex items-center justify-between gap-3 shrink-0 bg-[var(--jx-surface)]"
            style={{ paddingBottom: 'max(14px, env(safe-area-inset-bottom))' }}
          >
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] text-xs font-medium text-[var(--jx-text-2)] hover:text-[var(--jx-text)]"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => {
                setReplaceTarget(null);
                setUploadOpen(true);
              }}
              className="min-h-[44px] px-4 rounded-xl jexra-gradient text-xs font-semibold inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)]"
            >
              <Plus className="w-4 h-4" />
              <span>Upload Skill</span>
            </button>
          </div>
        </div>
      </div>

      {uploadOpen && (
        <SkillUploadSheet
          open={uploadOpen}
          replaceTarget={replaceTarget}
          onClose={() => {
            setUploadOpen(false);
            setReplaceTarget(null);
          }}
          onSaved={(saved) => {
            onSelectSkill(saved);
            setUploadOpen(false);
            setReplaceTarget(null);
            onClose();
          }}
        />
      )}
    </>
  );
}
