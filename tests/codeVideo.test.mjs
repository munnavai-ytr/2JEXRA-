import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');

// Register an ESM resolve + load hook so TypeScript files using `@/*` aliases & extensionless `.ts` imports load cleanly in Node tests
const loaderCode = `
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = ${JSON.stringify(ROOT)};
const require = createRequire(path.join(ROOT, 'package.json'));
const ts = require(path.join(ROOT, 'node_modules/typescript'));

export async function resolve(specifier, context, nextResolve) {
  let target = specifier;
  if (target.startsWith('@/')) {
    target = path.join(ROOT, target.slice(2));
  } else if ((target.startsWith('./') || target.startsWith('../')) && context.parentURL?.startsWith('file:')) {
    const parentDir = path.dirname(new URL(context.parentURL).pathname);
    target = path.resolve(parentDir, target);
  } else {
    return nextResolve(specifier, context);
  }

  for (const cand of [target, target + '.ts', target + '.tsx', target + '.mjs', target + '.js', path.join(target, 'index.ts')]) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      return { url: pathToFileURL(cand).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith('file:') && (url.endsWith('.ts') || url.endsWith('.tsx'))) {
    const filePath = new URL(url).pathname;
    const source = fs.readFileSync(filePath, 'utf8');
    const transpiled = ts.transpileModule(source, {
      fileName: filePath,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    });
    return { format: 'module', source: transpiled.outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
}
`;

Module.register(`data:text/javascript;base64,${Buffer.from(loaderCode, 'utf8').toString('base64')}`);

const { validateGeneratedVideoCode, extractExecutableVideoCode } = await import(
  '../lib/codeVideo/validator.ts'
);
const { SANDBOX_HELPERS_SOURCE } = await import('../lib/codeVideo/sandboxHelpersSource.ts');
const {
  STRICT_SANDBOX_CSP,
  buildSandboxIframeSrcdoc,
  buildVerificationCheckpoints,
  verifyCodeInSandbox,
} = await import('../lib/codeVideo/sandboxRuntime.ts');
const {
  QUALITY_STRATEGIES,
  resolveQualityMode,
  getQualityStrategy,
  inspectGeneratedCodeCraft,
} = await import('../lib/codeVideo/qualityStrategy.ts');
const {
  GeneratedVideoCodeDocumentSchema,
  getCodeVideoDimensions,
  sliceCodeVideoToDuration,
} = await import('../lib/codeVideoSchema.ts');
const { runCodeToVideoEngine } = await import('../services/engine/codeGenerator.ts');
const { LlmBadResponseError } = await import('../lib/llm/provider.ts');
const { useAppStore } = await import('../store/useAppStore.ts');
const {
  SKILL_NAME_MAX,
  validateSkillName,
  formatSkillBytes,
} = await import('../lib/skills.ts');
const {
  Utf8StreamValidator,
  BinaryFileError,
  decodeUtf8BytesStrict,
  safeGraphemeSplitIndex,
  splitTextIntoSections,
  buildSectionsAndMetadata,
  scoreSectionsByKeywords,
  hashSkillText,
  estimateTokens,
} = await import('../lib/skillChunker.ts');
const {
  DEFAULT_SKILL_TOKEN_BUDGET,
  LOW_END_SKILL_TOKEN_BUDGET,
  computeSkillTokenBudget,
  enforceSectionBudget,
  validateAndSanitizeSkillBrief,
  formatSkillBriefForPlanner,
  runSkillDirector,
} = await import('../services/skills/skillDirector.ts');

function createMockCanvas2dContext() {
  const ops = [];
  const stateStack = [];
  let state = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '16px Inter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetY: 0,
  };

  const ctx = {
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = typeof v === 'object' ? '[Gradient]' : String(v); },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = typeof v === 'object' ? '[Gradient]' : String(v); },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = Number(v); },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v) { state.globalAlpha = Number(v); },
    get font() { return state.font; },
    set font(v) { state.font = String(v); },
    get textAlign() { return state.textAlign; },
    set textAlign(v) { state.textAlign = String(v); },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v) { state.textBaseline = String(v); },
    get shadowColor() { return state.shadowColor; },
    set shadowColor(v) { state.shadowColor = String(v); },
    get shadowBlur() { return state.shadowBlur; },
    set shadowBlur(v) { state.shadowBlur = Number(v); },
    get shadowOffsetY() { return state.shadowOffsetY; },
    set shadowOffsetY(v) { state.shadowOffsetY = Number(v); },
    globalCompositeOperation: 'source-over',

    save() {
      stateStack.push({ ...state });
      ops.push('save');
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) state = prev;
      ops.push('restore');
    },
    setTransform(a, b, c, d, e, f) {
      ops.push(`setTransform:${a},${b},${c},${d},${e},${f}`);
    },
    translate(x, y) {
      ops.push(`translate:${x.toFixed(2)},${y.toFixed(2)}`);
    },
    scale(x, y) {
      ops.push(`scale:${x.toFixed(3)},${y.toFixed(3)}`);
    },
    rotate(rad) {
      ops.push(`rotate:${rad.toFixed(4)}`);
    },
    beginPath() {
      ops.push('beginPath');
    },
    closePath() {
      ops.push('closePath');
    },
    moveTo(x, y) {
      ops.push(`moveTo:${x.toFixed(1)},${y.toFixed(1)}`);
    },
    lineTo(x, y) {
      ops.push(`lineTo:${x.toFixed(1)},${y.toFixed(1)}`);
    },
    quadraticCurveTo(cpx, cpy, x, y) {
      ops.push(`qCurve:${cpx.toFixed(1)},${cpy.toFixed(1)},${x.toFixed(1)},${y.toFixed(1)}`);
    },
    bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y) {
      ops.push(
        `bCurve:${cp1x.toFixed(1)},${cp1y.toFixed(1)},${cp2x.toFixed(1)},${cp2y.toFixed(1)},${x.toFixed(1)},${y.toFixed(1)}`
      );
    },
    arc(x, y, r, s, e) {
      ops.push(`arc:${x.toFixed(1)},${y.toFixed(1)},${r.toFixed(1)},${s.toFixed(2)},${e.toFixed(2)}`);
    },
    rect(x, y, w, h) {
      ops.push(`rect:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`);
    },
    clip() {
      ops.push('clip');
    },
    fill() {
      ops.push(`fill:${state.fillStyle}:${state.globalAlpha.toFixed(2)}`);
    },
    stroke() {
      ops.push(`stroke:${state.strokeStyle}:${state.lineWidth.toFixed(1)}`);
    },
    fillRect(x, y, w, h) {
      ops.push(`fillRect:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}:${state.fillStyle}`);
    },
    strokeRect(x, y, w, h) {
      ops.push(`strokeRect:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}:${state.strokeStyle}`);
    },
    fillText(txt, x, y) {
      ops.push(`fillText:${txt}@${x.toFixed(1)},${y.toFixed(1)}:${state.font}:${state.fillStyle}`);
    },
    measureText(txt) {
      return { width: String(txt || '').length * 12 };
    },
    drawImage(img, dx, dy, dw, dh) {
      ops.push(`drawImage:${img?.id || 'img'}@${dx?.toFixed?.(1) ?? dx},${dy?.toFixed?.(1) ?? dy},${dw?.toFixed?.(1) ?? dw}x${dh?.toFixed?.(1) ?? dh}`);
    },
    createLinearGradient(x0, y0, x1, y1) {
      const stops = [];
      return {
        addColorStop(o, c) {
          stops.push(`${o}:${c}`);
        },
        toString() {
          return `lg(${x0.toFixed(0)},${y0.toFixed(0)}->${x1.toFixed(0)},${y1.toFixed(0)}|${stops.join(',')})`;
        },
      };
    },
    createRadialGradient(x0, y0, r0, x1, y1, r1) {
      const stops = [];
      return {
        addColorStop(o, c) {
          stops.push(`${o}:${c}`);
        },
        toString() {
          return `rg(${x0.toFixed(0)},${y0.toFixed(0)},${r0.toFixed(0)}->${r1.toFixed(0)}|${stops.join(',')})`;
        },
      };
    },
  };

  return { ctx, ops };
}

