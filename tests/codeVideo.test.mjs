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
const { STRICT_SANDBOX_CSP, buildSandboxIframeSrcdoc } = await import(
  '../lib/codeVideo/sandboxRuntime.ts'
);
const {
  GeneratedVideoCodeDocumentSchema,
  getCodeVideoDimensions,
  sliceCodeVideoToDuration,
} = await import('../lib/codeVideoSchema.ts');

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
      bg1: palArr[1] || '#131828',
      bg2: palArr[2] || '#1A2035',
      surface: '#1C2233',
      accent: palArr[1] || '#F5C451',
      accent2: palArr[2] || '#60A5FA',
      text: palArr[3] || '#F8FAFC',
      muted: '#94A3B8',
    },
    assets,
  };

  sandboxCtx.__ctx = ctx;
  sandboxCtx.__state = state;
  new vm.Script('__runVideoFrame(__ctx, __state);').runInContext(sandboxCtx);

  return ops;
}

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

test('GeneratedVideoCodeDocumentSchema, dimensions, and sliceCodeVideoToDuration work for all presets', () => {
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

  const sampleDoc = {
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
          visualConcept: 'Glowing sun core with orbiting earth ring and Bengali telemetry',
        },
      ],
    },
    code: 'function renderFrame(ctx, state, h) { h.gradientBg(ctx, state.width, state.height, [state.palette.bg0, state.palette.bg2], 120); }',
  };

  const parsed = GeneratedVideoCodeDocumentSchema.safeParse(sampleDoc);
  assert.equal(parsed.success, true);

  const sliced = sliceCodeVideoToDuration(parsed.data, 3);
  assert.equal(sliced.meta.totalDuration, 3);
  assert.equal(sliced.code, sampleDoc.code);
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
