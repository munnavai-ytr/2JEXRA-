'use client';

import { useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import type { LegacySkillSnapshot, SkillBrief } from '@/lib/types';

interface ProjectSkillDetailsModalProps {
  open: boolean;
  skillName?: string | null;
  skillBrief?: SkillBrief | null;
  legacySnapshot?: LegacySkillSnapshot | null;
  originalText?: string;
  polishedText?: string;
  onClose: () => void;
  onGenerateWithoutSkill?: () => void;
}

const FIT_LABELS: Record<'high' | 'medium' | 'low', string> = {
  high: 'High fit',
  medium: 'Good fit',
  low: 'Low fit',
};

export function ProjectSkillDetailsModal({
  open,
  skillName,
  skillBrief,
  legacySnapshot,
  originalText,
  polishedText,
  onClose,
  onGenerateWithoutSkill,
}: ProjectSkillDetailsModalProps) {
  const effectivePolished = polishedText || skillBrief?.polishedText || '';
  const [activeTab, setActiveTab] = useState<'polished' | 'original'>(
    effectivePolished ? 'polished' : 'original'
  );

  if (!open) return null;

  const displayName = skillName || legacySnapshot?.name || 'Skill used';
  const hasPolished = Boolean(effectivePolished.trim());
  const hasOriginal = Boolean(originalText?.trim());
  const fit = skillBrief?.fit;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-skill-details-title"
    >
      <div className="w-full sm:max-w-xl max-h-[90dvh] rounded-t-[20px] sm:rounded-[20px] bg-[var(--jx-surface)] border border-[var(--jx-border)] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--jx-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-[var(--jx-accent)] shrink-0" />
            <h2
              id="project-skill-details-title"
              className="text-base font-display font-semibold text-[var(--jx-text)] leading-relaxed break-words"
            >
              Skill used: {displayName}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close details"
            className="min-h-[44px] min-w-[44px] rounded-xl bg-[var(--jx-surface-2)] text-[var(--jx-text-2)] hover:text-[var(--jx-text)] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {skillBrief ? (
            <div className="rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[var(--jx-text)]">
                  {displayName}
                </span>
                {fit && (
                  <span
                    className={`font-semibold ${
                      fit === 'low'
                        ? 'text-amber-500'
                        : 'text-[var(--jx-accent)]'
                    }`}
                  >
                    {FIT_LABELS[fit]}
                  </span>
                )}
              </div>

              <p className="text-xs text-[var(--jx-text-2)] leading-relaxed">
                {skillBrief.howApplied}
              </p>

              {fit === 'low' && (
                <p className="text-xs text-amber-500 leading-relaxed">
                  This Skill didn&apos;t match your request closely, so the AI focused on keeping your original story clear.
                </p>
              )}

              {(skillBrief.direction.tone ||
                skillBrief.direction.structure ||
                skillBrief.direction.pacing) && (
                <div className="pt-2 border-t border-[var(--jx-border)] space-y-1 text-xs text-[var(--jx-text-3)] leading-relaxed">
                  {skillBrief.direction.tone && (
                    <p>
                      <span className="text-[var(--jx-text-2)] font-medium">Tone:</span>{' '}
                      {skillBrief.direction.tone}
                    </p>
                  )}
                  {skillBrief.direction.structure && (
                    <p>
                      <span className="text-[var(--jx-text-2)] font-medium">Structure:</span>{' '}
                      {skillBrief.direction.structure}
                    </p>
                  )}
                  {skillBrief.direction.pacing && (
                    <p>
                      <span className="text-[var(--jx-text-2)] font-medium">Pacing:</span>{' '}
                      {skillBrief.direction.pacing}
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : legacySnapshot ? (
            <div className="rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] p-3.5 space-y-1.5">
              <p className="text-xs font-semibold text-[var(--jx-text)]">
                {legacySnapshot.name}
              </p>
              {legacySnapshot.polishingPrompt && (
                <p className="text-xs text-[var(--jx-text-2)] leading-relaxed whitespace-pre-wrap">
                  {legacySnapshot.polishingPrompt}
                </p>
              )}
            </div>
          ) : null}

          <div
            role="tablist"
            aria-label="Text version"
            className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'polished'}
              onClick={() => setActiveTab('polished')}
              className={`min-h-[44px] rounded-lg text-xs font-semibold transition-colors ${
                activeTab === 'polished'
                  ? 'bg-[var(--jx-surface)] text-[var(--jx-text)] shadow-sm'
                  : 'text-[var(--jx-text-2)] hover:text-[var(--jx-text)]'
              }`}
            >
              View polished
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'original'}
              onClick={() => setActiveTab('original')}
              className={`min-h-[44px] rounded-lg text-xs font-semibold transition-colors ${
                activeTab === 'original'
                  ? 'bg-[var(--jx-surface)] text-[var(--jx-text)] shadow-sm'
                  : 'text-[var(--jx-text-2)] hover:text-[var(--jx-text)]'
              }`}
            >
              View original
            </button>
          </div>

          <div
            role="tabpanel"
            className="rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] p-4 max-h-64 overflow-y-auto text-sm leading-relaxed text-[var(--jx-text)] whitespace-pre-wrap"
          >
            {activeTab === 'polished' ? (
              hasPolished ? (
                effectivePolished
              ) : (
                <span className="text-xs text-[var(--jx-text-3)]">
                  Polished text was not applied on this run (original text was used directly).
                </span>
              )
            ) : hasOriginal ? (
              originalText
            ) : (
              <span className="text-xs text-[var(--jx-text-3)]">
                Original text is not stored for this project.
              </span>
            )}
          </div>
        </div>

        <div className="px-4 sm:px-5 py-3.5 border-t border-[var(--jx-border)] flex flex-wrap items-center justify-end gap-2.5 shrink-0">
          {onGenerateWithoutSkill && (
            <button
              type="button"
              onClick={onGenerateWithoutSkill}
              className="min-h-[44px] px-4 rounded-xl bg-[var(--jx-surface-2)] border border-[var(--jx-border)] text-xs font-semibold text-[var(--jx-text)] hover:opacity-90"
            >
              Generate without Skill
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl jexra-gradient text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