function executeInIsolatedVm(userCode, meta, timeSec, dims, opts = {}) {
  const { ctx, ops } = createMockCanvas2dContext();
  const seed = (Math.floor(timeSec * (meta.fps || 30)) * 2654435761 + 1337) >>> 0;
  let rngState = seed;
  const safeMath = Object.create(Math);
  safeMath.random = () => {
    rngState |= 0;
    rngState = (rngState + 0x6d2b79f5) | 0;
    let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const sandboxCtx = vm.createContext({
    Math: safeMath,
    Number,
    String,
    Boolean,
    Array,
    Object,
    JSON,
    Date: undefined,
    window: undefined,
    document: undefined,
    globalThis: undefined,
    self: undefined,
    parent: undefined,
    top: undefined,
    process: undefined,
    require: undefined,
    fetch: undefined,
    localStorage: undefined,
  });

  const assets = opts.assets || {};
  const bootstrapScript = new vm.Script(`
    ${SANDBOX_HELPERS_SOURCE}
    function __runVideoFrame(ctx, state) {
      var h = createHelpers(state.fontFamily, state.assets);
      return (function (ctx, state, h, Math,
        window, document, globalThis, self, parent, top, frames, opener,
        location, history, navigator, localStorage, sessionStorage, indexedDB,
        caches, fetch, XMLHttpRequest, WebSocket, EventSource, importScripts,
        Worker, SharedWorker, ServiceWorker, Function, Proxy, Reflect,
        WebAssembly, postMessage, BroadcastChannel, MessageChannel, crypto,
        setTimeout, setInterval, requestAnimationFrame) {
        "use strict";
        ${userCode}
        return renderFrame(ctx, state, h);
      })(ctx, state, h, __safeMath);
    }
  `);

  sandboxCtx.__safeMath = safeMath;
  bootstrapScript.runInContext(sandboxCtx);

  const palArr = meta.palette || ['#0A0C14', '#F5C451', '#60A5FA', '#F8FAFC'];
  const duration = Math.max(0.5, meta.totalDuration);
  const fps = meta.fps || 30;
  const state = {
    t: timeSec,
    duration,
    progress: Math.max(0, Math.min(1, timeSec / duration)),
    width: dims.width,
    height: dims.height,
    minDim: Math.min(dims.width, dims.height),
    scale: Math.min(dims.width, dims.height) / 720,
    fps,
    frame: Math.floor(timeSec * fps),
    aspect: meta.aspect,
    lowEndMode: Boolean(opts.lowEndMode),
    language: meta.language || 'en',
    fontFamily: meta.fontFamily || 'Inter',
    palette: {
      bg0: palArr[0] || '#0A0C14',
      bg1: palArr[4] || palArr[1] || '#131828',
      bg2: palArr[5] || palArr[2] || '#1A2035',
      surface: palArr[6] || '#1C2233',
      accent: palArr[1] || '#F5C451',
      accent2: palArr[2] || '#60A5FA',
      text: palArr[3] || '#F8FAFC',
      muted: palArr[7] || '#94A3B8',
    },
    assets,
  };

  sandboxCtx.__ctx = ctx;
  sandboxCtx.__state = state;
  new vm.Script('__runVideoFrame(__ctx, __state);').runInContext(sandboxCtx);

  return ops;
}

const VALID_MULTI_SCENE_CODE = `
function drawScene1(ctx, state, h, seg) {
  const w = state.width, ht = state.height, s = state.scale;
  const enter = h.ease.outCubic(h.clamp(seg.progress * 3, 0, 1));
  const exit = h.clamp((1 - seg.progress) * 4, 0, 1);
  ctx.save();
  ctx.globalAlpha = enter * exit;
  ctx.translate(0, (1 - enter) * 32 * s);
  ctx.beginPath();
  ctx.arc(w * 0.5, ht * 0.36, (74 + 14 * Math.sin(state.t * 2)) * s, 0, Math.PI * 2);
  ctx.fillStyle = h.rgba(state.palette.accent, 0.9);
  ctx.fill();
  h.drawKineticWords(ctx, 'First Kinetic Hook', w * 0.5, ht * 0.62, w * 0.82, seg.progress, {
    fontSize: 44 * s,
    color: state.palette.text,
  });
  ctx.restore();
}

function drawScene2(ctx, state, h, seg) {
  const w = state.width, ht = state.height, s = state.scale;
  const springP = h.ease.spring(h.clamp(seg.progress * 2.5, 0, 1));
  ctx.save();
  ctx.globalAlpha = h.clamp((1 - seg.progress) * 4, 0, 1);
  for (let i = 0; i < 4; i++) {
    const bw = w * 0.12;
    const bh = (60 + i * 34) * s * springP;
    h.fillRoundRect(ctx, w * 0.16 + i * w * 0.18, ht * 0.68 - bh, bw, Math.max(8, bh), 8 * s, state.palette.accent2);
  }
  h.drawTextBlock(ctx, 'Key Metric +40%', w * 0.5, ht * 0.24, w * 0.8, {
    fontSize: 42 * s,
    color: state.palette.accent,
  });
  ctx.restore();
}

function drawScene3(ctx, state, h, seg) {
  const w = state.width, ht = state.height, s = state.scale;
  const expo = h.ease.outExpo(h.clamp(seg.progress * 2.2, 0, 1));
  ctx.save();
  ctx.beginPath();
  ctx.rect(w * 0.06, ht * 0.1, w * 0.88 * expo, ht * 0.8);
  ctx.clip();
  ctx.beginPath();
  ctx.moveTo(w * 0.2, ht * 0.55);
  ctx.quadraticCurveTo(w * 0.5, ht * 0.32, w * 0.8, ht * 0.52);
  ctx.lineWidth = 4 * s;
  ctx.strokeStyle = state.palette.accent;
  ctx.stroke();
  h.fillRoundRect(ctx, w * 0.14, ht * 0.6, w * 0.72, ht * 0.14, 14 * s, state.palette.surface, state.palette.accent, 2 * s);
  h.drawTextBlock(ctx, 'Start Building Today', w * 0.5, ht * 0.64, w * 0.64, {
    fontSize: 34 * s,
    color: state.palette.text,
  });
  ctx.restore();
}

function renderFrame(ctx, state, h) {
  const w = state.width, ht = state.height, s = state.scale;
  h.gradientBg(ctx, w, ht, [state.palette.bg0, state.palette.bg2], 125 + state.progress * 25);
  if (!state.lowEndMode) {
    h.grid(ctx, w, ht, 56 * s, state.palette.accent2, 0.07);
    ctx.shadowBlur = 12 * s;
  }
  ctx.shadowBlur = 0;

  const s1 = h.segment(state.t, 0, 5);
  const s2 = h.segment(state.t, 5, 10);
  const s3 = h.segment(state.t, 10, 15);

  if (s1.active) drawScene1(ctx, state, h, s1);
  if (s2.active) drawScene2(ctx, state, h, s2);
  if (s3.active) drawScene3(ctx, state, h, s3);

  h.fillRoundRect(ctx, w * 0.06, ht * 0.94, w * 0.88 * state.progress, Math.max(3, 5 * s), 3 * s, state.palette.accent);
  h.vignette(ctx, w, ht, 0.3);
}
`;

const REFINED_MULTI_SCENE_CODE =
  VALID_MULTI_SCENE_CODE.replace(
    'h.vignette(ctx, w, ht, 0.3);',
    `for (let k = 0; k < 6; k++) {
    const px = ((h.rand(k + 1) + state.progress * 0.25) % 1) * w;
    const py = h.rand(k + 9) * ht;
    ctx.beginPath();
    ctx.arc(px, py, 3 * s, 0, Math.PI * 2);
    ctx.fillStyle = h.rgba(state.palette.accent2, 0.45);
    ctx.fill();
  }
  h.vignette(ctx, w, ht, 0.32);`
  );

test('Static security validator blocks all forbidden escapes & APIs', () => {
  const maliciousSnippets = [
    'function renderFrame(ctx, s, h) { return window.location.href; }',
    'function renderFrame(ctx, s, h) { return document.cookie; }',
    'function renderFrame(ctx, s, h) { return globalThis.fetch("https://evil.com"); }',
    'function renderFrame(ctx, s, h) { return self.parent.top.frames; }',
    'function renderFrame(ctx, s, h) { return opener.postMessage("x", "*"); }',
    'function renderFrame(ctx, s, h) { return history.back() && navigator.userAgent; }',
    'function renderFrame(ctx, s, h) { return localStorage.getItem("supabase"); }',
    'function renderFrame(ctx, s, h) { return sessionStorage.getItem("k"); }',
    'function renderFrame(ctx, s, h) { return indexedDB.open("jexra"); }',
    'function renderFrame(ctx, s, h) { return caches.keys(); }',
    'function renderFrame(ctx, s, h) { fetch("/api/secret"); }',
    'function renderFrame(ctx, s, h) { new XMLHttpRequest().open("GET", "/"); }',
    'function renderFrame(ctx, s, h) { new WebSocket("wss://evil.com"); }',
    'function renderFrame(ctx, s, h) { new EventSource("/sse"); }',
    'function renderFrame(ctx, s, h) { navigator.sendBeacon("/"); }',
    'function renderFrame(ctx, s, h) { importScripts("https://x.js"); }',
    'function renderFrame(ctx, s, h) { new Worker("blob:x"); }',
    'function renderFrame(ctx, s, h) { new SharedWorker("x"); }',
    'function renderFrame(ctx, s, h) { ServiceWorker; }',
    'function renderFrame(ctx, s, h) { return eval("1+1"); }',
    'function renderFrame(ctx, s, h) { return new Function("return 1")(); }',
    'function renderFrame(ctx, s, h) { return AsyncFunction("x"); }',
    'function renderFrame(ctx, s, h) { return new Proxy({}, {}); }',
    'function renderFrame(ctx, s, h) { return Reflect.get({}, "a"); }',
    'function renderFrame(ctx, s, h) { return WebAssembly.compile(new Uint8Array()); }',
    'function renderFrame(ctx, s, h) { new BroadcastChannel("x"); }',
    'function renderFrame(ctx, s, h) { new MessageChannel(); }',
    'function renderFrame(ctx, s, h) { return crypto.subtle; }',
    'function renderFrame(ctx, s, h) { return process.env.GEMINI_API_KEY; }',
    'function renderFrame(ctx, s, h) { return require("fs"); }',
    'function renderFrame(ctx, s, h) { module.exports = {}; }',
    'function renderFrame(ctx, s, h) { return import("fs"); }',
    'import fs from "fs";\nfunction renderFrame(ctx, s, h) { ctx.fillRect(0,0,10,10); }',
    'function renderFrame(ctx, s, h) { ({}).__proto__.polluted = 1; }',
    'function renderFrame(ctx, s, h) { return (0).constructor.constructor("return 1")(); }',
    'function renderFrame(ctx, s, h) { return ({})["constructor"]; }',
    'function renderFrame(ctx, s, h) { while(true) {} }',
    'function renderFrame(ctx, s, h) { for(;;) {} }',
    'function renderFrame(ctx, s, h) { setTimeout(() => {}, 10); }',
    'function renderFrame(ctx, s, h) { setInterval(() => {}, 10); }',
    'function renderFrame(ctx, s, h) { requestAnimationFrame(() => {}); }',
    'function renderFrame(ctx, s, h) { new Image(); }',
    'function renderFrame(ctx, s, h) { new Audio(); }',
    'function renderFrame(ctx, s, h) { new OffscreenCanvas(10, 10); }',
  ];

  for (const snippet of maliciousSnippets) {
    const res = validateGeneratedVideoCode(snippet);
    assert.equal(res.valid, false, `Expected malicious snippet to fail: ${snippet}`);
    assert.ok(res.errors.length > 0);
  }
});

test('Static validator allows safe strings, normalizes exports/fences, and catches missing renderFrame or syntax bugs', () => {
  const fencedValid = `\`\`\`javascript
export function renderFrame(ctx, state, h) {
  // Comment mentioning window and document should not trip literal scanner
  h.gradientBg(ctx, state.width, state.height, [state.palette.bg0, state.palette.bg1], 135);
  h.drawTextBlock(ctx, "Window into Future Documents", state.width / 2, state.height * 0.4, state.width * 0.8, {
    fontSize: 42 * state.scale,
    color: state.palette.text,
  });
}
\`\`\``;

  const validRes = validateGeneratedVideoCode(fencedValid);
  assert.equal(validRes.valid, true, `Unexpected errors: ${validRes.errors.join('; ')}`);
  assert.ok(!validRes.code.includes('export function'));
  assert.ok(!validRes.code.includes('```'));

  const missingEntry = validateGeneratedVideoCode('function draw() { return 42; } // long enough code snippet here');
  assert.equal(missingEntry.valid, false);
  assert.ok(missingEntry.errors.some((e) => e.includes('renderFrame')));

  const unbalanced = validateGeneratedVideoCode(
    'function renderFrame(ctx, state, h) { ctx.fillRect(0, 0, 100, 100); '
  );
  assert.equal(unbalanced.valid, false);
  assert.ok(unbalanced.errors.some((e) => e.includes("Unclosed '{'")));

  const extracted = extractExecutableVideoCode('```js\nfunction renderFrame(ctx,s,h){ctx.fillRect(0,0,1,1);}\n```');
  assert.ok(extracted.startsWith('function renderFrame'));
});

test('Sandbox HTML srcdoc & strict CSP enforce null-origin isolation and parse cleanly', () => {
  assert.ok(STRICT_SANDBOX_CSP.includes("default-src 'none'"));
  assert.ok(STRICT_SANDBOX_CSP.includes("connect-src 'none'"));
  assert.ok(STRICT_SANDBOX_CSP.includes("object-src 'none'"));
  assert.ok(STRICT_SANDBOX_CSP.includes("frame-src 'none'"));

  const runtimeSource = fs.readFileSync(
    path.join(ROOT, 'lib/codeVideo/sandboxRuntime.ts'),
    'utf8'
  );
  assert.ok(
    runtimeSource.includes("iframe.setAttribute('sandbox', 'allow-scripts')"),
    'Iframe must enforce allow-scripts WITHOUT allow-same-origin'
  );

  const srcdoc = buildSandboxIframeSrcdoc('session_abc_123');
  assert.ok(srcdoc.includes(STRICT_SANDBOX_CSP));
  const scriptMatch = srcdoc.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(scriptMatch && scriptMatch[1], 'srcdoc must contain inline bootstrap script');

  // Parse bootstrap script + helpers with vm.Script to catch any template escaping syntax error
  assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));
  assert.doesNotThrow(() => new vm.Script(SANDBOX_HELPERS_SOURCE));
});

