import {
  GeneratedVideoCodeDocument,
  GeneratedVideoCodeDocumentSchema,
  GeneratedVideoScenePlan,
} from '@/lib/codeVideoSchema';
import {
  CodeCraftDiagnostic,
  getQualityStrategy,
  inspectGeneratedCodeCraft,
  QualityStrategyConfig,
  resolveQualityMode,
} from '@/lib/codeVideo/qualityStrategy';
import {
  SandboxVerificationSummary,
  verifyCodeInSandbox,
} from '@/lib/codeVideo/sandboxRuntime';
import { validateGeneratedVideoCode } from '@/lib/codeVideo/validator';
import { loadUploadedImageBlob } from '@/lib/cryptoVault';
import { analyzeEngineInput, InputAnalysis } from '@/lib/engine/analysis';
import {
  fontForLanguageAndLook,
  formatLooksForPrompt,
  LOOK_IDS,
  pickNonRepeatingLook,
  rememberLookUsed,
  resolveLook,
} from '@/lib/engine/looks';
import { LlmBadResponseError, LlmContentPart } from '@/lib/llm/provider';
import { getDimensionsForAspect } from '@/lib/sceneSchema';
import type { SkillBrief } from '@/lib/types';
import { formatSkillBriefForPlanner } from '@/services/skills/skillDirector';
import { useAppStore } from '@/store/useAppStore';
import {
  runSkillDirectorBeforeGeneration,
  type GenerateVideoInput,
  type SkillGenerationUsage,
  type VideoPlan,
} from './index';
import {
  callGeminiJsonWithRecovery,
  executeStreamTextCall,
  GlobalDeadline,
  ReportAccumulator,
  resolveProvider,
} from './reliableGemini';

interface PlannedCodeVideoSpec {
  title: string;
  look: string;
  accent?: string;
  summary: string;
  visualStyle: string;
  scenes: GeneratedVideoScenePlan[];
}

const VIDEO_PLAN_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  required: ['title', 'look', 'summary', 'visualStyle', 'scenes'],
  properties: {
    title: { type: 'STRING' },
    look: { type: 'STRING', enum: LOOK_IDS },
    accent: { type: 'STRING' },
    summary: { type: 'STRING' },
    visualStyle: { type: 'STRING' },
    scenes: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: [
          'id',
          'title',
          'startSec',
          'endSec',
          'visualConcept',
          'purpose',
          'primarySubject',
          'motionDirection',
          'transitionDirection',
        ],
        properties: {
          id: { type: 'STRING' },
          title: { type: 'STRING' },
          startSec: { type: 'NUMBER' },
          endSec: { type: 'NUMBER' },
          visualConcept: { type: 'STRING' },
          narration: { type: 'STRING' },
          purpose: { type: 'STRING' },
          scriptSegment: { type: 'STRING' },
          primarySubject: { type: 'STRING' },
          supportingElements: {
            type: 'ARRAY',
            items: { type: 'STRING' },
          },
          compositionDirection: { type: 'STRING' },
          motionDirection: { type: 'STRING' },
          transitionDirection: { type: 'STRING' },
          onScreenText: { type: 'STRING' },
        },
      },
    },
  },
};

function sanitizeHex(val: string | undefined, fallback: string): string {
  if (!val) return fallback;
  const clean = val.trim();
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(clean) ? clean : fallback;
}

function cleanOptionalText(val: unknown, maxLen = 280): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : undefined;
}

function normalizeSupportingElements(val: unknown): string[] | undefined {
  if (!Array.isArray(val)) return undefined;
  const items = val
    .map((v) => (typeof v === 'string' ? v.trim().slice(0, 120) : ''))
    .filter(Boolean)
    .slice(0, 6);
  return items.length > 0 ? items : undefined;
}

