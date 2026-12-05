'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  FileText,
  Upload,
  X,
} from 'lucide-react';
import {
  deleteSkillSections,
  putSkillMeta,
  putSkillSectionsBatch,
} from '@/lib/cryptoVault';
import {
  checkDeviceStorageForSkill,
  createSkillId,
  formatSkillBytes,
  SKILL_NAME_MAX,
  validateSkillName,
} from '@/lib/skills';
import { processAndSaveSkillFiles } from '@/lib/skillsWorkerClient';
import type { SkillMetaRecord } from '@/lib/types';
import { useAppStore } from '@/store/useAppStore';

interface SkillUploadSheetProps {
  open: boolean;
  replaceTarget?: SkillMetaRecord | null;
  onClose: () => void;
  onSaved: (skill: SkillMetaRecord) => void;
}

export function SkillUploadSheet({
  open,
  replaceTarget,
  onClose,
  onSaved,
}: SkillUploadSheetProps) {
  const upsertSkillInStore = useAppStore((s) => s.upsertSkillInStore);
  const addToast = useAppStore((s) => s.addToast);

  const isReplaceMode = Boolean(replaceTarget);
  const [name, setName] = useState(replaceTarget?.name ?? '');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressLabel, setProgressLabel] = useState('');
  const [savedMeta, setSavedMeta] = useState<SkillMetaRecord | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleFilesChosen = useCallback((files: FileList | File[] | null) => {
    if (!files) return;
    const arr = Array.from(files).filter((f) => f && f.size >= 0);
    if (arr.length === 0) return;

    setSelectedFiles(arr);
    setErrorMsg('');
    setSavedMeta(null);

    if (!isReplaceMode) {
      setName((prev) => {
        if (prev.trim()) return prev;
        const firstBase = arr[0].name.replace(/\.[^.]+$/, '').trim();
        return firstBase.slice(0, SKILL_NAME_MAX);
      });
    }
  }, [isReplaceMode]);

  const handleCancelUpload = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSaving(false);
    setProgressPct(0);
    setProgressLabel('');
  }, []);

  if (!open) return null;

  const totalSelectedBytes = selectedFiles.reduce((sum, f) => sum + (f.size || 0), 0);
  const activeOutline = savedMeta?.outline ?? replaceTarget?.outline ?? [];

  const handleSave = async () => {
    setErrorMsg('');

    const effectiveName = isReplaceMode ? replaceTarget!.name : name;
    const nameCheck = validateSkillName(effectiveName);
    if (!nameCheck.valid) {
      setErrorMsg(nameCheck.error || 'Skill name is required.');
      return;
    }

    if (selectedFiles.length === 0) {
      setErrorMsg('Choose at least one text or Markdown file.');
      return;
    }

    const storageCheck = await checkDeviceStorageForSkill(totalSelectedBytes);
    if (!storageCheck.ok) {
      setErrorMsg(storageCheck.message);
      return;
    }

    const skillId = replaceTarget?.id ?? createSkillId();
    const controller = new AbortController();
    abortRef.current = controller;

    setSaving(true);
    setProgressPct(2);
    setProgressLabel('Reading file...');

    try {
      if (isReplaceMode) {
        await deleteSkillSections(skillId);
      }

      const { meta } = await processAndSaveSkillFiles({
        skillId,
        name: nameCheck.normalized,
        files: selectedFiles,
        createdAt: replaceTarget?.createdAt,
        signal: controller.signal,
        onProgress: (p) => {
          setProgressPct(p.percent);
          setProgressLabel(
            p.phase === 'saving'
              ? 'Saving sections to this device...'
              : `Reading ${p.fileName} (${p.percent}%)`
          );
        },
        saveBatch: async (sections) => {
          await putSkillSectionsBatch(sections);
        },
        saveMeta: async (m) => {
          await putSkillMeta(m);
        },
        cleanupOnCancel: async (id) => {
          if (!isReplaceMode) {
            await deleteSkillSections(id);
          }
        },
      });

      upsertSkillInStore(meta);
      setSavedMeta(meta);
      setOutlineOpen(false);
      addToast({
        type: 'success',
        title: isReplaceMode ? `Updated "${meta.name}"` : `Saved "${meta.name}"`,
        message: `${meta.sectionCount} ${meta.sectionCount === 1 ? 'section' : 'sections'} stored on this device.`,
      });
      onSaved(meta);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        addToast({ type: 'info', title: 'Upload cancelled' });
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Could not save this Skill.';
      setErrorMsg(message);
    } finally {
      abortRef.current = null;
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="skill-upload-title"
    >
      <div className="w-full sm:max-w-lg max-h-[90dvh] rounded-t-[20px] sm:rounded-[20px] bg-[var(--jx-surface)] border border-[var(--jx-border)] flex flex-col overflow-hidden shadow-2xl transition-all duration-200 ease-out">
        {/* Drag handle */}
        <div className="pt-2.5 pb-1 flex justify-center sm:hidden shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-[var(--jx-border)]" />
        </div>

        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--jx-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="skill-upload-title"
              className="text-base font-display font-semibold text-[var(--jx-text)] leading-relaxed"
            >
              {isReplaceMode ? `Replace file · ${replaceTarget?.name}` : 'Upload Skill'}
            </h2>
            <p className="text-xs text-[var(--jx-text-3)]">
              Skills are stored on this device
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (saving) handleCancelUpload();
              onClose();
            }}
            aria-label="Close upload sheet"
            className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--jx-surface-2)] text-[var(--jx-text-2)] hover:text-[var(--jx-text)] flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {!isReplaceMode && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="skill-name-input"
                  className="text-xs font-medium text-[var(--jx-text-2)]"
                >
                  Skill name
                </label>
                <span className="font-mono text-[11px] text-[var(--jx-text-3)]">
                  {name.length}/{SKILL_NAME_MAX}
                </span>
              </div>
              <input
                id="skill-name-input"
                type="text"
                maxLength={SKILL_NAME_MAX}
                value={name}
                disabled={saving}
                onChange={(e) => {
                  setName(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                placeholder="e.g. Bengali Science Explainer"
                className="w-full min-h-[44px] rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] px-3.5 text-sm text-[var(--jx-text)] placeholder-[var(--jx-text-3)] focus:outline-none focus:ring-2 focus:ring-[var(--jx-accent)] disabled:opacity-60"
              />
            </div>
          )}

          {/* File picker / Drop zone */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-[var(--jx-text-2)]">
              Skill file(s)
            </span>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".md,.markdown,.txt,text/plain,text/markdown,*/*"
              onChange={(e) => {
                handleFilesChosen(e.target.files);
                if (fileInputRef.current) fileInputRef.current.value = '';
              }}
              className="hidden"
            />
            <button
              type="button"
              disabled={saving}
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                if (!saving) setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (!saving) handleFilesChosen(e.dataTransfer.files);
              }}
              className={`w-full min-h-[120px] rounded-2xl border-2 border-dashed p-5 flex flex-col items-center justify-center gap-2 text-center transition-colors duration-200 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)] disabled:opacity-60 ${
                dragOver
                  ? 'border-[var(--jx-accent)] bg-[var(--jx-accent)]/10'
                  : 'border-[var(--jx-border)] bg-[var(--jx-surface-2)] hover:border-[var(--jx-accent)]/60'
              }`}
            >
              <Upload className="w-5 h-5 text-[var(--jx-accent)]" />
              <span className="text-sm font-medium text-[var(--jx-text)]">
                {selectedFiles.length > 0
                  ? 'Choose different file(s)'
                  : 'Tap to choose or drop text files'}
              </span>
              <span className="text-xs text-[var(--jx-text-3)] leading-relaxed">
                Supports .md, .markdown, .txt, or any UTF-8 plain text file
              </span>
            </button>
          </div>

          {/* Chosen file list */}
          {selectedFiles.length > 0 && (
            <div className="rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] p-3 space-y-2">
              <div className="flex items-center justify-between text-xs text-[var(--jx-text-2)]">
                <span className="font-medium text-[var(--jx-text)]">
                  {selectedFiles.length} {selectedFiles.length === 1 ? 'file' : 'files'} selected
                </span>
                <span className="font-mono text-[var(--jx-text-3)]">
                  {formatSkillBytes(totalSelectedBytes)}
                </span>
              </div>
              <ul className="space-y-1 max-h-28 overflow-y-auto">
                {selectedFiles.map((f, idx) => (
                  <li
                    key={`${f.name}-${idx}`}
                    className="flex items-center justify-between gap-2 text-xs text-[var(--jx-text-2)]"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-[var(--jx-accent)] shrink-0" />
                      <span className="truncate">{f.name}</span>
                    </span>
                    <span className="font-mono text-[11px] text-[var(--jx-text-3)] shrink-0">
                      {formatSkillBytes(f.size)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Processing Progress */}
          {saving && (
            <div className="rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-[var(--jx-text)] truncate">
                  {progressLabel || 'Processing Skill...'}
                </span>
                <span className="font-mono text-[var(--jx-text-2)] shrink-0">
                  {progressPct}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--jx-border)] overflow-hidden">
                <div
                  className="h-1.5 jexra-gradient transition-all duration-150 ease-out"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Extracted Sections Preview Toggle (after save or when inspecting existing replaceTarget) */}
          {activeOutline.length > 0 && !saving && (
            <div className="rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] overflow-hidden">
              <button
                type="button"
                onClick={() => setOutlineOpen((prev) => !prev)}
                aria-expanded={outlineOpen}
                className="w-full min-h-[44px] px-3.5 py-2 flex items-center justify-between gap-2 text-xs font-medium text-[var(--jx-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)]"
              >
                <span className="inline-flex items-center gap-2">
                  {savedMeta && <Check className="w-3.5 h-3.5 text-[var(--jx-accent)]" />}
                  <span>
                    {activeOutline.length}{' '}
                    {activeOutline.length === 1 ? 'section' : 'sections'} found
                  </span>
                </span>
                {outlineOpen ? (
                  <ChevronUp className="w-4 h-4 text-[var(--jx-text-3)]" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[var(--jx-text-3)]" />
                )}
              </button>

              {outlineOpen && (
                <ul className="border-t border-[var(--jx-border)] px-3.5 py-2.5 space-y-1.5 max-h-44 overflow-y-auto">
                  {activeOutline.map((item, idx) => (
                    <li
                      key={item.id}
                      className="text-xs text-[var(--jx-text-2)] leading-relaxed flex items-start gap-2"
                    >
                      <span className="font-mono text-[11px] text-[var(--jx-text-3)] shrink-0 pt-0.5">
                        {idx + 1}.
                      </span>
                      <span className="break-words">{item.title}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Plain Error Banner */}
          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/10 border border-rose-500/25 p-3 flex items-start gap-2 text-xs text-rose-500 dark:text-rose-400 leading-relaxed"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <div
          className="px-4 sm:px-5 py-3.5 border-t border-[var(--jx-border)] flex items-center justify-end gap-2.5 shrink-0 bg-[var(--jx-surface)]"
          style={{ paddingBottom: 'max(14px, env(safe-area-inset-bottom))' }}
        >
          {saving ? (
            <button
              type="button"
              onClick={handleCancelUpload}
              className="min-h-[44px] px-4 rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] text-xs font-semibold text-[var(--jx-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)]"
            >
              Cancel
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-4 rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] text-xs font-medium text-[var(--jx-text-2)] hover:text-[var(--jx-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={selectedFiles.length === 0 || (!isReplaceMode && !name.trim())}
                onClick={() => void handleSave()}
                className="min-h-[44px] px-5 rounded-xl jexra-gradient text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jx-accent)]"
              >
                Save Skill
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