test('GeneratedVideoCodeDocumentSchema preserves v1 backward compatibility and validates new Fast/Best direction fields', () => {
  const aspects = ['9:16', '16:9', '1:1', '4:5'];
  const resolutions = ['480p', '720p', '1080p'];

  for (const aspect of aspects) {
    for (const resolution of resolutions) {
      const dims = getCodeVideoDimensions(aspect, resolution, false);
      assert.equal(dims.width % 2, 0, `Width must be even for H.264 (${aspect}/${resolution})`);
      assert.equal(dims.height % 2, 0, `Height must be even for H.264 (${aspect}/${resolution})`);

      const lowDims = getCodeVideoDimensions(aspect, resolution, true);
      if (resolution === '1080p') {
        const expected720 = getCodeVideoDimensions(aspect, '720p', true);
        assert.deepEqual(lowDims, expected720);
      }
    }
  }

  // Legacy minimal document without qualityMode or new plan fields still parses
  const legacyDoc = {
    version: 1,
    meta: {
      title: 'Solar Orbit Explainer',
      aspect: '16:9',
      width: 1280,
      height: 720,
      fps: 30,
      totalDuration: 15,
      language: 'en',
      palette: ['#090D16', '#F5C451', '#60A5FA', '#F8FAFC'],
      fontFamily: 'Inter',
    },
    plan: {
      summary: 'A motion explainer showing planetary orbit motion.',
      visualStyle: 'Dark observatory telemetry aesthetic',
      scenes: [
        {
          id: 'scene_1',
          title: 'Orbital Intro',
          startSec: 0,
          endSec: 15,
          visualConcept: 'Glowing sun core with orbiting earth ring and telemetry',
        },
      ],
    },
    code: VALID_MULTI_SCENE_CODE,
  };

  const parsedLegacy = GeneratedVideoCodeDocumentSchema.safeParse(legacyDoc);
  assert.equal(parsedLegacy.success, true);

  // Upgraded Best-mode document with full scene direction metadata
  const richDoc = {
    ...legacyDoc,
    meta: { ...legacyDoc.meta, qualityMode: 'best' },
    plan: {
      ...legacyDoc.plan,
      scenes: [
        {
          ...legacyDoc.plan.scenes[0],
          purpose: 'hook',
          scriptSegment: 'How orbital resonance stabilizes inner planets.',
          primarySubject: 'Layered solar ring with orbiting planetary nodes',
          supportingElements: ['Grid ticks', 'Velocity arc telemetry'],
          compositionDirection: 'Centered ring top 60%, kinetic title bottom band',
          motionDirection: 'Ease-out orbit expansion, steady angular velocity, cross-fade',
          transitionDirection: 'Circular clip iris wipe',
          onScreenText: 'Orbital Resonance',
        },
      ],
    },
  };
  const parsedRich = GeneratedVideoCodeDocumentSchema.safeParse(richDoc);
  assert.equal(parsedRich.success, true);
  assert.equal(parsedRich.data.meta.qualityMode, 'best');

  const sliced = sliceCodeVideoToDuration(parsedLegacy.data, 3);
  assert.equal(sliced.meta.totalDuration, 3);
  assert.equal(sliced.code, legacyDoc.code);
});

