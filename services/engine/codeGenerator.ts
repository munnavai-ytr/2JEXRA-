import {
  GeneratedVideoCodeDocument,
  GeneratedVideoCodeDocumentSchema,
  GeneratedVideoScenePlan,
} from '@/lib/codeVideoSchema';
import { validateGeneratedVideoCode } from '@/lib/codeVideo/validator';
import { verifyCodeInSandbox } from '@/lib/codeVideo/sandboxRuntime';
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
import { useAppStore } from '@/store/useAppStore';
import type { GenerateVideoInput, VideoPlan } from './index';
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
        required: ['id', 'title', 'startSec', 'endSec', 'visualConcept'],
        properties: {
          id: { type: 'STRING' },
          title: { type: 'STRING' },
          startSec: { type: 'NUMBER' },
          endSec: { type: 'NUMBER' },
          visualConcept: { type: 'STRING' },
          narration: { type: 'STRING' },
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

  let cursor = 0;
  return valid.map((s, idx) => {
    const share = (weights[idx] / totalWeight) * targetSeconds;
    const startSec = Number(cursor.toFixed(2));
    const isLast = idx === valid.length - 1;
    const endSec = isLast
      ? Number(targetSeconds.toFixed(2))
      : Number(Math.min(targetSeconds, cursor + share).toFixed(2));
    cursor = endSec;
    return {
      id: (s.id && s.id.trim()) || `scene_${idx + 1}`,
      title: s.title!.trim().slice(0, 80),
      startSec,
      endSec: Math.max(startSec + 0.5, endSec),
      visualConcept:
        (s.visualConcept && s.visualConcept.trim()) ||
        `Animated Canvas 2D composition for ${s.title!.trim()}`,
      narration: s.narration?.trim() || undefined,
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

export async function runCodeToVideoEngine(
  input: GenerateVideoInput
): Promise<{ generatedCode: GeneratedVideoCodeDocument; plan: VideoPlan; modelUsed: string }> {
  const provider = resolveProvider(input.provider, input.transport);
  const storeSettings = useAppStore.getState().settings;
  const qualityMode =
    storeSettings.quality === 'best' || storeSettings.reviewWithAi ? 'best' : 'fast';

  const report = new ReportAccumulator();
  report.qualityMode = qualityMode;
  const resolvedInitialModel = await provider.resolveModel(input.model);
  report.setRequestedModel(resolvedInitialModel);

  const tAnalysis0 = performance.now();
  input.onProgress?.({ stage: 'plan', message: 'Understanding your creative brief...', percent: 4 });

  const analysis: InputAnalysis = analyzeEngineInput(input);
  report.recordStageTime('analysis', performance.now() - tAnalysis0);

  const deadline = input.deadlineOverrideMs
    ? new GlobalDeadline(input.deadlineOverrideMs)
    : GlobalDeadline.forTargetSeconds(analysis.targetSeconds);
  report.deadlineMs = deadline.budgetMs;

  const { width, height } = getDimensionsForAspect(input.aspect, input.resolution);
  const assetInfo = await loadImagePromptPart(input.uploadedImageId);
  const imageParts = assetInfo.part ? [assetInfo.part] : undefined;

  let modelUsed = resolvedInitialModel;

  try {
    // -----------------------------------------------------------------------
    // STAGE 1: Visual Story & Scene Engineering Plan
    // -----------------------------------------------------------------------
    input.onProgress?.({
      stage: 'plan',
      message: 'Planning scenes, pacing & visual design...',
      percent: 12,
      modelUsed,
    });

    const tPlan0 = performance.now();
    const planPrompt = `You are a Principal Motion Designer & Creative Video Director at JEXRA Studio.
Plan a bespoke animated 2D motion-graphics video in JavaScript Canvas 2D from the user's brief.

USER BRIEF:
Title hint: "${input.title || ''}"
Mode: ${input.mode}
Detected Language: ${analysis.language} (${analysis.language === 'bn' ? 'Bengali — keep ALL on-screen text in natural Bengali script!' : `keep ALL on-screen text in ${analysis.language}`})
Target Aspect Ratio: ${input.aspect} (${width}x${height})
Target Duration: ${analysis.targetSeconds} seconds
Recommended Scenes: ${Math.min(10, Math.max(3, Math.round(analysis.targetSeconds / 5)))} scenes
Content:
"""
${analysis.sourceText.slice(0, 8000)}
"""
${assetInfo.description ? `\nUPLOADED IMAGE ASSET:\n${assetInfo.description}\n` : ''}

AVAILABLE VISUAL LOOKS (pick the best non-generic fit for this topic):
${formatLooksForPrompt()}

Requirements:
1. Cover EVERY concrete fact, step, number, or emotional beat from the user's content cleanly across scenes.
2. Scene timings [startSec, endSec] must tile cleanly from 0 to ${analysis.targetSeconds}.
3. Each scene's visualConcept must describe specific bespoke Canvas 2D motion graphics (animated charts, timelines, diagrams, geometric shapes, floating badges, kinetic text, icons, particle fields) — NOT static plain text slides.
4. Keep title concise and compelling in ${analysis.language}.`;

    const planRes = await callGeminiJsonWithRecovery<PlannedCodeVideoSpec>({
      label: 'code_plan',
      prompt: planPrompt,
      model: input.model,
      maxOutputTokens: 2048,
      temperature: 0.4,
      responseSchema: VIDEO_PLAN_SCHEMA,
      parts: imageParts,
      signal: input.signal,
      deadline,
      report,
      provider,
      validate: (raw) => {
        const obj = raw as Partial<PlannedCodeVideoSpec>;
        if (!obj || typeof obj !== 'object' || !Array.isArray(obj.scenes) || obj.scenes.length === 0) {
          throw new Error('Plan response contained zero scenes.');
        }
        return {
          title: (obj.title && obj.title.trim()) || input.title?.trim() || 'JEXRA Video',
          look: obj.look || 'midnight',
          accent: obj.accent,
          summary: (obj.summary && obj.summary.trim()) || 'Animated motion-graphics video',
          visualStyle: (obj.visualStyle && obj.visualStyle.trim()) || 'Modern kinetic motion graphics',
          scenes: obj.scenes,
        };
      },
    });

    report.recordStageTime('plan', performance.now() - tPlan0);
    modelUsed = planRes.modelUsed;

    const chosenLookId = pickNonRepeatingLook(planRes.data.look, analysis.sourceText);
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
      message: `Writing executable rendering code (${normalizedScenes.length} scenes)...`,
      percent: 34,
      totalScenes: normalizedScenes.length,
      modelUsed,
      estimatedRemainingSec: report.estimateRemainingSec(1),
    });

    const tCode0 = performance.now();
    const codePrompt = `Write the complete, production-grade executable JavaScript Canvas 2D video renderer for this project.

PROJECT SPEC:
Title: "${planRes.data.title}"
Language: ${analysis.language}
Aspect Ratio: ${input.aspect} (base design dimensions ${width}x${height})
Total Duration: ${totalDuration}s
Visual Style: ${planRes.data.visualStyle}
Palette (also available in state.palette):
  bg0=${palette[0]}, bg1=${palette[4]}, bg2=${palette[5]}, surface=${palette[6]}, accent=${palette[1]}, accent2=${palette[2]}, text=${palette[3]}, muted=${palette[7]}
Font Family: ${fontFamily}
${assetInfo.description ? `Approved Asset: ${assetInfo.description}` : 'Approved Assets: none'}

SCENE TIMELINE TO IMPLEMENT:
${normalizedScenes
  .map(
    (s, i) =>
      `${i + 1}. [${s.startSec}s -> ${s.endSec}s] "${s.title}"\n   Visual: ${s.visualConcept}${s.narration ? `\n   Key Copy/Narration: ${s.narration}` : ''}`
  )
  .join('\n')}

${buildRenderingContractSpec()}

IMPLEMENTATION TIPS FOR HIGH-CRAFT OUTPUT:
- Write clean modular helper functions above \`function renderFrame(ctx, state, h)\` (e.g., \`drawAmbientBg\`, \`drawProgressBar\`, and one focused \`drawScene1\`, \`drawScene2\`, ... per planned scene).
- Use cross-fades / slide-wipes during the 0.35s overlap or final 0.35s of each scene so scene transitions feel fluid and cinematic.
- Include animated data visuals (growing bar charts, circular gauges, connected timeline nodes, oscillating waveforms, floating cards/badges, geometric grids, subtle drifting particles when !state.lowEndMode).
- Add a clean top/bottom subtle progress bar or scene indicator strip if tasteful, keeping >= 6% safe padding.
- Output ONLY pure executable JavaScript code (no markdown backticks needed, or single \`\`\`javascript block cleanly).`;

    const codeCall = await executeStreamTextCall({
      label: 'code_gen',
      prompt: codePrompt,
      systemInstruction:
        'You are an expert Creative Technologist & Canvas 2D Motion Graphics Engineer. Output ONLY clean, deterministic, dependency-free JavaScript implementing renderFrame(ctx, state, h).',
      model: input.model,
      maxOutputTokens: 16384,
      temperature: 0.35,
      responseMimeType: 'text/plain',
      parts: imageParts,
      signal: input.signal,
      deadline,
      report,
      provider,
      onChunk: (partial) => {
        const approxPct = Math.min(76, 36 + Math.round(Math.min(1, partial.length / 8000) * 40));
        input.onProgress?.({
          stage: 'scenes',
          message: 'Writing executable rendering code...',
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
        ...(input.uploadedImageId ? { uploadedImageId: input.uploadedImageId } : {}),
      },
      plan: {
        summary: planRes.data.summary,
        visualStyle: planRes.data.visualStyle,
        scenes: normalizedScenes,
      },
    };

    // -----------------------------------------------------------------------
    // STAGE 3: Validate, Sandbox Smoke-Test & Repair if needed
    // -----------------------------------------------------------------------
    input.onProgress?.({
      stage: 'scenes',
      message: 'Validating & testing code in isolated sandbox...',
      percent: 82,
      totalScenes: normalizedScenes.length,
      modelUsed,
    });

    const tVal0 = performance.now();
    let validated = validateGeneratedVideoCode(currentCode);
    let candidateDoc: GeneratedVideoCodeDocument = {
      ...baseDocWithoutCode,
      code: validated.code || currentCode,
    };
    let sandboxRes = validated.valid
      ? await verifyCodeInSandbox(candidateDoc, { signal: input.signal })
      : {
          passed: false,
          errors: validated.errors,
          renderedSamples: 0,
          animatedBetweenSamples: false,
        };

    // Up to 2 targeted AI repair passes if static or sandbox runtime check failed
    for (let repairAttempt = 1; repairAttempt <= 2 && !sandboxRes.passed; repairAttempt++) {
      if (deadline.isExpired(4000) || input.signal?.aborted) break;

      input.onProgress?.({
        stage: 'scenes',
        message: `Repairing rendering code (pass ${repairAttempt})...`,
        percent: 84 + repairAttempt * 3,
        totalScenes: normalizedScenes.length,
        modelUsed,
      });

      const repairPrompt = `Fix the JavaScript Canvas 2D video code below so it passes strict sandbox validation and animates smoothly.

ERRORS FOUND:
${sandboxRes.errors.map((e) => `- ${e}`).join('\n')}

BROKEN CODE:
\`\`\`javascript
${(validated.code || currentCode).slice(0, 24000)}
\`\`\`

${buildRenderingContractSpec()}

Fix all reported errors, ensure there are NO forbidden globals/APIs, ensure frames draw rich non-blank visuals that animate over time \`state.t\`, and output ONLY the complete fixed JavaScript code.`;

      const repairCall = await executeStreamTextCall({
        label: `code_repair_${repairAttempt}`,
        prompt: repairPrompt,
        systemInstruction:
          'You fix JavaScript Canvas 2D video rendering code strictly according to the sandbox contract. Output ONLY executable JavaScript.',
        model: input.model,
        maxOutputTokens: 16384,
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
      validated = validateGeneratedVideoCode(currentCode);
      candidateDoc = {
        ...baseDocWithoutCode,
        code: validated.code || currentCode,
      };
      sandboxRes = validated.valid
        ? await verifyCodeInSandbox(candidateDoc, { signal: input.signal })
        : {
            passed: false,
            errors: validated.errors,
            renderedSamples: 0,
            animatedBetweenSamples: false,
          };
    }

    report.recordStageTime('validate', performance.now() - tVal0);

    if (!validated.valid || !sandboxRes.passed) {
      const errorList = [...validated.errors, ...sandboxRes.errors].filter(Boolean);
      const uniqueErrors = Array.from(new Set(errorList));
      throw new LlmBadResponseError(
        `Generated video code failed sandbox verification: ${uniqueErrors.join(' ')}`,
        { model: modelUsed }
      );
    }

    // Best-quality optional polish pass (only keeps result if it passes validation & sandbox)
    if (qualityMode === 'best' && !deadline.isExpired(15000) && !input.signal?.aborted) {
      input.onProgress?.({
        stage: 'scenes',
        message: 'Polishing motion choreography & visual detail...',
        percent: 92,
        totalScenes: normalizedScenes.length,
        modelUsed,
      });

      try {
        const polishPrompt = `Polish this already-working JavaScript Canvas 2D video renderer to elevate motion fluidity, visual depth, typography contrast, and scene transitions without breaking anything.

CURRENT WORKING CODE:
\`\`\`javascript
${candidateDoc.code.slice(0, 24000)}
\`\`\`

Requirements:
- Keep exact same scenes, timing (0..${totalDuration}s), language (${analysis.language}), and aspect ratio handling.
- Enhance secondary motion (subtle parallax, easing curves, crisp accent highlights, smooth exit transitions).
- Keep all security/determinism rules intact.
- Output ONLY the complete polished JavaScript code.`;

        const polishCall = await executeStreamTextCall({
          label: 'code_polish',
          prompt: polishPrompt,
          systemInstruction:
            'You refine Canvas 2D motion graphics JavaScript code. Output ONLY valid executable JavaScript.',
          model: input.model,
          maxOutputTokens: 16384,
          temperature: 0.25,
          responseMimeType: 'text/plain',
          signal: input.signal,
          deadline,
          report,
          provider,
        });
        report.recordCall(polishCall.res, 'code_polish', polishCall.startAbsMs);

        const polishedValidated = validateGeneratedVideoCode(polishCall.res.text);
        if (polishedValidated.valid) {
          const polishedDoc: GeneratedVideoCodeDocument = {
            ...baseDocWithoutCode,
            code: polishedValidated.code,
          };
          const polishedVerify = await verifyCodeInSandbox(polishedDoc, { signal: input.signal });
          if (polishedVerify.passed) {
            candidateDoc = polishedDoc;
            report.qualityFixes += 1;
          }
        }
      } catch (polishErr) {
        if (polishErr instanceof DOMException && polishErr.name === 'AbortError') {
          throw polishErr;
        }
        report.addWarning('Optional best-quality polish skipped; using verified initial code.');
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
  let verified = validated.valid
    ? await verifyCodeInSandbox(nextDoc, { signal: params.signal })
    : { passed: false, errors: validated.errors, renderedSamples: 0, animatedBetweenSamples: false };

  if (!verified.passed && !deadline.isExpired(4000)) {
    const repairCall = await executeStreamTextCall({
      label: 'code_ai_edit_repair',
      prompt: `Fix these errors in the edited JavaScript Canvas 2D video code:\n${verified.errors.join('\n')}\n\nCODE:\n\`\`\`javascript\n${(validated.code || call.res.text).slice(0, 24000)}\n\`\`\`\n\nOutput ONLY fixed executable JavaScript.`,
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
      ? await verifyCodeInSandbox(nextDoc, { signal: params.signal })
      : { passed: false, errors: validated.errors, renderedSamples: 0, animatedBetweenSamples: false };
  }

  if (!validated.valid || !verified.passed) {
    const errs = Array.from(new Set([...validated.errors, ...verified.errors]));
    throw new LlmBadResponseError(`AI edit failed verification: ${errs.join(' ')}`);
  }

  return {
    generatedCode: GeneratedVideoCodeDocumentSchema.parse(nextDoc),
    modelUsed: call.res.modelUsed || requestedModel,
  };
}