function normalizePlannedScenes(
  rawScenes: Array<Partial<GeneratedVideoScenePlan>>,
  targetSeconds: number,
  fallbackTitle: string
): GeneratedVideoScenePlan[] {
  const valid = rawScenes.filter(
    (s) => s && typeof s.title === 'string' && s.title.trim().length > 0
  );
  if (valid.length === 0) {
    return [
      {
        id: 'scene_1',
        title: fallbackTitle,
        startSec: 0,
        endSec: targetSeconds,
        visualConcept: 'Bold animated title card with geometric motion background',
        purpose: 'hook',
        primarySubject: 'Layered geometric centerpiece framing the title',
        motionDirection: 'Ease-out entrance zoom, subtle ambient drift, smooth end fade',
        transitionDirection: 'Cross-dissolve fade out',
      },
    ];
  }

  // Re-normalize durations so scenes tile [0, targetSeconds] seamlessly with no gaps or overlaps
  const weights = valid.map((s) => {
    const start = typeof s.startSec === 'number' ? s.startSec : 0;
    const end = typeof s.endSec === 'number' ? s.endSec : start + 4;
    return Math.max(1.5, end - start);
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0) || valid.length * 4;

  const fallbackPurposes = ['hook', 'setup', 'evidence', 'insight', 'cta'];
  const fallbackTransitions = [
    'Directional slide-wipe with opacity blend',
    'Circular iris/clip reveal',
    'Zoom scale bridge into next focal point',
    'Diagonal curtain wipe',
  ];

  let cursor = 0;
  return valid.map((s, idx) => {
    const share = (weights[idx] / totalWeight) * targetSeconds;
    const startSec = Number(cursor.toFixed(2));
    const isLast = idx === valid.length - 1;
    const endSec = isLast
      ? Number(targetSeconds.toFixed(2))
      : Number(Math.min(targetSeconds, cursor + share).toFixed(2));
    cursor = endSec;
    const cleanTitle = s.title!.trim().slice(0, 80);
    const defaultPurpose =
      idx === 0
        ? 'hook'
        : isLast
          ? 'conclusion'
          : fallbackPurposes[idx % fallbackPurposes.length];

    return {
      id: cleanOptionalText(s.id, 40) || `scene_${idx + 1}`,
      title: cleanTitle,
      startSec,
      endSec: Math.max(startSec + 0.5, endSec),
      visualConcept:
        cleanOptionalText(s.visualConcept, 320) ||
        `Animated Canvas 2D composition illustrating ${cleanTitle}`,
      narration: cleanOptionalText(s.narration, 400),
      purpose: cleanOptionalText(s.purpose, 100) || defaultPurpose,
      scriptSegment: cleanOptionalText(s.scriptSegment, 320),
      primarySubject:
        cleanOptionalText(s.primarySubject, 180) ||
        cleanOptionalText(s.visualConcept, 140) ||
        cleanTitle,
      supportingElements: normalizeSupportingElements(s.supportingElements),
      compositionDirection: cleanOptionalText(s.compositionDirection, 220),
      motionDirection:
        cleanOptionalText(s.motionDirection, 220) ||
        'Staggered ease-out entrance, continuous focal motion, clean exit blend',
      transitionDirection:
        cleanOptionalText(s.transitionDirection, 140) ||
        fallbackTransitions[idx % fallbackTransitions.length],
      onScreenText: cleanOptionalText(s.onScreenText, 140),
    };
  });
}

async function loadImagePromptPart(
  uploadedImageId?: string
): Promise<{ part?: LlmContentPart; description?: string }> {
  if (!uploadedImageId || typeof window === 'undefined') return {};
  try {
    const stored = await loadUploadedImageBlob(uploadedImageId);
    if (!stored?.blob) return {};
    const arrayBuffer = await stored.blob.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    let binary = '';
    const chunkSize = 8192;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    const base64 = btoa(binary);
    return {
      part: {
        inlineData: {
          mimeType: stored.mimeType || 'image/png',
          data: base64,
        },
      },
      description: `User uploaded approved image asset id "${uploadedImageId}" (${stored.name}, ${stored.mimeType}). Render it with h.drawAssetCover(ctx, "${uploadedImageId}", x, y, w, h, radius) or h.drawAssetContain(...) inside relevant scenes.`,
    };
  } catch {
    return {};
  }
}

function buildRenderingContractSpec(): string {
  return `RENDERING CONTRACT (JavaScript + Canvas 2D — MUST FOLLOW EXACTLY):
Write self-contained pure ES5/ES6 JavaScript defining:
  function renderFrame(ctx, state, h) { ... }

Available in \`state\`:
- state.t: number (current time in seconds, 0 .. state.duration)
- state.duration: number (total video duration in seconds)
- state.progress: number (0..1)
- state.width: number (canvas width in px)
- state.height: number (canvas height in px)
- state.minDim: number (Math.min(width, height))
- state.scale: number (state.minDim / 720 — multiply pixel sizes/font sizes/strokes by this or use ratios of state.width/state.height so 480p, 720p, and 1080p render identically!)
- state.fps: number
- state.frame: number
- state.aspect: '9:16' | '16:9' | '1:1' | '4:5'
- state.lowEndMode: boolean (when true, keep particles <= 20 and avoid ctx.shadowBlur > 0)
- state.language: string ('en', 'bn', 'hi', 'ar')
- state.fontFamily: string
- state.palette: { bg0, bg1, bg2, surface, accent, accent2, text, muted }
- state.assets: object keyed by approved assetId (do NOT construct new Image())

Available pure helpers in \`h\`:
- h.clamp(v, min, max), h.lerp(a, b, t), h.invLerp(a, b, v), h.remap(v, inMin, inMax, outMin, outMax), h.smoothstep(e0, e1, x)
- h.segment(t, start, end) -> { active, localT, duration, progress } (progress is clamped 0..1 across [start, end])
- h.ease: { linear, inQuad, outQuad, inOutQuad, outCubic, inOutCubic, outQuart, outExpo, outBack, spring }
- h.rand(seed) -> deterministic 0..1 number, h.noise2D(x, y) -> deterministic 0..1 noise
- h.fmtNum(val, state.language) -> formats digits (converts digits to Bengali numerals when language === 'bn')
- h.rgba(hexColor, alpha), h.mixColor(hexA, hexB, t)
- h.roundRectPath(ctx, x, y, w, h, r)
- h.fillRoundRect(ctx, x, y, w, h, r, fillColor, strokeColor?, lineWidth?)
- h.gradientBg(ctx, w, h, [c1, c2, ...], angleDeg?)
- h.vignette(ctx, w, h, strength?)
- h.grid(ctx, w, h, step, color, alpha?)
- h.font(sizePx, weight?, family?) -> returns CSS font string using state.fontFamily
- h.wrapLines(ctx, text, maxWidth) -> string[]
- h.drawTextBlock(ctx, text, x, y, maxWidth, { fontSize, weight, lineHeight, align, vAlign, color, maxLines, shadow, shadowBlur, shadowY }) -> returns total height drawn
- h.drawKineticWords(ctx, text, x, y, maxWidth, progress, opts) -> reveals words progressively
- h.drawAssetCover(ctx, assetId, x, y, w, h, radius?), h.drawAssetContain(ctx, assetId, x, y, w, h, radius?)

CRITICAL SECURITY & DETERMINISM RULES:
1. ZERO DOM/browser/network globals: NEVER reference window, document, globalThis, self, parent, top, navigator, localStorage, indexedDB, fetch, XMLHttpRequest, WebSocket, eval, Function, import, importScripts, Worker, postMessage, setTimeout, setInterval, requestAnimationFrame, crypto, process, require, __proto__, constructor.
2. NEVER use unbounded while(true) or for(;;) loops.
3. Frame rendering MUST be 100% pure and deterministic as a function of \`state.t\` (no mutable module-level counters carried across frames; derive everything from \`state.t\` and \`h.segment(state.t, start, end)\`).
4. Every single scene from the plan MUST have rich visual motion graphics on Canvas 2D — animated geometric compositions, custom charts/bars/gauges/timelines/arcs/nodes/icons/diagrams drawn with Canvas 2D paths, layered depth/glows, smooth entrance & exit choreography (e.g. staggered slide, scale, clip-wipe transitions, overlapping fades), AND crisp high-contrast typography sized proportionally to \`state.minDim\` (headlines ~ 0.065 * minDim to 0.095 * minDim, body ~ 0.036 * minDim).
5. Always clip/stay inside safe margins (6% padding on all sides) so NO text or graphic is clipped off-screen in 9:16, 16:9, 1:1, or 4:5!
6. Return ONLY executable JavaScript code (no markdown explanation outside code). Make sure \`function renderFrame(ctx, state, h)\` is defined at top level.`;
}

function buildPlanPrompt(params: {
  input: GenerateVideoInput;
  analysis: InputAnalysis;
  strategy: QualityStrategyConfig;
  recommendedScenes: number;
  width: number;
  height: number;
  assetDescription?: string;
  skillBrief?: SkillBrief | null;
  skillName?: string | null;
}): string {
  const {
    input,
    analysis,
    strategy,
    recommendedScenes,
    width,
    height,
    assetDescription,
    skillBrief,
    skillName,
  } = params;

  const langRule =
    analysis.language === 'bn'
      ? 'Bengali — keep ALL titles, narration, scriptSegment, and onScreenText in natural Bengali script!'
      : `keep ALL titles, narration, scriptSegment, and onScreenText in ${analysis.language}`;

  const directionRequirements = strategy.plan.requireDeepDirection
    ? `BEST MODE DIRECTIVE — HIGH-CRAFT SCENE DIRECTION:
1. Extract a sharp opening hook, logical rising narrative beats, concrete metrics/facts, and an impactful conclusion directly grounded in the script/idea.
2. Assign EVERY scene distinct direction fields:
   - \`purpose\`: narrative role (hook, setup, evidence, comparison, process, climax, conclusion).
   - \`scriptSegment\`: exact phrase/facts from the user's brief covered here (do NOT lose numbers, names, or key claims).
   - \`primarySubject\`: bespoke central Canvas 2D visual metaphor/illustration/chart/diagram (e.g. "animated orbital telemetry ring", "3-column animated bar chart scaling upward", "split before-vs-after timeline").
   - \`supportingElements\`: 2–4 secondary graphic accents (floating chips, grid markers, callout lines, particles).
   - \`compositionDirection\`: spatial hierarchy (foreground focal placement, midground visual container, background ambient depth, safe margins for ${input.aspect}).
   - \`motionDirection\`: distinct entrance animation (slide/scale/clip-wipe), continuous mid-scene motion (rotation, wave pulse, count-up, parallax drift), and smooth exit beat.
   - \`transitionDirection\`: visual bridge into the next scene — DO NOT repeat the exact same transition two scenes in a row.
   - \`onScreenText\`: concise, readable display copy (max ~8–12 words so frames stay bold and uncluttered).
3. Never plan flat static text-only cards or consecutive scenes with identical layouts.`
    : `FAST MODE DIRECTIVE — FOCUSED STRUCTURED SCENE PLAN:
1. Preserve the user's exact topic, numbers, key facts, and language without fluff.
2. Give each scene a clear \`purpose\`, distinct \`primarySubject\` (real animated graphic/chart/diagram/icon, NEVER a static text slide), \`motionDirection\` (smooth entrance + ongoing subtle motion), \`transitionDirection\`, and punchy concise \`onScreenText\`.
3. Vary visual compositions across adjacent scenes so the video looks dynamic from start to finish.`;

  const skillBriefBlock = formatSkillBriefForPlanner(skillBrief, skillName);

  return `You are a Principal Motion Designer & Creative Video Director at JEXRA Studio.
Plan a bespoke animated 2D motion-graphics video in JavaScript Canvas 2D from the user's brief (${strategy.label} Mode).

USER BRIEF:
Title hint: "${input.title || ''}"
Mode: ${input.mode}
Detected Language: ${analysis.language} (${langRule})
Target Aspect Ratio: ${input.aspect} (${width}x${height})
Target Duration: ${analysis.targetSeconds} seconds
Recommended Scenes: ${recommendedScenes} scenes
Content:
"""
${analysis.sourceText.slice(0, 8000)}
"""
${assetDescription ? `\nUPLOADED IMAGE ASSET:\n${assetDescription}\n` : ''}${skillBriefBlock}

AVAILABLE VISUAL LOOKS (pick the best non-generic fit for this topic):
${formatLooksForPrompt()}

${directionRequirements}

TIMELINE RULES:
- Scene timings [startSec, endSec] must tile cleanly from 0 to ${analysis.targetSeconds} without gaps.
- Keep title concise and compelling in ${analysis.language}.`;
}

function serializeSceneForCodegen(
  s: GeneratedVideoScenePlan,
  index: number,
  deepDirection: boolean
): string {
  const lines = [
    `${index + 1}. [${s.startSec}s -> ${s.endSec}s] id="${s.id}" | "${s.title}" (${s.purpose || 'beat'})`,
    `   Visual Concept: ${s.visualConcept}`,
    `   Primary Subject: ${s.primarySubject || s.visualConcept}`,
  ];
  if (s.onScreenText) lines.push(`   On-Screen Copy: "${s.onScreenText}"`);
  if (s.scriptSegment) lines.push(`   Script Segment: ${s.scriptSegment}`);
  else if (s.narration) lines.push(`   Key Copy/Narration: ${s.narration}`);
  if (deepDirection) {
    if (s.supportingElements?.length) {
      lines.push(`   Supporting Elements: ${s.supportingElements.join('; ')}`);
    }
    if (s.compositionDirection) lines.push(`   Composition: ${s.compositionDirection}`);
  }
  if (s.motionDirection) lines.push(`   Motion: ${s.motionDirection}`);
  if (s.transitionDirection) lines.push(`   Transition Out: ${s.transitionDirection}`);
  return lines.join('\n');
}

function buildCodeGenerationPrompt(params: {
  title: string;
  language: string;
  aspect: string;
  width: number;
  height: number;
  totalDuration: number;
  visualStyle: string;
  palette: string[];
  fontFamily: string;
  assetDescription?: string;
  scenes: GeneratedVideoScenePlan[];
  strategy: QualityStrategyConfig;
  skillBrief?: SkillBrief | null;
  skillName?: string | null;
}): string {
  const {
    title,
    language,
    aspect,
    width,
    height,
    totalDuration,
    visualStyle,
    palette,
    fontFamily,
    assetDescription,
    scenes,
    strategy,
    skillBrief,
    skillName,
  } = params;

  const craftGuidance = strategy.codegen.requireLayeredDepth
    ? `BEST MODE VISUAL & MOTION CRAFT STANDARDS (REQUIRED):
- Multi-layer depth in every scene: (1) animated gradient/ambient parallax background -> (2) subtle geometric framing/grid or atmospheric depth (respect !state.lowEndMode) -> (3) bespoke animated primary visual subject (custom charts, gauges, node networks, timelines, icons drawn with Canvas 2D primitives) -> (4) high-contrast kinetic typography (\`h.drawKineticWords\` / staggered reveals) -> (5) foreground accent badges or pulse highlights.
- Use diverse easing curves (\`h.ease.outCubic\`, \`h.ease.outExpo\`, \`h.ease.spring\`, \`h.ease.inOutQuad\`) for distinct weight between background drifts, structural wipes, and snappy foreground entrances.
- Implement varied, non-repeating scene transitions (cross-fade, directional slide-wipe, clip-mask iris/curtain, zoom bridge) across the 0.35s scene transitions so consecutive cuts never feel repetitive.
- Ensure every planned scene renders clearly during its exact [startSec, endSec] interval with zero blank gaps, zero overflowing text, and continuous subtle mid-scene motion (rotation, wave oscillation, counter roll-up, parallax).`
    : `FAST MODE CRAFT STANDARDS (CLEAN & RESPONSIVE):
- Implement clean modular helpers (\`drawBg\`, and one focused \`drawScene1\`, \`drawScene2\`, ... per planned scene) with clear \`h.segment(state.t, start, end)\` partitioning.
- Pair every scene's concise headline/copy with purposeful animated Canvas 2D shapes, charts, bars, meters, or diagrams — NEVER plain text alone.
- Use smooth \`h.ease.outCubic\` / \`h.ease.outQuad\` entrances, subtle continuous motion, clean exit fades, and >= 6% safe padding on all edges.`;

  const skillBriefBlock = formatSkillBriefForPlanner(skillBrief, skillName);

  return `Write the complete, production-grade executable JavaScript Canvas 2D video renderer for this project (${strategy.label} Mode).

PROJECT SPEC:
Title: "${title}"
Language: ${language}
Aspect Ratio: ${aspect} (base design dimensions ${width}x${height})
Total Duration: ${totalDuration}s
Visual Style: ${visualStyle}
Palette (also available in state.palette):
  bg0=${palette[0]}, bg1=${palette[4]}, bg2=${palette[5]}, surface=${palette[6]}, accent=${palette[1]}, accent2=${palette[2]}, text=${palette[3]}, muted=${palette[7]}
Font Family: ${fontFamily}
${assetDescription ? `Approved Asset: ${assetDescription}` : 'Approved Assets: none'}${skillBriefBlock}

SCENE TIMELINE TO IMPLEMENT:
${scenes
  .map((s, i) => serializeSceneForCodegen(s, i, strategy.plan.requireDeepDirection))
  .join('\n\n')}

${buildRenderingContractSpec()}

${craftGuidance}

- Add a subtle, tasteful top or bottom timeline progress bar keeping >= 6% safe margins.
- Keep particle counts low and gate expensive \`ctx.shadowBlur\` behind \`if (!state.lowEndMode)\`.
- Output ONLY pure executable JavaScript code (no prose outside code).`;
}

interface CandidateEvaluation {
  validated: ReturnType<typeof validateGeneratedVideoCode>;
  craft: CodeCraftDiagnostic;
  sandbox: SandboxVerificationSummary;
  criticalStructuralErrors: string[];
  repairableFailure: boolean;
}

async function evaluateCandidate(
  doc: GeneratedVideoCodeDocument,
  options: { signal?: AbortSignal; sampleAllScenes: boolean }
): Promise<CandidateEvaluation> {
  const validated = validateGeneratedVideoCode(doc.code);
  const normalizedDoc: GeneratedVideoCodeDocument = {
    ...doc,
    code: validated.code || doc.code,
  };
  const craft = inspectGeneratedCodeCraft(normalizedDoc);

  const criticalStructuralErrors: string[] = [];
  if (
    normalizedDoc.meta.uploadedImageId &&
    !normalizedDoc.code.includes('drawAssetCover') &&
    !normalizedDoc.code.includes('drawAssetContain')
  ) {
    criticalStructuralErrors.push(
      `Uploaded image asset "${normalizedDoc.meta.uploadedImageId}" is not rendered via h.drawAssetCover or h.drawAssetContain.`
    );
  }

  const sandbox: SandboxVerificationSummary = validated.valid
    ? await verifyCodeInSandbox(normalizedDoc, {
        signal: options.signal,
        sampleAllScenes: options.sampleAllScenes,
      })
    : {
        staticPassed: false,
        visualStatus: 'failed',
        passed: false,
        errors: validated.errors,
        warnings: validated.warnings,
        renderedSamples: 0,
        animatedBetweenSamples: false,
        blankSamples: 0,
        edgeClipWarnings: 0,
        sampleChecks: [],
      };

  const repairableFailure =
    !validated.valid ||
    sandbox.visualStatus === 'failed' ||
    criticalStructuralErrors.length > 0;

  return {
    validated,
    craft,
    sandbox,
    criticalStructuralErrors,
    repairableFailure,
  };
}

function buildTargetedRepairPrompt(params: {
  evalResult: CandidateEvaluation;
  brokenCode: string;
  doc: GeneratedVideoCodeDocument;
  assetDescription?: string;
}): string {
  const { evalResult, brokenCode, doc, assetDescription } = params;
  const allErrors = Array.from(
    new Set([
      ...evalResult.validated.errors,
      ...evalResult.sandbox.errors,
      ...evalResult.criticalStructuralErrors,
    ])
  ).filter(Boolean);

  const failingCheckpoints = evalResult.sandbox.sampleChecks
    .filter((s) => !s.nonBlank || !s.dimensionsMatch)
    .map((s) => `${s.label} (t=${s.timeSec}s, blank=${!s.nonBlank}, dimMatch=${s.dimensionsMatch})`);

  const relevantWeaknesses = evalResult.craft.weaknesses.slice(0, 4);

  return `Repair ONLY the defective areas of this JavaScript Canvas 2D video code while preserving working scenes, timing, language (${doc.meta.language}), and script fidelity.

FAILURES DETECTED:
${allErrors.map((e) => `- ${e}`).join('\n')}
${failingCheckpoints.length ? `\nFAILING SAMPLE TIMESTAMPS:\n${failingCheckpoints.map((f) => `- ${f}`).join('\n')}` : ''}
${relevantWeaknesses.length ? `\nSTRUCTURAL DIAGNOSTICS:\n${relevantWeaknesses.map((w) => `- ${w}`).join('\n')}` : ''}

SCENE TIMELINE TARGET (0..${doc.meta.totalDuration}s, ${doc.meta.aspect}):
${doc.plan.scenes
  .map((s, i) => `${i + 1}. [${s.startSec}s -> ${s.endSec}s] ${s.id}: "${s.title}" — ${s.primarySubject || s.visualConcept}`)
  .join('\n')}
${assetDescription ? `\nREQUIRED ASSET: ${assetDescription}` : ''}

CODE TO REPAIR:
\`\`\`javascript
${brokenCode.slice(0, 24000)}
\`\`\`

${buildRenderingContractSpec()}

TARGETED FIX INSTRUCTIONS:
- Keep working scenes and exact [startSec, endSec] boundaries intact.
- Fix every reported syntax, security, dimension, runtime, or blank/static frame failure.
- Ensure every scene draws vibrant, non-blank motion graphics sized via \`state.scale\` / \`state.minDim\`.
- Output ONLY the complete repaired JavaScript code.`;
}

function buildDiagnosticRefinementPrompt(params: {
  doc: GeneratedVideoCodeDocument;
  craft: CodeCraftDiagnostic;
  sandbox: SandboxVerificationSummary;
  analysis: InputAnalysis;
}): string {
  const { doc, craft, sandbox, analysis } = params;
  const findings = Array.from(
    new Set([
      ...craft.weaknesses,
      ...sandbox.warnings.filter(
        (w) => !w.includes('No browser DOM') && !w.includes('skipped because no browser DOM')
      ),
    ])
  );

  const focusedDiagnostics =
    findings.length > 0
      ? findings.map((f) => `- ${f}`).join('\n')
      : `- Baseline passes static checks (craft score ${craft.score}/100). Elevate visual depth layering, easing contrast, custom animated graphics, and transition variety across scenes.`;

  return `Perform a targeted Best-Mode visual & motion refinement on this verified JavaScript Canvas 2D video renderer.
Preserve ALL working functionality, script fidelity (${analysis.language}), aspect ratio responsiveness (${doc.meta.aspect}), and scene timings (0..${doc.meta.totalDuration}s).

DIAGNOSTICS TO ADDRESS (IMPROVE ONLY THESE AREAS):
${focusedDiagnostics}

SCENE DIRECTION REFERENCE:
${doc.plan.scenes
  .map(
    (s, i) =>
      `${i + 1}. [${s.startSec}s-${s.endSec}s] ${s.id}: "${s.title}" | subject=${s.primarySubject || s.visualConcept} | motion=${s.motionDirection || 'smooth animation'} | exit=${s.transitionDirection || 'clean blend'}`
  )
  .join('\n')}

CURRENT WORKING CODE:
\`\`\`javascript
${doc.code.slice(0, 24000)}
\`\`\`

REFINEMENT RULES:
1. Keep exact \`function renderFrame(ctx, state, h)\` signature and all scene timestamps [startSec, endSec].
2. Enhance weak scenes or transitions: add layered depth (background -> midground graphic -> foreground subject & typography), varied easing curves (\`h.ease.outCubic\`, \`outExpo\`, \`spring\`), clip/wipe transitions, and responsive \`state.scale\` / \`state.minDim\` sizing with >= 6% safe padding.
3. Preserve all deterministic security rules and \`state.lowEndMode\` shadowBlur/particle guards.
4. Output ONLY the complete refined executable JavaScript code.`;
}

export async function runCodeToVideoEngine(
  input: GenerateVideoInput
): Promise<{
  generatedCode: GeneratedVideoCodeDocument;
  plan: VideoPlan;
  modelUsed: string;
  skillUsage: SkillGenerationUsage | null;
}> {
  const provider = resolveProvider(input.provider, input.transport);
  const storeState = useAppStore.getState();
  const storeSettings = storeState.settings;
  const qualityMode = resolveQualityMode(
    input.quality,
    storeSettings.quality,
    storeSettings.reviewWithAi
  );
  const strategy = getQualityStrategy(qualityMode);

  const report = new ReportAccumulator();
  report.qualityMode = qualityMode;
  const resolvedInitialModel = await provider.resolveModel(input.model);
  report.setRequestedModel(resolvedInitialModel);

  const matchedModelMeta = storeState.models.find((m) => m.id === resolvedInitialModel);
  const { workingInput, skillUsage, skillBrief, skillName } =
    await runSkillDirectorBeforeGeneration(input, provider, report, {
      inputTokenLimit: matchedModelMeta?.inputTokenLimit,
      lowEndMode: storeSettings.lowEndMode,
    });

  const tAnalysis0 = performance.now();
  input.onProgress?.({
    stage: 'plan',
    message: `Understanding your creative brief (${strategy.label} mode)...`,
    percent: 4,
  });

  const analysis: InputAnalysis = analyzeEngineInput(workingInput);
  report.recordStageTime('analysis', performance.now() - tAnalysis0);

  const baseDeadline = GlobalDeadline.forTargetSeconds(analysis.targetSeconds);
  const deadline = workingInput.deadlineOverrideMs
    ? new GlobalDeadline(workingInput.deadlineOverrideMs)
    : new GlobalDeadline(Math.round(baseDeadline.budgetMs * strategy.deadlineMultiplier));
  report.deadlineMs = deadline.budgetMs;

  const { width, height } = getDimensionsForAspect(workingInput.aspect, workingInput.resolution);
  const assetInfo = await loadImagePromptPart(workingInput.uploadedImageId);
  const imageParts = assetInfo.part ? [assetInfo.part] : undefined;

  let modelUsed = resolvedInitialModel;

  try {
    // -----------------------------------------------------------------------
    // STAGE 1: Strategy-Driven Scene Engineering & Visual Direction Plan
    // -----------------------------------------------------------------------
    const recommendedScenes = strategy.plan.computeRecommendedSceneCount(analysis);
    input.onProgress?.({
      stage: 'plan',
      message:
        qualityMode === 'best'
          ? 'Directing scenes, visual hierarchy & motion choreography...'
          : 'Planning key scenes & visual flow...',
      percent: 12,
      modelUsed,
    });

    const tPlan0 = performance.now();
    const planPrompt = buildPlanPrompt({
      input: workingInput,
      analysis,
      strategy,
      recommendedScenes,
      width,
      height,
      assetDescription: assetInfo.description,
      skillBrief,
      skillName,
    });

    const planRes = await callGeminiJsonWithRecovery<PlannedCodeVideoSpec>({
      label: 'code_plan',
      prompt: planPrompt,
      model: workingInput.model,
      maxOutputTokens: strategy.plan.maxOutputTokens,
      temperature: strategy.plan.temperature,
      responseSchema: VIDEO_PLAN_SCHEMA,
      parts: imageParts,
      signal: workingInput.signal,
      deadline,
      report,
      provider,
      validate: (raw) => {
        const obj = raw as Partial<PlannedCodeVideoSpec>;
        if (!obj || typeof obj !== 'object' || !Array.isArray(obj.scenes) || obj.scenes.length === 0) {
          throw new Error('Plan response contained zero scenes.');
        }
        return {
          title: (obj.title && obj.title.trim()) || workingInput.title?.trim() || 'JEXRA Video',
          look: obj.look || skillBrief?.direction.lookHint || 'midnight',
          accent: obj.accent,
          summary: (obj.summary && obj.summary.trim()) || 'Animated motion-graphics video',
          visualStyle: (obj.visualStyle && obj.visualStyle.trim()) || 'Modern kinetic motion graphics',
          scenes: obj.scenes,
        };
      },
    });

    report.recordStageTime('plan', performance.now() - tPlan0);
    modelUsed = planRes.modelUsed;

    const chosenLookId = pickNonRepeatingLook(
      planRes.data.look || skillBrief?.direction.lookHint || undefined,
      analysis.sourceText
    );
    const look = resolveLook(chosenLookId, planRes.data.accent);
    const fontFamily = fontForLanguageAndLook(analysis.language, look);
    const palette = [
      look.bg[0],
      sanitizeHex(planRes.data.accent, look.accent),
      look.accent2,
      look.text,
      look.bg[1],
      look.bg[2],
      look.surface,
      look.muted,
    ];
    const normalizedScenes = normalizePlannedScenes(
      planRes.data.scenes,
      analysis.targetSeconds,
      planRes.data.title
    );
    const totalDuration = normalizedScenes[normalizedScenes.length - 1]?.endSec ?? analysis.targetSeconds;

    report.look = look.id;
    report.shotsPlannedCount = normalizedScenes.length;
    report.requestedDurationSec = analysis.targetSeconds;
    report.actualDurationSec = totalDuration;

    // -----------------------------------------------------------------------
    // STAGE 2: Generate Executable JavaScript Canvas 2D Video Code
    // -----------------------------------------------------------------------
    input.onProgress?.({
      stage: 'scenes',
      message: `Writing executable rendering code (${normalizedScenes.length} scenes · ${strategy.label})...`,
      percent: 32,
      totalScenes: normalizedScenes.length,
      modelUsed,
      estimatedRemainingSec: report.estimateRemainingSec(1),
    });

    const tCode0 = performance.now();
    const codePrompt = buildCodeGenerationPrompt({
      title: planRes.data.title,
      language: analysis.language,
      aspect: input.aspect,
      width,
      height,
      totalDuration,
      visualStyle: planRes.data.visualStyle,
      palette,
      fontFamily,
      assetDescription: assetInfo.description,
      scenes: normalizedScenes,
      strategy,
      skillBrief,
      skillName,
    });

    const codeCall = await executeStreamTextCall({
      label: 'code_gen',
      prompt: codePrompt,
      systemInstruction:
        'You are an expert Creative Technologist & Canvas 2D Motion Graphics Engineer. Output ONLY clean, deterministic, dependency-free JavaScript implementing renderFrame(ctx, state, h).',
      model: input.model,
      maxOutputTokens: strategy.codegen.maxOutputTokens,
      temperature: strategy.codegen.temperature,
      responseMimeType: 'text/plain',
      parts: imageParts,
      signal: input.signal,
      deadline,
      report,
      provider,
      onChunk: (partial) => {
        const approxPct = Math.min(76, 34 + Math.round(Math.min(1, partial.length / 8500) * 42));
        input.onProgress?.({
          stage: 'scenes',
          message: `Writing executable rendering code (${strategy.label})...`,
          percent: approxPct,
          totalScenes: normalizedScenes.length,
          modelUsed,
        });
      },
    });
    report.recordCall(codeCall.res, 'code_gen', codeCall.startAbsMs);
    report.recordStageTime('codegen', performance.now() - tCode0);
    modelUsed = codeCall.res.modelUsed || modelUsed;

    let currentCode = codeCall.res.text;
    const baseDocWithoutCode = {
      version: 1 as const,
      meta: {
        title: planRes.data.title,
        aspect: input.aspect,
        width,
        height,
        fps: 30,
        totalDuration,
        language: analysis.language,
        palette,
        fontFamily,
        look: look.id,
        qualityMode,
        ...(input.uploadedImageId ? { uploadedImageId: input.uploadedImageId } : {}),
      },
      plan: {
        summary: planRes.data.summary,
        visualStyle: planRes.data.visualStyle,
        scenes: normalizedScenes,
      },
    };

    // -----------------------------------------------------------------------
    // STAGE 3: Separate Static/Structural Audit + Visual Sandbox Verification + Targeted Repair
    // -----------------------------------------------------------------------
    input.onProgress?.({
      stage: 'scenes',
      message: 'Validating & verifying code in isolated sandbox...',
      percent: 80,
      totalScenes: normalizedScenes.length,
      modelUsed,
    });

    const tVal0 = performance.now();
    let candidateDoc: GeneratedVideoCodeDocument = {
      ...baseDocWithoutCode,
      code: validateGeneratedVideoCode(currentCode).code || currentCode,
    };
    let evalResult = await evaluateCandidate(candidateDoc, {
      signal: input.signal,
      sampleAllScenes: strategy.verification.sampleAllSceneMidpoints,
    });
    if (evalResult.validated.valid) {
      candidateDoc = { ...baseDocWithoutCode, code: evalResult.validated.code };
    }

    for (
      let repairAttempt = 1;
      repairAttempt <= strategy.verification.maxRepairAttempts && evalResult.repairableFailure;
      repairAttempt++
    ) {
      if (deadline.isExpired(4000) || input.signal?.aborted) break;

      input.onProgress?.({
        stage: 'scenes',
        message: `Repairing rendering code (pass ${repairAttempt})...`,
        percent: 82 + repairAttempt * 3,
        totalScenes: normalizedScenes.length,
        modelUsed,
      });

      const repairPrompt = buildTargetedRepairPrompt({
        evalResult,
        brokenCode: evalResult.validated.code || currentCode,
        doc: candidateDoc,
        assetDescription: assetInfo.description,
      });

      const repairCall = await executeStreamTextCall({
        label: `code_repair_${repairAttempt}`,
        prompt: repairPrompt,
        systemInstruction:
          'You repair JavaScript Canvas 2D video rendering code strictly according to the sandbox contract. Output ONLY executable JavaScript.',
        model: input.model,
        maxOutputTokens: strategy.codegen.maxOutputTokens,
        temperature: 0.2,
        responseMimeType: 'text/plain',
        signal: input.signal,
        deadline,
        report,
        provider,
      });
      report.recordCall(repairCall.res, `code_repair_${repairAttempt}`, repairCall.startAbsMs);
      report.qualityFixes += 1;

      currentCode = repairCall.res.text;
      candidateDoc = {
        ...baseDocWithoutCode,
        code: validateGeneratedVideoCode(currentCode).code || currentCode,
      };
      evalResult = await evaluateCandidate(candidateDoc, {
        signal: input.signal,
        sampleAllScenes: strategy.verification.sampleAllSceneMidpoints,
      });
      if (evalResult.validated.valid) {
        candidateDoc = { ...baseDocWithoutCode, code: evalResult.validated.code };
      }
    }

    report.recordStageTime('validate', performance.now() - tVal0);

    if (evalResult.repairableFailure) {
      const errorList = [
        ...evalResult.validated.errors,
        ...evalResult.sandbox.errors,
        ...evalResult.criticalStructuralErrors,
      ].filter(Boolean);
      const uniqueErrors = Array.from(new Set(errorList));
      throw new LlmBadResponseError(
        `Generated video code failed sandbox verification: ${uniqueErrors.join(' ')}`,
        { model: modelUsed }
      );
    }

    if (evalResult.sandbox.visualStatus === 'skipped_non_browser') {
      report.reviewSkippedReason =
        evalResult.sandbox.skipReason || 'Visual sandbox verification skipped in non-browser environment.';
      report.addWarning(report.reviewSkippedReason);
    }
    for (const w of evalResult.sandbox.warnings) {
      report.addWarning(w);
    }

    // -----------------------------------------------------------------------
    // STAGE 4: Best-Mode Diagnostic-Driven Verified Refinement
    // -----------------------------------------------------------------------
    if (strategy.refinement.enabled) {
      if (input.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (deadline.isExpired(strategy.refinement.minRemainingBudgetMs)) {
        if (!report.reviewSkippedReason) {
          report.reviewSkippedReason = 'deadline_insufficient';
        }
        report.addWarning(
          'Best mode refinement skipped due to tight remaining budget; kept verified initial rendering code.'
        );
      } else {
        input.onProgress?.({
          stage: 'scenes',
          message: 'Refining visual craft, motion depth & transitions...',
          percent: 91,
          totalScenes: normalizedScenes.length,
          modelUsed,
        });

        const tRefine0 = performance.now();
        try {
          const refinePrompt = buildDiagnosticRefinementPrompt({
            doc: candidateDoc,
            craft: evalResult.craft,
            sandbox: evalResult.sandbox,
            analysis,
          });

          const refineCall = await executeStreamTextCall({
            label: 'code_refine',
            prompt: refinePrompt,
            systemInstruction:
              'You refine verified Canvas 2D motion graphics JavaScript code based on concrete quality diagnostics. Output ONLY valid executable JavaScript.',
            model: input.model,
            maxOutputTokens: strategy.refinement.maxOutputTokens,
            temperature: strategy.refinement.temperature,
            responseMimeType: 'text/plain',
            signal: input.signal,
            deadline,
            report,
            provider,
          });
          report.recordCall(refineCall.res, 'code_refine', refineCall.startAbsMs);

          const refinedRawDoc: GeneratedVideoCodeDocument = {
            ...baseDocWithoutCode,
            code: validateGeneratedVideoCode(refineCall.res.text).code || refineCall.res.text,
          };
          const refinedEval = await evaluateCandidate(refinedRawDoc, {
            signal: input.signal,
            sampleAllScenes: strategy.verification.sampleAllSceneMidpoints,
          });

          const improvedOrEqualCraft =
            refinedEval.craft.score >= evalResult.craft.score ||
            refinedEval.sandbox.warnings.length < evalResult.sandbox.warnings.length;

          if (!refinedEval.repairableFailure && improvedOrEqualCraft) {
            candidateDoc = {
              ...baseDocWithoutCode,
              code: refinedEval.validated.code,
            };
            evalResult = refinedEval;
            report.qualityFixes += 1;
          } else {
            report.addWarning(
              refinedEval.repairableFailure
                ? 'Best mode refined code failed verification; preserved verified initial version.'
                : 'Best mode refined code regressed structural craft score; preserved verified initial version.'
            );
          }
        } catch (refineErr) {
          if (refineErr instanceof DOMException && refineErr.name === 'AbortError') {
            throw refineErr;
          }
          report.addWarning('Best mode refinement skipped cleanly; using verified initial code.');
        } finally {
          report.recordStageTime('refine', performance.now() - tRefine0);
        }
      }
    }

    const finalDoc = GeneratedVideoCodeDocumentSchema.parse(candidateDoc);
    report.shotsKeptCount = finalDoc.plan.scenes.length;
    rememberLookUsed(look.id);
    useAppStore.getState().setLastGenerationReport(report.toReport());

    input.onProgress?.({
      stage: 'preview',
      message: 'Ready!',
      percent: 100,
      totalScenes: finalDoc.plan.scenes.length,
      modelUsed,
    });

    return {
      generatedCode: finalDoc,
      plan: {
        title: finalDoc.meta.title,
        language: finalDoc.meta.language,
        targetDuration: finalDoc.meta.totalDuration,
        sceneCount: finalDoc.plan.scenes.length,
      },
      modelUsed,
      skillUsage,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    report.recordError(err);
    report.fallbackUsed = false;
    useAppStore.getState().setLastGenerationReport(report.toReport());
    throw err;
  }
}

export async function aiEditCodeVideoWithAi(params: {
  generatedCode: GeneratedVideoCodeDocument;
  instruction: string;
  model?: string;
  signal?: AbortSignal;
}): Promise<{ generatedCode: GeneratedVideoCodeDocument; modelUsed: string }> {
  const provider = resolveProvider();
  const requestedModel = await provider.resolveModel(params.model);
  const deadline = new GlobalDeadline(60_000);
  const report = new ReportAccumulator();
  report.setRequestedModel(requestedModel);

  const editPrompt = `Modify this executable Canvas 2D JavaScript video renderer based ONLY on the user's edit request.

USER EDIT REQUEST:
"${params.instruction.trim()}"

PROJECT METADATA:
Title: ${params.generatedCode.meta.title}
Aspect: ${params.generatedCode.meta.aspect} (${params.generatedCode.meta.width}x${params.generatedCode.meta.height})
Duration: ${params.generatedCode.meta.totalDuration}s
Language: ${params.generatedCode.meta.language}

CURRENT CODE:
\`\`\`javascript
${params.generatedCode.code}
\`\`\`

${buildRenderingContractSpec()}

Rules:
1. Change ONLY what the user asked for while preserving the rest of the video's scenes, animation quality, and timing.
2. Output ONLY the complete updated executable JavaScript code.`;

  const call = await executeStreamTextCall({
    label: 'code_ai_edit',
    prompt: editPrompt,
    systemInstruction:
      'You edit executable JavaScript Canvas 2D video code cleanly. Output ONLY valid JavaScript.',
    model: params.model,
    maxOutputTokens: 16384,
    temperature: 0.25,
    responseMimeType: 'text/plain',
    signal: params.signal,
    deadline,
    report,
    provider,
  });
  report.recordCall(call.res, 'code_ai_edit', call.startAbsMs);

  let validated = validateGeneratedVideoCode(call.res.text);
  let nextDoc: GeneratedVideoCodeDocument = {
    ...params.generatedCode,
    code: validated.code || call.res.text,
  };
  let verified: SandboxVerificationSummary = validated.valid
    ? await verifyCodeInSandbox(nextDoc, { signal: params.signal, sampleAllScenes: true })
    : {
        staticPassed: false,
        visualStatus: 'failed',
        passed: false,
        errors: validated.errors,
        warnings: validated.warnings,
        renderedSamples: 0,
        animatedBetweenSamples: false,
        blankSamples: 0,
        edgeClipWarnings: 0,
        sampleChecks: [],
      };

  const editFailed = !validated.valid || verified.visualStatus === 'failed';
  if (editFailed && !deadline.isExpired(4000)) {
    const combinedErrs = Array.from(new Set([...validated.errors, ...verified.errors]));
    const repairCall = await executeStreamTextCall({
      label: 'code_ai_edit_repair',
      prompt: `Fix these errors in the edited JavaScript Canvas 2D video code:\n${combinedErrs.join('\n')}\n\nCODE:\n\`\`\`javascript\n${(validated.code || call.res.text).slice(0, 24000)}\n\`\`\`\n\nOutput ONLY fixed executable JavaScript.`,
      model: params.model,
      maxOutputTokens: 16384,
      temperature: 0.2,
      responseMimeType: 'text/plain',
      signal: params.signal,
      deadline,
      report,
      provider,
    });
    validated = validateGeneratedVideoCode(repairCall.res.text);
    nextDoc = {
      ...params.generatedCode,
      code: validated.code || repairCall.res.text,
    };
    verified = validated.valid
      ? await verifyCodeInSandbox(nextDoc, { signal: params.signal, sampleAllScenes: true })
      : {
          staticPassed: false,
          visualStatus: 'failed',
          passed: false,
          errors: validated.errors,
          warnings: validated.warnings,
          renderedSamples: 0,
          animatedBetweenSamples: false,
          blankSamples: 0,
          edgeClipWarnings: 0,
          sampleChecks: [],
        };
  }

  if (!validated.valid || verified.visualStatus === 'failed') {
    const errs = Array.from(new Set([...validated.errors, ...verified.errors]));
    throw new LlmBadResponseError(`AI edit failed verification: ${errs.join(' ')}`);
  }

  return {
    generatedCode: GeneratedVideoCodeDocumentSchema.parse(nextDoc),
    modelUsed: call.res.modelUsed || requestedModel,
  };
}