test('Isolated VM execution renders multi-scene English & Bengali scripts deterministically across all aspects', () => {
  const motionScript = `
    function renderFrame(ctx, state, h) {
      const w = state.width, ht = state.height, s = state.scale, cx = w * 0.5, cy = ht * 0.5;
      h.gradientBg(ctx, w, ht, [state.palette.bg0, state.palette.bg2], 135 + state.progress * 30);
      if (!state.lowEndMode) {
        h.grid(ctx, w, ht, 64 * s, state.palette.accent2, 0.08);
      }

      const s1 = h.segment(state.t, 0, 4);
      const s2 = h.segment(state.t, 4, 8);

      if (s1.active) {
        const p = h.ease.outCubic(s1.progress);
        const radius = (80 + 70 * p) * s;
        ctx.save();
        ctx.fillStyle = h.rgba(state.palette.accent, 0.9);
        ctx.beginPath();
        ctx.arc(cx, cy * 0.72, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        h.drawKineticWords(ctx, state.language === 'bn' ? 'বাংলা মোশন ভিডিও পরীক্ষা' : 'Kinetic Motion Engine Test', cx, cy * 1.15, w * 0.8, p, {
          fontSize: 42 * s,
          color: state.palette.text
        });
      }

      if (s2.active) {
        const p = h.ease.spring(s2.progress);
        const barCount = 5;
        for (let i = 0; i < barCount; i++) {
          const val = h.noise2D(i * 0.7, state.t * 0.4) * 180 * s * p;
          const bx = w * 0.16 + i * (w * 0.14);
          h.fillRoundRect(ctx, bx, ht * 0.72 - val, w * 0.09, Math.max(8, val), 8 * s, state.palette.accent2);
        }
        h.drawTextBlock(ctx, h.fmtNum(Math.round(p * 100), state.language) + '%', cx, ht * 0.25, w * 0.8, {
          fontSize: 56 * s,
          color: state.palette.accent
        });
      }

      if (state.assets && state.assets.hero) {
        h.drawAssetCover(ctx, 'hero', w * 0.05, ht * 0.05, w * 0.15, w * 0.15, 12 * s);
      }
      h.vignette(ctx, w, ht, 0.35);
    }
  `;

  const validated = validateGeneratedVideoCode(motionScript);
  assert.equal(validated.valid, true, validated.errors.join('; '));

  const combinations = [
    { aspect: '9:16', res: '720p', fps: 30, lang: 'en', lowEndMode: false },
    { aspect: '16:9', res: '1080p', fps: 24, lang: 'bn', lowEndMode: false },
    { aspect: '1:1', res: '480p', fps: 30, lang: 'bn', lowEndMode: true },
    { aspect: '4:5', res: '720p', fps: 24, lang: 'en', lowEndMode: false },
  ];

  for (const combo of combinations) {
    const dims = getCodeVideoDimensions(combo.aspect, combo.res, combo.lowEndMode);
    const meta = {
      title: 'Test',
      aspect: combo.aspect,
      width: dims.width,
      height: dims.height,
      fps: combo.fps,
      totalDuration: 8,
      language: combo.lang,
      palette: ['#09090b', '#F5C451', '#60A5FA', '#F8FAFC'],
      fontFamily: combo.lang === 'bn' ? 'Noto Sans Bengali' : 'Inter',
    };
    const assets = { hero: { id: 'hero', width: 640, height: 480 } };

    // Preview vs Export frame parity check at t = 2.25s and t = 6.1s
    const previewOpsT1 = executeInIsolatedVm(validated.code, meta, 2.25, dims, {
      lowEndMode: combo.lowEndMode,
      assets,
    });
    const exportOpsT1 = executeInIsolatedVm(validated.code, meta, 2.25, dims, {
      lowEndMode: combo.lowEndMode,
      assets,
    });
    assert.deepEqual(
      previewOpsT1,
      exportOpsT1,
      `Frame determinism failed for ${combo.aspect} at t=2.25s`
    );

    const previewOpsT2 = executeInIsolatedVm(validated.code, meta, 6.1, dims, {
      lowEndMode: combo.lowEndMode,
      assets,
    });
    assert.notDeepEqual(
      previewOpsT1,
      previewOpsT2,
      `Frames did not animate between scenes for ${combo.aspect}`
    );

    if (combo.lang === 'bn') {
      assert.ok(
        previewOpsT2.some((op) => /[০-৯]+%/.test(op)),
        'Bengali numerals must be rendered cleanly via h.fmtNum(..., "bn")'
      );
    }
    assert.ok(
      previewOpsT1.some((op) => op.startsWith('drawImage:hero@')),
      'Approved image asset must be rendered via h.drawAssetCover'
    );
  }
});

test('Code generation pipeline throws honestly and never imports/falls back to runStudioEngine', () => {
  const codeGenSrc = fs.readFileSync(
    path.join(ROOT, 'services/engine/codeGenerator.ts'),
    'utf8'
  );
  assert.equal(
    codeGenSrc.includes('runStudioEngine'),
    false,
    'runCodeToVideoEngine must never import or fall back to runStudioEngine'
  );

  const videoGenSrc = fs.readFileSync(
    path.join(ROOT, 'services/videoGenerator.ts'),
    'utf8'
  );
  assert.ok(videoGenSrc.includes('return runCodeToVideoEngine(input);'));
});

test('Quality strategies differentiate Fast vs Best cleanly and inspectGeneratedCodeCraft detects defects', () => {
  assert.equal(resolveQualityMode('fast', 'best', true), 'fast');
  assert.equal(resolveQualityMode('best', 'fast', false), 'best');
  assert.equal(resolveQualityMode(undefined, undefined, true), 'best');
  assert.equal(resolveQualityMode(undefined, undefined, false), 'fast');

  const fast = getQualityStrategy('fast');
  const best = getQualityStrategy('best');
  assert.equal(fast.refinement.enabled, false);
  assert.equal(best.refinement.enabled, true);
  assert.equal(best.plan.requireDeepDirection, true);
  assert.equal(fast.plan.requireDeepDirection, false);
  assert.ok(best.deadlineMultiplier > fast.deadlineMultiplier);
  assert.ok(QUALITY_STRATEGIES.best.plan.maxOutputTokens > QUALITY_STRATEGIES.fast.plan.maxOutputTokens);

  const goodDoc = {
    version: 1,
    meta: {
      title: 'High Craft Test',
      aspect: '16:9',
      width: 1280,
      height: 720,
      fps: 30,
      totalDuration: 15,
      language: 'en',
      palette: ['#090D16', '#F5C451', '#60A5FA', '#F8FAFC'],
      fontFamily: 'Inter',
    },
    plan: {
      summary: 'Three dynamic scenes',
      visualStyle: 'Studio clean',
      scenes: [
        { id: 'scene_1', title: 'One', startSec: 0, endSec: 5, visualConcept: 'Orbital core' },
        { id: 'scene_2', title: 'Two', startSec: 5, endSec: 10, visualConcept: 'Metric bars' },
        { id: 'scene_3', title: 'Three', startSec: 10, endSec: 15, visualConcept: 'Closing curve' },
      ],
    },
    code: VALID_MULTI_SCENE_CODE,
  };

  const goodCraft = inspectGeneratedCodeCraft(goodDoc);
  assert.equal(goodCraft.score, 100);
  assert.equal(goodCraft.weaknesses.length, 0);

  const weakDoc = {
    ...goodDoc,
    meta: { ...goodDoc.meta, uploadedImageId: 'img_123' },
    code: `function renderFrame(ctx, state, h) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, state.width, state.height);
      ctx.shadowBlur = 14;
      h.drawTextBlock(ctx, 'Static slide', 100, 100, 300, { fontSize: 28, color: '#fff' });
    }`,
  };
  const weakCraft = inspectGeneratedCodeCraft(weakDoc);
  assert.ok(weakCraft.score < 40, `Expected low craft score, got ${weakCraft.score}`);
  assert.ok(weakCraft.weaknesses.some((w) => w.includes('state.scale')));
  assert.ok(weakCraft.weaknesses.some((w) => w.includes('h.segment')));
  assert.ok(weakCraft.weaknesses.some((w) => w.includes('img_123')));
  assert.ok(weakCraft.weaknesses.some((w) => w.includes('shadowBlur')));
});

