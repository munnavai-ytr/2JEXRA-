import type {
  GeneratedVideoCodeDocument,
  GeneratedVideoScenePlan,
} from '@/lib/codeVideoSchema';
import type { InputAnalysis } from '@/lib/engine/analysis';
import type { QualityMode } from '@/lib/types';

export interface QualityStrategyConfig {
  mode: QualityMode;
  label: string;
  /** Budget multiplier applied on top of GlobalDeadline.forTargetSeconds */
  deadlineMultiplier: number;
  plan: {
    maxOutputTokens: number;
    temperature: number;
    requireDeepDirection: boolean;
    computeRecommendedSceneCount: (analysis: InputAnalysis) => number;
  };
  codegen: {
    maxOutputTokens: number;
    temperature: number;
    requireLayeredDepth: boolean;
    requireCustomVisualizers: boolean;
  };
  verification: {
    sampleAllSceneMidpoints: boolean;
    maxRepairAttempts: number;
  };
  refinement: {
    enabled: boolean;
    minRemainingBudgetMs: number;
    maxOutputTokens: number;
    temperature: number;
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export const QUALITY_STRATEGIES: Record<QualityMode, QualityStrategyConfig> = {
  fast: {
    mode: 'fast',
    label: 'Fast',
    deadlineMultiplier: 1.0,
    plan: {
      maxOutputTokens: 3072,
      temperature: 0.35,
      requireDeepDirection: false,
      computeRecommendedSceneCount: (analysis) => {
        const base = Math.round(analysis.targetSeconds / 5.5);
        const complexBump = analysis.isScript && analysis.wordCount > 90 ? 1 : 0;
        return clamp(base + complexBump, 3, 8);
      },
    },
    codegen: {
      maxOutputTokens: 12288,
      temperature: 0.3,
      requireLayeredDepth: false,
      requireCustomVisualizers: false,
    },
    verification: {
      sampleAllSceneMidpoints: true,
      maxRepairAttempts: 2,
    },
    refinement: {
      enabled: false,
      minRemainingBudgetMs: 0,
      maxOutputTokens: 0,
      temperature: 0,
    },
  },
  best: {
    mode: 'best',
    label: 'Best',
    deadlineMultiplier: 1.35,
    plan: {
      maxOutputTokens: 4096,
      temperature: 0.4,
      requireDeepDirection: true,
      computeRecommendedSceneCount: (analysis) => {
        const base = Math.round(analysis.targetSeconds / 4.5);
        const densityBump = analysis.wordCount > 110 ? 1 : 0;
        return clamp(base + densityBump, 4, 12);
      },
    },
    codegen: {
      maxOutputTokens: 16384,
      temperature: 0.32,
      requireLayeredDepth: true,
      requireCustomVisualizers: true,
    },
    verification: {
      sampleAllSceneMidpoints: true,
      maxRepairAttempts: 2,
    },
    refinement: {
      enabled: true,
      minRemainingBudgetMs: 14_000,
      maxOutputTokens: 16384,
      temperature: 0.25,
    },
  },
};

export function resolveQualityMode(
  explicit?: QualityMode,
  settingsQuality?: QualityMode,
  legacyReviewWithAi?: boolean
): QualityMode {
  if (explicit === 'fast' || explicit === 'best') return explicit;
  if (settingsQuality === 'fast' || settingsQuality === 'best') return settingsQuality;
  return legacyReviewWithAi ? 'best' : 'fast';
}

export function getQualityStrategy(mode: QualityMode): QualityStrategyConfig {
  return QUALITY_STRATEGIES[mode];
}

export interface CodeCraftDiagnostic {
  score: number;
  weaknesses: string[];
  strengths: string[];
  missingSceneTimingChecks: string[];
}

/**
 * Pure static-structural quality audit of generated Canvas 2D rendering code.
 * Runs in both browser and Node.js to spot concrete craft gaps (frozen scenes,
 * unscaled hardcoded coordinates, missing transitions, low visual variety, etc.)
 * without inventing fake visual pass claims.
 */
export function inspectGeneratedCodeCraft(
  doc: GeneratedVideoCodeDocument
): CodeCraftDiagnostic {
  const code = doc.code || '';
  const scenes: GeneratedVideoScenePlan[] = doc.plan?.scenes || [];
  const weaknesses: string[] = [];
  const strengths: string[] = [];
  const missingSceneTimingChecks: string[] = [];
  let score = 100;

  // 1. Check whether code handles all planned scenes (either via h.segment or explicit state.t timing comparisons)
  const usesSegmentHelper = /\bh\.segment\s*\(/.test(code);
  const usesStateTimeComparisons = /\bstate\.t\b/.test(code);
  if (!usesSegmentHelper && !usesStateTimeComparisons && scenes.length > 1) {
    weaknesses.push(
      'Code does not partition the timeline across planned scenes via h.segment(state.t, start, end).'
    );
    score -= 22;
  } else {
    strengths.push('Timeline segmented cleanly across planned scenes.');
  }

  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    const startRegex = new RegExp(`\\b${Math.round(s.startSec)}\\b`);
    const endRegex = new RegExp(`\\b${Math.round(s.endSec)}\\b`);
    const hasStart =
      code.includes(String(s.startSec)) && startRegex.test(code);
    const hasEnd =
      code.includes(String(s.endSec)) || endRegex.test(code);
    if ((!usesStateTimeComparisons && !usesSegmentHelper) || (!hasStart && !hasEnd)) {
      if (scenes.length > 1) {
        missingSceneTimingChecks.push(`${s.id} (${s.startSec}s-${s.endSec}s)`);
      }
    }
  }
  if (missingSceneTimingChecks.length > Math.max(1, Math.floor(scenes.length / 2))) {
    weaknesses.push(
      `Several planned scenes appear absent or merged awkwardly in timing checks: ${missingSceneTimingChecks.join(', ')}.`
    );
    score -= 16;
  }

  // 2. Check responsive scaling (480p / 720p / 1080p and 9:16 / 16:9 / 1:1 / 4:5 parity)
  const usesResponsiveScale =
    /\bstate\.scale\b/.test(code) || /\bstate\.minDim\b/.test(code);
  if (!usesResponsiveScale) {
    weaknesses.push(
      'Code does not scale sizes using state.scale or state.minDim; layout may break or clip on 480p/1080p or differing aspect ratios.'
    );
    score -= 18;
  } else {
    strengths.push('Uses responsive state.scale / state.minDim sizing.');
  }

  // 3. Check motion variety & easing
  const easingMatches = code.match(/\bh\.ease\.[a-zA-Z0-9_]+/g) || [];
  const uniqueEasings = new Set(easingMatches).size;
  if (uniqueEasings === 0 && !/\bsmoothstep\b|\blerp\b/.test(code)) {
    weaknesses.push('No smooth easing curves (h.ease.*) used for entrance/exit motion.');
    score -= 14;
  } else if (uniqueEasings >= 2) {
    strengths.push(`Uses ${uniqueEasings} distinct easing curves.`);
  }

  // 4. Check transitions & fades / transforms / clipping reveals
  const hasOpacityOrTransition =
    /\bglobalAlpha\b/.test(code) || /\bclip\s*\(/.test(code) || /\btranslate\s*\(/.test(code);
  if (!hasOpacityOrTransition && scenes.length > 1) {
    weaknesses.push(
      'Missing globalAlpha fades, clip reveals, or transform choreography for scene transitions.'
    );
    score -= 12;
  }

  // 5. Check custom Canvas 2D visual craft (paths, curves, shapes, charts — not text-only slides)
  const drawPrimitives =
    (code.match(/\b(?:arc|bezierCurveTo|quadraticCurveTo|fillRoundRect|roundRectPath|lineTo|strokeRect)\b/g) || [])
      .length;
  if (drawPrimitives < Math.max(2, scenes.length)) {
    weaknesses.push(
      'Low geometric/visual richness relative to scene count (risk of text-only card slides).'
    );
    score -= 15;
  } else {
    strengths.push('Contains rich Canvas 2D geometric/diagram drawing primitives.');
  }

  // 6. Low-end device discipline
  if (/\bshadowBlur\b/.test(code) && !/\blowEndMode\b/.test(code)) {
    weaknesses.push(
      'Uses ctx.shadowBlur without checking state.lowEndMode for mobile export performance.'
    );
    score -= 6;
  }

  // 7. Approved uploaded asset check
  if (
    doc.meta.uploadedImageId &&
    !code.includes('drawAssetCover') &&
    !code.includes('drawAssetContain')
  ) {
    weaknesses.push(
      `Project includes uploaded image "${doc.meta.uploadedImageId}" but code never draws it via h.drawAssetCover / h.drawAssetContain.`
    );
    score -= 15;
  }

  return {
    score: clamp(Math.round(score), 0, 100),
    weaknesses,
    strengths,
    missingSceneTimingChecks,
  };
}