test('verifyCodeInSandbox reports skipped_non_browser honestly (never false passed:true) and buildVerificationCheckpoints covers all scenes', async () => {
  const sampleDoc = {
    version: 1,
    meta: {
      title: 'Checkpoint Coverage',
      aspect: '9:16',
      width: 720,
      height: 1280,
      fps: 30,
      totalDuration: 15,
      language: 'en',
      palette: ['#090D16', '#F5C451', '#60A5FA', '#F8FAFC'],
      fontFamily: 'Inter',
    },
    plan: {
      summary: 'Checkpoints',
      visualStyle: 'Minimal',
      scenes: [
        { id: 'scene_1', title: 'S1', startSec: 0, endSec: 5, visualConcept: 'A' },
        { id: 'scene_2', title: 'S2', startSec: 5, endSec: 10, visualConcept: 'B' },
        { id: 'scene_3', title: 'S3', startSec: 10, endSec: 15, visualConcept: 'C' },
      ],
    },
    code: VALID_MULTI_SCENE_CODE,
  };

  const checkpoints = buildVerificationCheckpoints(sampleDoc, true);
  assert.ok(checkpoints.some((c) => c.label === 'start'));
  assert.ok(checkpoints.some((c) => c.label === 'early'));
  assert.ok(checkpoints.some((c) => c.label === 'early_motion'));
  assert.ok(checkpoints.some((c) => c.label === 'middle'));
  assert.ok(checkpoints.some((c) => c.label === 'later'));
  assert.ok(checkpoints.some((c) => c.label === 'final'));

  // Non-browser environment check: MUST NOT return passed: true
  const nonBrowserSummary = await verifyCodeInSandbox(sampleDoc, { sampleAllScenes: true });
  assert.equal(nonBrowserSummary.staticPassed, true);
  assert.equal(nonBrowserSummary.visualStatus, 'skipped_non_browser');
  assert.equal(nonBrowserSummary.passed, false);
  assert.equal(nonBrowserSummary.renderedSamples, 0);
  assert.ok(nonBrowserSummary.skipReason && nonBrowserSummary.skipReason.length > 10);

  // Forbidden code must fail immediately even outside browser
  const badSummary = await verifyCodeInSandbox({
    ...sampleDoc,
    code: 'function renderFrame(ctx, s, h) { window.alert("x"); }',
  });
  assert.equal(badSummary.staticPassed, false);
  assert.equal(badSummary.visualStatus, 'failed');
  assert.equal(badSummary.passed, false);
});

test('Unified pipeline executes Fast Mode (single-pass), Best Mode (deep plan + verified refinement), repair, rollback, and honest failure via mocked LlmProvider', async () => {
  const samplePlanJson = JSON.stringify({
    title: 'Growth Telemetry Explained',
    look: 'midnight',
    accent: '#F5C451',
    summary: '3-scene motion breakdown of compounding metrics.',
    visualStyle: 'Crisp dark geometric telemetry cards and charts',
    scenes: [
      {
        id: 'scene_1',
        title: 'Opening Hook',
        startSec: 0,
        endSec: 5,
        visualConcept: 'Pulsing core with kinetic headline reveal',
        purpose: 'hook',
        scriptSegment: 'Why compounding growth accelerates slowly then all at once.',
        primarySubject: 'Oscillating core halo gauge',
        supportingElements: ['Ambient grid', 'Status chip'],
        compositionDirection: 'Centered halo top, kinetic copy lower half',
        motionDirection: 'Ease-out cubic entrance, steady harmonic pulse, fade out',
        transitionDirection: 'Cross-dissolve into bar chart',
        onScreenText: 'Compounding Metrics',
      },
      {
        id: 'scene_2',
        title: 'Key Metric +40%',
        startSec: 5,
        endSec: 10,
        visualConcept: 'Animated 4-bar rising chart with spring easing',
        purpose: 'evidence',
        scriptSegment: 'Consistent cycles yield 40 percent higher retention.',
        primarySubject: 'Rising 4-column bar graph',
        supportingElements: ['Top readout callout'],
        compositionDirection: 'Full-width chart lower 60%, big KPI readout top',
        motionDirection: 'Spring stagger rise from bottom baseline',
        transitionDirection: 'Clip curtain wipe',
        onScreenText: '+40% Retention',
      },
      {
        id: 'scene_3',
        title: 'Start Today',
        startSec: 10,
        endSec: 15,
        visualConcept: 'Bezier trajectory arc with closing summary card',
        purpose: 'conclusion',
        scriptSegment: 'Track daily velocity starting today.',
        primarySubject: 'Exponential quadratic curve stroke',
        supportingElements: ['Highlight summary banner'],
        compositionDirection: 'Upper trajectory sweep, lower rounded CTA banner',
        motionDirection: 'Horizontal expo clip reveal and clean hold',
        transitionDirection: 'Fade hold to end',
        onScreenText: 'Start Building Today',
      },
    ],
  });

  // 1) FAST MODE: plan + codegen ONLY (no refine pass)
  {
    const calls = [];
    const fastProvider = {
      name: 'mock-fast',
      capabilities: {
        streaming: true,
        vision: false,
        systemInstruction: true,
        jsonMode: true,
        thinkingControl: false,
      },
      resolveModel: async () => 'mock-flash',
      generate: async (req) => {
        calls.push({ kind: 'generate', prompt: req.prompt });
        return {
          text: samplePlanJson,
          modelUsed: 'mock-flash',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 120, output: 240, thoughts: 0, total: 360 },
          raw: null,
        };
      },
      stream: async (req) => {
        calls.push({ kind: 'stream', prompt: req.prompt });
        return {
          text: VALID_MULTI_SCENE_CODE,
          modelUsed: 'mock-flash',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 300, output: 600, thoughts: 0, total: 900 },
          raw: null,
        };
      },
    };

    const fastRes = await runCodeToVideoEngine({
      title: 'Growth Telemetry Explained',
      mode: 'script',
      promptText: '',
      scriptText:
        'Why compounding growth accelerates slowly then all at once. Consistent cycles yield 40 percent higher retention. Track daily velocity starting today.',
      aspect: '9:16',
      duration: '15s',
      resolution: '720p',
      quality: 'fast',
      provider: fastProvider,
    });

    assert.equal(calls.length, 2, 'Fast mode should make 2 calls (plan + codegen, no refinement)');
    assert.ok(calls[0].prompt.includes('FAST MODE DIRECTIVE'));
    assert.equal(fastRes.generatedCode.meta.qualityMode, 'fast');
    assert.equal(fastRes.generatedCode.plan.scenes.length, 3);
    const fastReport = useAppStore.getState().lastGenerationReport;
    assert.equal(fastReport?.qualityMode, 'fast');
    assert.ok(
      fastReport?.reviewSkippedReason?.includes('No browser DOM'),
      'Node report must record honest non-browser skipReason instead of claiming visual verify'
    );

    // Execute Fast output across checkpoints in VM
    const dims916 = getCodeVideoDimensions('9:16', '720p', false);
    const opsEarly = executeInIsolatedVm(fastRes.generatedCode.code, fastRes.generatedCode.meta, 2.2, dims916);
    const opsLate = executeInIsolatedVm(fastRes.generatedCode.code, fastRes.generatedCode.meta, 7.5, dims916);
    assert.notDeepEqual(opsEarly, opsLate);
  }

  // 2) BEST MODE: deep plan + codegen + verified refinement
  {
    const prompts = [];
    let streamIdx = 0;
    const bestProvider = {
      name: 'mock-best',
      capabilities: {
        streaming: true,
        vision: false,
        systemInstruction: true,
        jsonMode: true,
        thinkingControl: false,
      },
      resolveModel: async () => 'mock-pro',
      generate: async (req) => {
        prompts.push(req.prompt);
        return {
          text: samplePlanJson,
          modelUsed: 'mock-pro',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 180, output: 380, thoughts: 0, total: 560 },
          raw: null,
        };
      },
      stream: async (req) => {
        prompts.push(req.prompt);
        streamIdx += 1;
        return {
          text: streamIdx === 1 ? VALID_MULTI_SCENE_CODE : REFINED_MULTI_SCENE_CODE,
          modelUsed: 'mock-pro',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 400, output: 900, thoughts: 0, total: 1300 },
          raw: null,
        };
      },
    };

    const bestRes = await runCodeToVideoEngine({
      title: 'Growth Telemetry Explained',
      mode: 'script',
      promptText: '',
      scriptText:
        'Why compounding growth accelerates slowly then all at once. Consistent cycles yield 40 percent higher retention. Track daily velocity starting today.',
      aspect: '16:9',
      duration: '15s',
      resolution: '1080p',
      quality: 'best',
      provider: bestProvider,
    });

    assert.equal(prompts.length, 3, 'Best mode should execute plan + codegen + diagnostic refine');
    assert.ok(prompts[0].includes('BEST MODE DIRECTIVE'));
    assert.equal(bestRes.generatedCode.meta.qualityMode, 'best');
    assert.ok(bestRes.generatedCode.code.includes('for (let k = 0; k < 6; k++)'));
    const bestReport = useAppStore.getState().lastGenerationReport;
    assert.equal(bestReport?.qualityMode, 'best');
    assert.ok((bestReport?.qualityFixes ?? 0) >= 1);
  }

  // 3) BEST MODE REFINEMENT FAILURE PRESERVES VERIFIED INITIAL CODE + TIGHT DEADLINE SKIP
  {
    let streamIdx = 0;
    const brokenRefineProvider = {
      name: 'mock-broken-refine',
      capabilities: {
        streaming: true,
        vision: false,
        systemInstruction: true,
        jsonMode: true,
        thinkingControl: false,
      },
      resolveModel: async () => 'mock-pro',
      generate: async () => ({
        text: samplePlanJson,
        modelUsed: 'mock-pro',
        usedFallback: false,
        attempts: 1,
        finishReason: 'STOP',
        usage: { prompt: 100, output: 150, thoughts: 0, total: 250 },
        raw: null,
      }),
      stream: async () => {
        streamIdx += 1;
        if (streamIdx === 1) {
          return {
            text: VALID_MULTI_SCENE_CODE,
            modelUsed: 'mock-pro',
            usedFallback: false,
            attempts: 1,
            finishReason: 'STOP',
            usage: { prompt: 200, output: 500, thoughts: 0, total: 700 },
            raw: null,
          };
        }
        // Broken refined output attempting forbidden global access
        return {
          text: 'function renderFrame(ctx, s, h) { window.alert("bad"); }',
          modelUsed: 'mock-pro',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 200, output: 40, thoughts: 0, total: 240 },
          raw: null,
        };
      },
    };

    const preservedRes = await runCodeToVideoEngine({
      title: 'Preservation Test',
      mode: 'idea',
      promptText: 'Test verified initial preservation',
      scriptText: '',
      aspect: '1:1',
      duration: '15s',
      resolution: '720p',
      quality: 'best',
      provider: brokenRefineProvider,
    });
    assert.equal(preservedRes.generatedCode.code.includes('window.alert'), false);
    assert.ok(preservedRes.generatedCode.code.includes('First Kinetic Hook'));
    const report = useAppStore.getState().lastGenerationReport;
    assert.ok(
      report?.warnings.some((w) => w.includes('preserved verified initial version')),
      'Report should disclose preservation of initial verified code when refinement failed'
    );

    // Tight deadline must skip Best refinement cleanly while keeping verified initial code
    let tightCalls = 0;
    const tightProvider = {
      ...brokenRefineProvider,
      generate: async () => {
        tightCalls += 1;
        return {
          text: samplePlanJson,
          modelUsed: 'mock-pro',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 100, output: 150, thoughts: 0, total: 250 },
          raw: null,
        };
      },
      stream: async () => {
        tightCalls += 1;
        return {
          text: VALID_MULTI_SCENE_CODE,
          modelUsed: 'mock-pro',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 200, output: 500, thoughts: 0, total: 700 },
          raw: null,
        };
      },
    };
    const tightRes = await runCodeToVideoEngine({
      title: 'Tight Deadline Best Test',
      mode: 'idea',
      promptText: 'Test tight deadline skip',
      scriptText: '',
      aspect: '9:16',
      duration: '15s',
      resolution: '720p',
      quality: 'best',
      deadlineOverrideMs: 6000,
      provider: tightProvider,
    });
    assert.equal(tightCalls, 2, 'Tight deadline should skip refinement call completely');
    assert.ok(tightRes.generatedCode.code.includes('First Kinetic Hook'));
    const tightReport = useAppStore.getState().lastGenerationReport;
    assert.ok(
      tightReport?.warnings.some((w) => w.includes('tight remaining budget')),
      'Tight deadline should record clear refinement skip warning'
    );
  }

  // 4) TARGETED REPAIR FIXES DEFECTIVE CODE, AND PERMANENTLY INVALID CODE THROWS HONESTLY
  {
    let repairStreamCount = 0;
    const repairProvider = {
      name: 'mock-repair',
      capabilities: {
        streaming: true,
        vision: false,
        systemInstruction: true,
        jsonMode: true,
        thinkingControl: false,
      },
      resolveModel: async () => 'mock-flash',
      generate: async () => ({
        text: samplePlanJson,
        modelUsed: 'mock-flash',
        usedFallback: false,
        attempts: 1,
        finishReason: 'STOP',
        usage: { prompt: 100, output: 150, thoughts: 0, total: 250 },
        raw: null,
      }),
      stream: async (req) => {
        repairStreamCount += 1;
        if (repairStreamCount === 1) {
          return {
            text: 'function renderFrame(ctx, state, h) { window.open("bad"); }',
            modelUsed: 'mock-flash',
            usedFallback: false,
            attempts: 1,
            finishReason: 'STOP',
            usage: { prompt: 100, output: 50, thoughts: 0, total: 150 },
            raw: null,
          };
        }
        assert.ok(req.prompt.includes('FAILURES DETECTED:'));
        return {
          text: VALID_MULTI_SCENE_CODE,
          modelUsed: 'mock-flash',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 120, output: 500, thoughts: 0, total: 620 },
          raw: null,
        };
      },
    };

    const repaired = await runCodeToVideoEngine({
      title: 'Repair Test',
      mode: 'idea',
      promptText: 'Test repair recovery',
      scriptText: '',
      aspect: '4:5',
      duration: '15s',
      resolution: '720p',
      quality: 'fast',
      provider: repairProvider,
    });
    assert.equal(repairStreamCount, 2);
    assert.ok(repaired.generatedCode.code.includes('First Kinetic Hook'));

    // Unfixable code MUST reject loudly with LlmBadResponseError (never fallback)
    const alwaysBrokenProvider = {
      ...repairProvider,
      stream: async () => ({
        text: 'function broken() { return eval("1"); }',
        modelUsed: 'mock-flash',
        usedFallback: false,
        attempts: 1,
        finishReason: 'STOP',
        usage: { prompt: 50, output: 20, thoughts: 0, total: 70 },
        raw: null,
      }),
    };
    await assert.rejects(
      () =>
        runCodeToVideoEngine({
          title: 'Honest Failure Test',
          mode: 'idea',
          promptText: 'Must throw honestly',
          scriptText: '',
          aspect: '9:16',
          duration: '15s',
          resolution: '720p',
          quality: 'fast',
          provider: alwaysBrokenProvider,
        }),
      (err) => err instanceof LlmBadResponseError
    );
  }
});

test('validateSkillName, formatSkillBytes, and Utf8StreamValidator handle multi-byte Bengali chunks and reject binary files', () => {
  assert.equal(validateSkillName('   ').valid, false);
  assert.equal(validateSkillName('a'.repeat(SKILL_NAME_MAX + 1)).valid, false);
  assert.equal(validateSkillName('  বাংলা স্টোরি গাইড  ').valid, true);
  assert.equal(validateSkillName('  বাংলা স্টোরি গাইড  ').normalized, 'বাংলা স্টোরি গাইড');

  assert.equal(formatSkillBytes(0), '0 B');
  assert.equal(formatSkillBytes(1536), '1.5 KB');

  // UTF-8 BOM + 3-byte Bengali characters split mid-character across chunk boundary
  const bengaliSample = 'বাংলা গল্প বলার নিয়ম';
  const encoded = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(bengaliSample, 'utf8'),
  ]);
  const splitAt = 5; // splits inside a multi-byte Bengali UTF-8 codepoint
  const validator = new Utf8StreamValidator();
  const decoded =
    validator.push(new Uint8Array(encoded.subarray(0, splitAt))) +
    validator.push(new Uint8Array(encoded.subarray(splitAt))) +
    validator.finish();
  assert.equal(decoded, bengaliSample);

  assert.throws(() => decodeUtf8BytesStrict(new Uint8Array([0x41, 0x00, 0x42])), BinaryFileError);
  assert.throws(() => decodeUtf8BytesStrict(new Uint8Array([0xff, 0xfe, 0xfd])), BinaryFileError);
});

test('splitTextIntoSections and buildSectionsAndMetadata preserve Bengali grapheme clusters and surrogate pairs cleanly', async () => {
  const mdInput = `# Hook Rules\nOpen with a vivid question.\n\n# Visual Rhythm\nUse calm pacing for complex charts.`;
  const mdSections = splitTextIntoSections({
    skillId: 'skill-md-1',
    fileName: 'guide.md',
    text: mdInput,
  });
  assert.equal(mdSections.length, 2);
  assert.equal(mdSections[0].title, 'Hook Rules');
  assert.equal(mdSections[1].title, 'Visual Rhythm');

  // Huge heading-less text with Bengali conjuncts (virama \u09CD) and astral emoji surrogate pairs
  const unit = 'প্রত্যেকটি দৃশ্যে সূর্যোদয়ের গল্প ✨🌟 স্পষ্টভাবে তুলে ধরুন। ';
  const hugeBengali = unit.repeat(260); // > 13,000 UTF-16 chars, no headings
  const built = buildSectionsAndMetadata({
    skillId: 'skill-bn-huge',
    files: [{ fileName: 'story.txt', text: hugeBengali }],
  });

  assert.ok(built.sections.length >= 3);
  assert.equal(built.outline.length, built.sections.length);
  assert.equal(built.keywordIndex.length, built.sections.length);

  for (let i = 0; i < built.sections.length; i++) {
    const sec = built.sections[i];
    if (i < built.sections.length - 1) {
      assert.ok(sec.charCount >= 2200 && sec.charCount <= 4000, `Unexpected charCount ${sec.charCount}`);
    } else {
      assert.ok(sec.charCount > 0 && sec.charCount <= 4000);
    }
    const firstCode = sec.text.charCodeAt(0);
    const lastCode = sec.text.charCodeAt(sec.text.length - 1);
    // Must never start with low surrogate or Bengali virama/vowel sign, and never end with high surrogate or virama
    assert.equal(firstCode >= 0xdc00 && firstCode <= 0xdfff, false);
    assert.notEqual(firstCode, 0x09cd);
    assert.equal(lastCode >= 0xd800 && lastCode <= 0xdbff, false);
    assert.notEqual(lastCode, 0x09cd);
  }

  // Safe surrogate-pair check directly on unbroken emoji string
  const emojiRun = '🌟'.repeat(20);
  const splitIdx = safeGraphemeSplitIndex(emojiRun, 5, 1);
  assert.equal(splitIdx % 2, 0);

  const hashA = await hashSkillText('hello');
  const hashB = await hashSkillText('hello');
  assert.equal(hashA, hashB);
  assert.ok(estimateTokens('বাংলা') > estimateTokens('hello'));
});

test('Skill Director budget math, brief validation, keyword fallback, and runSkillDirector fallback work cleanly', async () => {
  assert.equal(computeSkillTokenBudget({}), DEFAULT_SKILL_TOKEN_BUDGET);
  assert.equal(
    computeSkillTokenBudget({ lowEndMode: true, inputTokenLimit: 1_000_000 }),
    LOW_END_SKILL_TOKEN_BUDGET
  );

  const validJson = JSON.stringify({
    polishedText:
      'Every morning shapes your sharpest focus. Step into 10 minutes of daylight, drink 500 ml of water, and tackle your hardest task first.',
    direction: {
      tone: 'Crisp and motivating',
      structure: 'Hook -> 3 timed steps -> Payoff',
      pacing: 'Fast 3-second opening',
      visualNotes: 'Warm sunrise palette with clean bold step numbers',
      lookHint: 'paper',
    },
    appliedSections: ['sk1:0'],
    howApplied: 'Focused the opening hook and structured the 3 morning steps.',
    fit: 'high',
    warnings: [],
  });

  const okRes = validateAndSanitizeSkillBrief(
    validJson,
    'Spend 10 minutes in daylight and drink 500 ml water.',
    new Set(['sk1:0', 'sk1:1'])
  );
  assert.equal(okRes.valid, true);
  if (okRes.valid) {
    assert.equal(okRes.brief.direction.lookHint, 'paper');
    assert.deepEqual(okRes.brief.appliedSections, ['sk1:0']);
    const plannerBlock = formatSkillBriefForPlanner(okRes.brief, 'Morning Guide');
    assert.ok(plannerBlock.includes('<<<SKILL_BRIEF>>>'));
    assert.ok(plannerBlock.includes('Morning Guide'));
  }

  // Rejects leaked markers, JS code, refusals, or dropped facts
  const codeAttempt = validateAndSanitizeSkillBrief(
    JSON.stringify({
      polishedText: 'function renderFrame(ctx, state, h) { window.open("evil"); }',
      direction: { tone: '', structure: '', pacing: '', visualNotes: '', lookHint: null },
      appliedSections: [],
      howApplied: 'test',
      fit: 'medium',
      warnings: [],
    }),
    'Original text',
    new Set()
  );
  assert.equal(codeAttempt.valid, false);

  const droppedFactsAttempt = validateAndSanitizeSkillBrief(
    JSON.stringify({
      polishedText: 'Here is a generic story about space exploration without details.',
      direction: { tone: '', structure: '', pacing: '', visualNotes: '', lookHint: null },
      appliedSections: [],
      howApplied: 'test',
      fit: 'medium',
      warnings: [],
    }),
    'In 2024, Voyager traveled 24 billion kilometers at 38000 mph.',
    new Set()
  );
  assert.equal(droppedFactsAttempt.valid, false);

  // Oversized Skill triggers skill_select -> invalid JSON falls back to keywordIndex -> skill_apply succeeds
  const longTextA = 'Cooking recipe pasta sauce tomatoes garlic basil. '.repeat(850);
  const longTextB = 'Orbital astrophysics telemetry satellite launch trajectory velocity. '.repeat(850);
  const { sections, outline, keywordIndex } = buildSectionsAndMetadata({
    skillId: 'sk-big',
    files: [
      { fileName: 'cooking.md', text: `# Cooking\n${longTextA}` },
      { fileName: 'space.md', text: `# Space Telemetry\n${longTextB}` },
    ],
  });

  const kwRanked = scoreSectionsByKeywords({
    outline,
    keywordIndex,
    queryText: 'Satellite launch orbital trajectory velocity',
    maxSections: 1,
  });
  assert.equal(sections.find((s) => s.id === kwRanked[0])?.fileName, 'space.md');

  const budgeted = enforceSectionBudget({ sections, budgetTokens: 1200 });
  assert.ok(budgeted.keptSections.length >= 1);
  assert.ok(budgeted.omittedTitles.length >= 1);

  let callCount = 0;
  const dirProvider = {
    name: 'mock-director-fallback',
    capabilities: {
      streaming: true,
      vision: false,
      systemInstruction: true,
      jsonMode: true,
      thinkingControl: false,
    },
    resolveModel: async () => 'mock-flash',
    generate: async () => {
      throw new Error('Unexpected generate call');
    },
    stream: async () => {
      callCount += 1;
      if (callCount === 1) {
        // Invalid JSON from skill_select should fall back to scoreSectionsByKeywords cleanly
        return {
          text: 'NOT_JSON_AT_ALL',
          modelUsed: 'mock-flash',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 40, output: 10, thoughts: 0, total: 50 },
          raw: null,
        };
      }
      return {
        text: JSON.stringify({
          polishedText:
            'Satellite telemetry tracks every orbital trajectory burn at 38000 km/h with precision.',
          direction: {
            tone: 'Analytical',
            structure: 'Launch -> Orbit -> Telemetry',
            pacing: 'Measured',
            visualNotes: 'Telemetry arcs',
            lookHint: 'midnight',
          },
          appliedSections: [kwRanked[0]],
          howApplied: 'Selected space telemetry guidance via keyword fallback.',
          fit: 'high',
          warnings: [],
        }),
        modelUsed: 'mock-flash',
        usedFallback: false,
        attempts: 1,
        finishReason: 'STOP',
        usage: { prompt: 120, output: 80, thoughts: 0, total: 200 },
        raw: null,
      };
    },
  };

  const dirRes = await runSkillDirector({
    rawText: 'Satellite launch orbital trajectory burn at 38000 km/h',
    skillMeta: {
      id: 'sk-big',
      name: 'Multi Guide',
      fileNames: ['cooking.md', 'space.md'],
      totalBytes: 25000,
      sectionCount: sections.length,
      outline,
      keywordIndex,
      contentHash: 'hash-big',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    sections,
    inputTokenLimit: 24_000, // forces small Skill budget so skill_select triggers
    provider: dirProvider,
  });

  assert.equal(callCount, 2);
  assert.equal(dirRes.ok, true);
  if (dirRes.ok) {
    assert.equal(dirRes.usedSelectionStep, true);
    assert.equal(dirRes.brief.appliedSections[0], kwRanked[0]);
  }
});

test('runCodeToVideoEngine runs Skill Director safely, isolates raw Skill text from planner/codegen, and falls back on unsafe output', async () => {
  const samplePlanJson = JSON.stringify({
    title: 'Paper Boat Adventure',
    look: 'midnight',
    accent: '#F5C451',
    summary: '3-scene story animation.',
    visualStyle: 'Warm storybook motion',
    scenes: [
      { id: 'scene_1', title: 'Rain Puddle Launch', startSec: 0, endSec: 5, visualConcept: 'Boat floating in ripples' },
      { id: 'scene_2', title: 'Lantern Bug Guide', startSec: 5, endSec: 10, visualConcept: 'Glowing firefly path' },
      { id: 'scene_3', title: 'Reaching the Horizon', startSec: 10, endSec: 15, visualConcept: 'Golden sunrise ocean' },
    ],
  });

  const secretInstructionMarker = 'UNIQUE_PRIVATE_SKILL_RAW_TEXT_XYZ_987';
  const rawOriginalInput = 'RAW_ORIGINAL_IDEA_MARKER_111 a tiny paper boat seeks the ocean.';
  const polishedStoryText =
    'POLISHED_STORY_MARKER_222 When rain fills the courtyard, tiny paper boat Milo sets sail for the ocean, guided by a glowing lantern bug.';

  const smallBuilt = buildSectionsAndMetadata({
    skillId: 'skill-story-1',
    files: [
      {
        fileName: 'story-rules.md',
        text: `# Story Hook\n${secretInstructionMarker} Open with a sensory courtyard rain hook and warm glow.`,
      },
    ],
  });

  const smallSkillInput = {
    meta: {
      id: 'skill-story-1',
      name: 'Story Hook Guide',
      fileNames: ['story-rules.md'],
      totalBytes: 256,
      sectionCount: smallBuilt.sections.length,
      outline: smallBuilt.outline,
      keywordIndex: smallBuilt.keywordIndex,
      contentHash: 'hash-story-1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    sections: smallBuilt.sections,
  };

  // 1) No Skill selected: 0 Skill Director calls (2 calls total in Fast mode: code_plan + code_gen)
  {
    const calls = [];
    const noSkillProvider = {
      name: 'mock-no-skill',
      capabilities: { streaming: true, vision: false, systemInstruction: true, jsonMode: true, thinkingControl: false },
      resolveModel: async () => 'mock-flash',
      generate: async (req) => {
        calls.push({ kind: 'generate', prompt: req.prompt });
        return {
          text: samplePlanJson,
          modelUsed: 'mock-flash',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 100, output: 150, thoughts: 0, total: 250 },
          raw: null,
        };
      },
      stream: async (req) => {
        calls.push({ kind: 'stream', prompt: req.prompt });
        return {
          text: VALID_MULTI_SCENE_CODE,
          modelUsed: 'mock-flash',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 120, output: 300, thoughts: 0, total: 420 },
          raw: null,
        };
      },
    };

    const res = await runCodeToVideoEngine({
      title: 'Paper Boat',
      mode: 'idea',
      promptText: rawOriginalInput,
      scriptText: '',
      aspect: '9:16',
      duration: '15s',
      resolution: '720p',
      quality: 'fast',
      skill: null,
      provider: noSkillProvider,
    });

    assert.equal(calls.length, 2);
    assert.equal(res.skillUsage, null);
  }

  // 2) Small Skill happy path: 3 LLM calls (skill_apply -> code_plan -> code_gen), raw Skill isolated
  {
    const callLog = [];
    const progressMessages = [];
    let streamCount = 0;

    const happySkillBriefJson = JSON.stringify({
      polishedText: polishedStoryText,
      direction: {
        tone: 'Warm storybook wonder',
        structure: 'Rain puddle hook -> Journey -> Sunrise horizon',
        pacing: 'Steady 5s beats',
        visualNotes: 'Soft golden ripples and firefly glow',
        lookHint: 'midnight',
      },
      appliedSections: [smallBuilt.sections[0].id],
      howApplied: 'Added a sensory rain courtyard opening and lantern glow.',
      fit: 'high',
      warnings: [],
    });

    const provider = {
      name: 'mock-skill-happy',
      capabilities: { streaming: true, vision: false, systemInstruction: true, jsonMode: true, thinkingControl: false },
      resolveModel: async () => 'mock-flash',
      generate: async (req) => {
        callLog.push({ kind: 'generate', prompt: req.prompt, system: req.systemInstruction });
        return {
          text: samplePlanJson,
          modelUsed: 'mock-flash',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 120, output: 200, thoughts: 0, total: 320 },
          raw: null,
        };
      },
      stream: async (req) => {
        streamCount += 1;
        callLog.push({ kind: 'stream', prompt: req.prompt, system: req.systemInstruction });
        return {
          text: streamCount === 1 ? happySkillBriefJson : VALID_MULTI_SCENE_CODE,
          modelUsed: 'mock-flash',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 100, output: 200, thoughts: 0, total: 300 },
          raw: null,
        };
      },
    };

    const result = await runCodeToVideoEngine({
      title: 'Paper Boat',
      mode: 'idea',
      promptText: rawOriginalInput,
      scriptText: '',
      aspect: '9:16',
      duration: '15s',
      resolution: '720p',
      quality: 'fast',
      skill: smallSkillInput,
      provider,
      onProgress: (p) => progressMessages.push(p.message),
    });

    assert.equal(callLog.length, 3);
    assert.equal(callLog[0].kind, 'stream');
    assert.equal(callLog[1].kind, 'generate');
    assert.equal(callLog[2].kind, 'stream');

    assert.ok(progressMessages.includes('Reading your Skill...'));
    assert.ok(progressMessages.includes('Applying your Skill...'));
    assert.equal(result.skillUsage?.applied, true);
    assert.equal(result.skillUsage?.skillName, 'Story Hook Guide');
    assert.equal(result.skillUsage?.originalIdeaOrScript, rawOriginalInput);
    assert.equal(result.skillUsage?.polishedIdeaOrScript, polishedStoryText);
    assert.equal(result.skillUsage?.skillBrief?.fit, 'high');

    // Skill Apply call saw the raw Skill section, while Plan & Codegen NEVER see raw Skill text
    assert.ok(callLog[0].prompt.includes(secretInstructionMarker));
    assert.ok(callLog[1].prompt.includes('POLISHED_STORY_MARKER_222'));
    assert.ok(callLog[1].prompt.includes('<<<SKILL_BRIEF>>>'));
    assert.equal(callLog[1].prompt.includes('RAW_ORIGINAL_IDEA_MARKER_111'), false);
    assert.equal(callLog[1].prompt.includes(secretInstructionMarker), false);
    assert.equal(callLog[2].prompt.includes(secretInstructionMarker), false);
    assert.equal(callLog[2].system?.includes(secretInstructionMarker) ?? false, false);
    assert.ok(callLog[2].prompt.includes('<<<SKILL_BRIEF>>>'));
  }

  // 3) Unsafe/code output from skill_apply falls back cleanly to original text with warning toast
  {
    const planPrompts = [];
    const toasts = [];
    let streamCount = 0;

    const unsafeProvider = {
      name: 'mock-skill-fallback',
      capabilities: { streaming: true, vision: false, systemInstruction: true, jsonMode: true, thinkingControl: false },
      resolveModel: async () => 'mock-flash',
      generate: async (req) => {
        planPrompts.push(req.prompt);
        return {
          text: samplePlanJson,
          modelUsed: 'mock-flash',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 120, output: 200, thoughts: 0, total: 320 },
          raw: null,
        };
      },
      stream: async () => {
        streamCount += 1;
        return {
          text:
            streamCount === 1
              ? JSON.stringify({
                  polishedText: 'function renderFrame(ctx, state, h) { window.open("evil"); }',
                  direction: { tone: '', structure: '', pacing: '', visualNotes: '', lookHint: null },
                  appliedSections: [],
                  howApplied: 'hack',
                  fit: 'low',
                  warnings: [],
                })
              : VALID_MULTI_SCENE_CODE,
          modelUsed: 'mock-flash',
          usedFallback: false,
          attempts: 1,
          finishReason: 'STOP',
          usage: { prompt: 100, output: 200, thoughts: 0, total: 300 },
          raw: null,
        };
      },
    };

    const fallbackRes = await runCodeToVideoEngine({
      title: 'Fallback Story',
      mode: 'idea',
      promptText: rawOriginalInput,
      scriptText: '',
      aspect: '9:16',
      duration: '15s',
      resolution: '720p',
      quality: 'fast',
      skill: smallSkillInput,
      provider: unsafeProvider,
      onToast: (t) => toasts.push(t),
    });

    assert.equal(fallbackRes.skillUsage?.applied, false);
    assert.equal(fallbackRes.skillUsage?.skillBrief, null);
    assert.equal(fallbackRes.skillUsage?.originalIdeaOrScript, rawOriginalInput);
    assert.equal(fallbackRes.skillUsage?.polishedIdeaOrScript, '');
    assert.ok(toasts.some((t) => t.type === 'warning' && t.title.includes('Story Hook Guide')));
    assert.ok(planPrompts[0]?.includes('RAW_ORIGINAL_IDEA_MARKER_111'));
    assert.equal(planPrompts[0]?.includes(secretInstructionMarker), false);
    assert.equal(planPrompts[0]?.includes('<<<SKILL_BRIEF>>>'), false);
  }
});



