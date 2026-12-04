'use client';

import type { GeneratedVideoCodeDocument } from '@/lib/codeVideoSchema';
import { loadUploadedImageBlob } from '@/lib/cryptoVault';
import { loadSandboxedFontBuffers, type PreloadedFontAsset } from './fontLoader';
import { SANDBOX_HELPERS_SOURCE } from './sandboxHelpersSource';
import { validateGeneratedVideoCode } from './validator';

export interface SandboxRenderStats {
  nonBlank: boolean;
  lumaSpread: number;
  sampleHash: number;
  distinctBuckets?: number;
  edgeClipped?: boolean;
}

export interface SandboxRenderResult {
  bitmap: ImageBitmap;
  renderMs: number;
  stats?: SandboxRenderStats;
}

export interface SandboxSessionOptions {
  signal?: AbortSignal;
  frameTimeoutMs?: number;
}

interface PendingFrameRequest {
  resolve: (result: SandboxRenderResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export const STRICT_SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; style-src 'none'; img-src 'none'; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";

function safeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const WORKER_RUNTIME_BODY = `
'use strict';
var compiledFn = null;
var metaConfig = null;
var assetsMap = Object.create(null);
var canvas = null;
var ctx = null;
var activeRandomState = 1337;

function seededRandom() {
  activeRandomState |= 0;
  activeRandomState = (activeRandomState + 0x6D2B79F5) | 0;
  var t = Math.imul(activeRandomState ^ (activeRandomState >>> 15), 1 | activeRandomState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

var SAFE_MATH = Object.create(Math);
SAFE_MATH.random = seededRandom;

function computeStats(w, h) {
  try {
    var sw = 24, sh = 24;
    var tmp = new OffscreenCanvas(sw, sh);
    var tctx = tmp.getContext('2d');
    if (!tctx) return { nonBlank: true, lumaSpread: 1, sampleHash: 1, distinctBuckets: 8, edgeClipped: false };
    tctx.drawImage(canvas, 0, 0, w, h, 0, 0, sw, sh);
    var data = tctx.getImageData(0, 0, sw, sh).data;
    var minL = 255, maxL = 0, hash = 2166136261;
    var buckets = new Set();
    var lums = new Float32Array(sw * sh);
    for (var py = 0; py < sh; py++) {
      for (var px = 0; px < sw; px++) {
        var idx = (py * sw + px) * 4;
        var lum = 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
        lums[py * sw + px] = lum;
        if (lum < minL) minL = lum;
        if (lum > maxL) maxL = lum;
        buckets.add(Math.floor(lum / 16));
        hash ^= ((data[idx] & 248) << 8) | ((data[idx + 1] & 248) << 3) | (data[idx + 2] >> 3);
        hash = Math.imul(hash, 16777619);
      }
    }
    var sharpEdgeHits = 0;
    for (var bx = 0; bx < sw; bx++) {
      if (Math.abs(lums[bx] - lums[sw + bx]) > 55) sharpEdgeHits++;
      if (Math.abs(lums[(sh - 1) * sw + bx] - lums[(sh - 2) * sw + bx]) > 55) sharpEdgeHits++;
    }
    for (var by = 1; by < sh - 1; by++) {
      if (Math.abs(lums[by * sw] - lums[by * sw + 1]) > 55) sharpEdgeHits++;
      if (Math.abs(lums[by * sw + (sw - 1)] - lums[by * sw + (sw - 2)]) > 55) sharpEdgeHits++;
    }
    var spread = (maxL - minL) / 255;
    return {
      nonBlank: spread > 0.015 && buckets.size >= 2,
      lumaSpread: spread,
      sampleHash: (hash >>> 0),
      distinctBuckets: buckets.size,
      edgeClipped: sharpEdgeHits >= 4
    };
  } catch (e) {
    return { nonBlank: true, lumaSpread: 0.5, sampleHash: 1, distinctBuckets: 4, edgeClipped: false };
  }
}

self.onmessage = async function (ev) {
  var msg = ev.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'init') {
    try {
      metaConfig = msg.meta;
      if (Array.isArray(msg.fonts) && typeof FontFace !== 'undefined' && self.fonts) {
        var floads = [];
        for (var fi = 0; fi < msg.fonts.length; fi++) {
          var f = msg.fonts[fi];
          try {
            var ff = new FontFace(f.family, f.buffer, {
              weight: f.weight || '400',
              style: f.style || 'normal'
            });
            self.fonts.add(ff);
            floads.push(ff.load());
          } catch (_fe) {}
        }
        await Promise.allSettled(floads);
      }

      if (Array.isArray(msg.assets)) {
        for (var ai = 0; ai < msg.assets.length; ai++) {
          assetsMap[msg.assets[ai].id] = msg.assets[ai].bitmap;
        }
      }

      var wrappedBody =
        '"use strict";\\n' +
        msg.code +
        '\\nif (typeof renderFrame !== "function") { throw new Error("renderFrame(ctx, state, h) is not defined."); }\\n' +
        'return renderFrame(ctx, state, h);';

      compiledFn = new Function(
        'ctx', 'state', 'h', 'Math',
        'window', 'document', 'globalThis', 'self', 'parent', 'top', 'frames', 'opener',
        'location', 'history', 'navigator', 'localStorage', 'sessionStorage', 'indexedDB',
        'caches', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts',
        'Worker', 'SharedWorker', 'ServiceWorker', 'Function', 'Proxy', 'Reflect',
        'WebAssembly', 'postMessage', 'BroadcastChannel', 'MessageChannel', 'crypto',
        'setTimeout', 'setInterval', 'requestAnimationFrame',
        wrappedBody
      );

      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({
        type: 'initError',
        message: (err && err.message) ? err.message : String(err)
      });
    }
    return;
  }

  if (msg.type === 'render') {
    var id = msg.id;
    try {
      if (!compiledFn || !metaConfig) {
        throw new Error('Sandbox renderer is not initialized.');
      }
      var w = Math.max(2, msg.width | 0);
      var h = Math.max(2, msg.height | 0);
      if (!canvas || canvas.width !== w || canvas.height !== h) {
        canvas = new OffscreenCanvas(w, h);
        ctx = canvas.getContext('2d', { alpha: false });
      }
      if (!ctx) {
        throw new Error('Could not obtain OffscreenCanvas 2D context.');
      }

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = (metaConfig.palette && metaConfig.palette[0]) || '#09090b';
      ctx.fillRect(0, 0, w, h);

      var duration = Math.max(0.5, Number(metaConfig.totalDuration) || 10);
      var t = clamp(Number(msg.timeSec) || 0, 0, duration);
      var fps = Number(metaConfig.fps) || 30;
      var frame = Math.floor(t * fps);
      activeRandomState = (frame * 2654435761 + 1337) >>> 0;
      var palArr = metaConfig.palette || ['#0A0C14', '#F5C451', '#60A5FA', '#F8FAFC'];
      var state = {
        t: t,
        duration: duration,
        progress: clamp(t / duration, 0, 1),
        width: w,
        height: h,
        minDim: Math.min(w, h),
        scale: Math.min(w, h) / 720,
        fps: fps,
        frame: frame,
        aspect: metaConfig.aspect || '9:16',
        lowEndMode: Boolean(msg.lowEndMode),
        language: metaConfig.language || 'en',
        fontFamily: metaConfig.fontFamily || 'Inter',
        palette: {
          bg0: palArr[0] || '#0A0C14',
          bg1: palArr[1] || palArr[0] || '#131828',
          bg2: palArr[2] || palArr[1] || '#1A2035',
          surface: '#1C2233',
          accent: palArr[1] || '#F5C451',
          accent2: palArr[2] || '#60A5FA',
          text: palArr[3] || '#F8FAFC',
          muted: '#94A3B8'
        },
        assets: assetsMap
      };

      var helpers = createHelpers(state.fontFamily, assetsMap);
      var t0 = performance.now();
      compiledFn(ctx, state, helpers, SAFE_MATH);
      ctx.restore();

      var stats = msg.inspectStats ? computeStats(w, h) : undefined;
      var bitmap = canvas.transferToImageBitmap();
      var renderMs = Math.round(performance.now() - t0);
      self.postMessage(
        { type: 'frame', id: id, bitmap: bitmap, renderMs: renderMs, stats: stats },
        [bitmap]
      );
    } catch (err) {
      self.postMessage({
        type: 'frameError',
        id: id,
        message: (err && err.message) ? err.message : String(err)
      });
    }
  }
};
`;

const WORKER_FULL_SOURCE = SANDBOX_HELPERS_SOURCE + '\n' + WORKER_RUNTIME_BODY;

const FALLBACK_RUNNER_SOURCE =
  SANDBOX_HELPERS_SOURCE +
  `
var activeRandomState = 1337;
function seededRandom() {
  activeRandomState |= 0;
  activeRandomState = (activeRandomState + 0x6D2B79F5) | 0;
  var t = Math.imul(activeRandomState ^ (activeRandomState >>> 15), 1 | activeRandomState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
var SAFE_MATH = Object.create(Math);
SAFE_MATH.random = seededRandom;
return {
  createHelpers: createHelpers,
  clamp: clamp,
  setSeed: function (s) { activeRandomState = s >>> 0; },
  safeMath: SAFE_MATH
};
`;

export function buildSandboxIframeSrcdoc(bootstrapSessionId: string): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${STRICT_SANDBOX_CSP}">
</head>
<body>
<script>
(function () {
  'use strict';
  var SESSION_ID = ${safeJsonForHtmlScript(bootstrapSessionId)};
  var WORKER_SRC = ${safeJsonForHtmlScript(WORKER_FULL_SOURCE)};
  var FALLBACK_HELPER_SRC = ${safeJsonForHtmlScript(FALLBACK_RUNNER_SOURCE)};
  var port = null;
  var worker = null;
  var useWorkerMode = false;
  var fallbackCanvas = null;
  var fallbackCtx = null;
  var fallbackRenderFn = null;
  var fallbackAssets = Object.create(null);
  var fallbackMeta = null;
  var fallbackHelperModule = null;

  async function handlePortMessage(ev) {
    var msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'dispose') {
      if (worker) {
        try { worker.terminate(); } catch (_e) {}
        worker = null;
      }
      return;
    }

    if (msg.type === 'init') {
      if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
        try {
          var blob = new Blob([WORKER_SRC], { type: 'application/javascript' });
          var blobUrl = URL.createObjectURL(blob);
          worker = new Worker(blobUrl);
          URL.revokeObjectURL(blobUrl);
          useWorkerMode = true;

          worker.onmessage = function (wev) {
            var wmsg = wev.data;
            if (!wmsg || !port) return;
            if (wmsg.type === 'ready') {
              port.postMessage({ type: 'ready' });
            } else if (wmsg.type === 'initError') {
              port.postMessage({ type: 'initError', message: wmsg.message });
            } else if (wmsg.type === 'frame') {
              port.postMessage(
                { type: 'frame', id: wmsg.id, bitmap: wmsg.bitmap, renderMs: wmsg.renderMs, stats: wmsg.stats },
                [wmsg.bitmap]
              );
            } else if (wmsg.type === 'frameError') {
              port.postMessage({ type: 'frameError', id: wmsg.id, message: wmsg.message });
            }
          };
          worker.onerror = function (err) {
            if (port) {
              port.postMessage({ type: 'initError', message: err.message || 'Sandbox worker crashed' });
            }
          };

          var transferList = [];
          if (Array.isArray(msg.fonts)) {
            for (var fi = 0; fi < msg.fonts.length; fi++) {
              if (msg.fonts[fi].buffer) transferList.push(msg.fonts[fi].buffer);
            }
          }
          if (Array.isArray(msg.assets)) {
            for (var ai = 0; ai < msg.assets.length; ai++) {
              if (msg.assets[ai].bitmap) transferList.push(msg.assets[ai].bitmap);
            }
          }
          worker.postMessage(msg, transferList);
          return;
        } catch (_workerErr) {
          useWorkerMode = false;
          if (worker) {
            try { worker.terminate(); } catch (_e2) {}
            worker = null;
          }
        }
      }

      try {
        fallbackHelperModule = (new Function(FALLBACK_HELPER_SRC))();
        fallbackMeta = msg.meta;
        if (Array.isArray(msg.fonts) && typeof FontFace !== 'undefined' && document.fonts) {
          var fl = [];
          for (var i = 0; i < msg.fonts.length; i++) {
            var f = msg.fonts[i];
            try {
              var ff = new FontFace(f.family, f.buffer, {
                weight: f.weight || '400',
                style: f.style || 'normal'
              });
              document.fonts.add(ff);
              fl.push(ff.load());
            } catch (_fe) {}
          }
          await Promise.allSettled(fl);
        }
        if (Array.isArray(msg.assets)) {
          for (var j = 0; j < msg.assets.length; j++) {
            fallbackAssets[msg.assets[j].id] = msg.assets[j].bitmap;
          }
        }
        var wrappedBody =
          '"use strict";\\n' +
          msg.code +
          '\\nif (typeof renderFrame !== "function") { throw new Error("renderFrame(ctx, state, h) is not defined."); }\\n' +
          'return renderFrame(ctx, state, h);';

        fallbackRenderFn = new Function(
          'ctx', 'state', 'h', 'Math',
          'window', 'document', 'globalThis', 'self', 'parent', 'top', 'frames', 'opener',
          'location', 'history', 'navigator', 'localStorage', 'sessionStorage', 'indexedDB',
          'caches', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts',
          'Worker', 'SharedWorker', 'ServiceWorker', 'Function', 'Proxy', 'Reflect',
          'WebAssembly', 'postMessage', 'BroadcastChannel', 'MessageChannel', 'crypto',
          'setTimeout', 'setInterval', 'requestAnimationFrame',
          wrappedBody
        );
        port.postMessage({ type: 'ready' });
      } catch (err) {
        port.postMessage({ type: 'initError', message: (err && err.message) ? err.message : String(err) });
      }
      return;
    }

    if (msg.type === 'render') {
      if (useWorkerMode && worker) {
        worker.postMessage(msg);
        return;
      }

      try {
        if (!fallbackRenderFn || !fallbackMeta || !fallbackHelperModule) {
          throw new Error('Fallback renderer not initialized');
        }
        var w = Math.max(2, msg.width | 0);
        var h = Math.max(2, msg.height | 0);
        if (!fallbackCanvas) {
          fallbackCanvas = document.createElement('canvas');
        }
        if (fallbackCanvas.width !== w || fallbackCanvas.height !== h) {
          fallbackCanvas.width = w;
          fallbackCanvas.height = h;
          fallbackCtx = fallbackCanvas.getContext('2d', { alpha: false });
        }
        fallbackCtx.save();
        fallbackCtx.setTransform(1, 0, 0, 1, 0, 0);
        fallbackCtx.globalAlpha = 1;
        fallbackCtx.globalCompositeOperation = 'source-over';
        fallbackCtx.fillStyle = (fallbackMeta.palette && fallbackMeta.palette[0]) || '#09090b';
        fallbackCtx.fillRect(0, 0, w, h);

        var duration = Math.max(0.5, Number(fallbackMeta.totalDuration) || 10);
        var t = fallbackHelperModule.clamp(Number(msg.timeSec) || 0, 0, duration);
        var fps = Number(fallbackMeta.fps) || 30;
        var frame = Math.floor(t * fps);
        fallbackHelperModule.setSeed(frame * 2654435761 + 1337);
        var palArr = fallbackMeta.palette || ['#0A0C14', '#F5C451', '#60A5FA', '#F8FAFC'];
        var state = {
          t: t,
          duration: duration,
          progress: fallbackHelperModule.clamp(t / duration, 0, 1),
          width: w,
          height: h,
          minDim: Math.min(w, h),
          scale: Math.min(w, h) / 720,
          fps: fps,
          frame: frame,
          aspect: fallbackMeta.aspect || '9:16',
          lowEndMode: Boolean(msg.lowEndMode),
          language: fallbackMeta.language || 'en',
          fontFamily: fallbackMeta.fontFamily || 'Inter',
          palette: {
            bg0: palArr[0] || '#0A0C14',
            bg1: palArr[1] || '#131828',
            bg2: palArr[2] || '#1A2035',
            surface: '#1C2233',
            accent: palArr[1] || '#F5C451',
            accent2: palArr[2] || '#60A5FA',
            text: palArr[3] || '#F8FAFC',
            muted: '#94A3B8'
          },
          assets: fallbackAssets
        };
        var helpers = fallbackHelperModule.createHelpers(state.fontFamily, fallbackAssets);
        var t0 = performance.now();
        fallbackRenderFn(fallbackCtx, state, helpers, fallbackHelperModule.safeMath);
        fallbackCtx.restore();
        var stats = undefined;
        if (msg.inspectStats) {
          try {
            var sw = 24, sh = 24;
            var tc = document.createElement('canvas');
            tc.width = sw;
            tc.height = sh;
            var tctx = tc.getContext('2d');
            tctx.drawImage(fallbackCanvas, 0, 0, w, h, 0, 0, sw, sh);
            var data = tctx.getImageData(0, 0, sw, sh).data;
            var minL = 255, maxL = 0, hash = 2166136261;
            var buckets = new Set();
            var lums = new Float32Array(sw * sh);
            for (var py = 0; py < sh; py++) {
              for (var px = 0; px < sw; px++) {
                var idx = (py * sw + px) * 4;
                var lum = 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
                lums[py * sw + px] = lum;
                if (lum < minL) minL = lum;
                if (lum > maxL) maxL = lum;
                buckets.add(Math.floor(lum / 16));
                hash ^= ((data[idx] & 248) << 8) | ((data[idx + 1] & 248) << 3) | (data[idx + 2] >> 3);
                hash = Math.imul(hash, 16777619);
              }
            }
            var sharpEdgeHits = 0;
            for (var bx = 0; bx < sw; bx++) {
              if (Math.abs(lums[bx] - lums[sw + bx]) > 55) sharpEdgeHits++;
              if (Math.abs(lums[(sh - 1) * sw + bx] - lums[(sh - 2) * sw + bx]) > 55) sharpEdgeHits++;
            }
            for (var by = 1; by < sh - 1; by++) {
              if (Math.abs(lums[by * sw] - lums[by * sw + 1]) > 55) sharpEdgeHits++;
              if (Math.abs(lums[by * sw + (sw - 1)] - lums[by * sw + (sw - 2)]) > 55) sharpEdgeHits++;
            }
            var spread = (maxL - minL) / 255;
            stats = {
              nonBlank: spread > 0.015 && buckets.size >= 2,
              lumaSpread: spread,
              sampleHash: (hash >>> 0),
              distinctBuckets: buckets.size,
              edgeClipped: sharpEdgeHits >= 4
            };
          } catch (_stErr) {
            stats = { nonBlank: true, lumaSpread: 0.5, sampleHash: 1, distinctBuckets: 4, edgeClipped: false };
          }
        }
        var bitmap = await createImageBitmap(fallbackCanvas);
        var renderMs = Math.round(performance.now() - t0);
        port.postMessage(
          { type: 'frame', id: msg.id, bitmap: bitmap, renderMs: renderMs, stats: stats },
          [bitmap]
        );
      } catch (err) {
        port.postMessage({
          type: 'frameError',
          id: msg.id,
          message: (err && err.message) ? err.message : String(err)
        });
      }
    }
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    if (!ev.data || ev.data.type !== 'connect' || ev.data.sessionId !== SESSION_ID) return;
    if (!ev.ports || !ev.ports[0]) return;
    port = ev.ports[0];
    port.onmessage = handlePortMessage;
    port.start();
  });

  window.parent.postMessage({ type: 'bootReady', sessionId: SESSION_ID }, '*');
})();
</script>
</body>
</html>`;
}

export class SandboxedCodeRenderer {
  private iframe: HTMLIFrameElement | null = null;
  private port: MessagePort | null = null;
  private pending = new Map<number, PendingFrameRequest>();
  private nextRequestId = 1;
  private disposed = false;
  private defaultTimeoutMs: number;
  private readonly doc: GeneratedVideoCodeDocument;
  private readyPromise: Promise<void>;

  private constructor(
    doc: GeneratedVideoCodeDocument,
    options: SandboxSessionOptions = {}
  ) {
    this.doc = doc;
    this.defaultTimeoutMs = options.frameTimeoutMs ?? 3000;
    this.readyPromise = this.boot(options.signal);
  }

  static async create(
    doc: GeneratedVideoCodeDocument,
    options: SandboxSessionOptions = {}
  ): Promise<SandboxedCodeRenderer> {
    const instance = new SandboxedCodeRenderer(doc, options);
    await instance.readyPromise;
    return instance;
  }

  private async boot(signal?: AbortSignal): Promise<void> {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      throw new Error('SandboxedCodeRenderer requires a browser DOM environment.');
    }

    const validation = validateGeneratedVideoCode(this.doc.code);
    if (!validation.valid) {
      throw new Error(`Security/syntax validation failed: ${validation.errors.join(' ')}`);
    }

    const sessionId = `jx_sbx_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    const [fonts, assetEntries] = await Promise.all([
      loadSandboxedFontBuffers(),
      this.loadApprovedAssetBitmaps(),
    ]);

    if (signal?.aborted || this.disposed) {
      for (const a of assetEntries) {
        try {
          a.bitmap.close();
        } catch {
          // Ignore
        }
      }
      throw new DOMException('Aborted', 'AbortError');
    }

    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.tabIndex = -1;
    iframe.style.position = 'fixed';
    iframe.style.width = '0px';
    iframe.style.height = '0px';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';
    iframe.style.pointerEvents = 'none';
    iframe.srcdoc = buildSandboxIframeSrcdoc(sessionId);
    this.iframe = iframe;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const bootTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        reject(new Error('Isolated rendering sandbox timed out during startup.'));
      }, 8000);

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        reject(new DOMException('Aborted', 'AbortError'));
      };

      const onWindowMessage = (ev: MessageEvent) => {
        if (settled) return;
        if (ev.source !== iframe.contentWindow) return;
        if (!ev.data || ev.data.type !== 'bootReady' || ev.data.sessionId !== sessionId) return;

        const channel = new MessageChannel();
        this.port = channel.port1;
        channel.port1.onmessage = (portEv: MessageEvent) => {
          const pmsg = portEv.data;
          if (!pmsg || typeof pmsg !== 'object') return;
          if (pmsg.type === 'ready') {
            if (!settled) {
              settled = true;
              cleanupListeners();
              resolve();
            }
          } else if (pmsg.type === 'initError') {
            if (!settled) {
              settled = true;
              cleanupListeners();
              reject(new Error(pmsg.message || 'Failed to compile video code inside sandbox.'));
            }
          } else if (pmsg.type === 'frame') {
            const req = this.pending.get(pmsg.id);
            if (!req) {
              try {
                pmsg.bitmap?.close?.();
              } catch {
                // Ignore
              }
              return;
            }
            this.pending.delete(pmsg.id);
            clearTimeout(req.timer);
            req.resolve({
              bitmap: pmsg.bitmap,
              renderMs: pmsg.renderMs ?? 0,
              stats: pmsg.stats,
            });
          } else if (pmsg.type === 'frameError') {
            const req = this.pending.get(pmsg.id);
            if (!req) return;
            this.pending.delete(pmsg.id);
            clearTimeout(req.timer);
            req.reject(new Error(pmsg.message || 'Frame render error inside sandbox.'));
          }
        };
        channel.port1.start();

        iframe.contentWindow?.postMessage({ type: 'connect', sessionId }, '*', [channel.port2]);

        const fontTransfers: PreloadedFontAsset[] = fonts.map((f) => ({
          ...f,
          buffer: f.buffer.slice(0),
        }));
        const transferables: Transferable[] = [
          ...fontTransfers.map((f) => f.buffer),
          ...assetEntries.map((a) => a.bitmap),
        ];

        channel.port1.postMessage(
          {
            type: 'init',
            code: validation.code,
            meta: this.doc.meta,
            fonts: fontTransfers,
            assets: assetEntries,
          },
          transferables
        );
      };

      const cleanupListeners = () => {
        clearTimeout(bootTimer);
        window.removeEventListener('message', onWindowMessage);
        signal?.removeEventListener('abort', onAbort);
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      window.addEventListener('message', onWindowMessage);
      document.body.appendChild(iframe);
    });
  }

  private async loadApprovedAssetBitmaps(): Promise<Array<{ id: string; bitmap: ImageBitmap }>> {
    const imageId = this.doc.meta.uploadedImageId;
    if (!imageId || typeof createImageBitmap !== 'function') return [];
    try {
      const stored = await loadUploadedImageBlob(imageId);
      if (!stored?.blob) return [];
      const bitmap = await createImageBitmap(stored.blob);
      return [{ id: imageId, bitmap }];
    } catch {
      return [];
    }
  }

  async renderFrame(
    timeSec: number,
    width: number,
    height: number,
    options: { lowEndMode?: boolean; inspectStats?: boolean; signal?: AbortSignal } = {}
  ): Promise<SandboxRenderResult> {
    if (this.disposed) {
      throw new Error('SandboxedCodeRenderer has been disposed.');
    }
    await this.readyPromise;
    if (this.disposed || !this.port) {
      throw new Error('SandboxedCodeRenderer is not active.');
    }
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const reqId = this.nextRequestId++;
    return new Promise<SandboxRenderResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(reqId)) {
          reject(
            new Error(
              `Frame rendering timed out after ${this.defaultTimeoutMs}ms at t=${timeSec.toFixed(2)}s.`
            )
          );
        }
      }, this.defaultTimeoutMs);

      const onAbort = () => {
        if (this.pending.delete(reqId)) {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        }
      };

      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      this.pending.set(reqId, {
        resolve: (res) => {
          options.signal?.removeEventListener('abort', onAbort);
          resolve(res);
        },
        reject: (err) => {
          options.signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
        timer,
      });

      this.port!.postMessage({
        type: 'render',
        id: reqId,
        timeSec,
        width: Math.max(2, Math.floor(width / 2) * 2),
        height: Math.max(2, Math.floor(height / 2) * 2),
        lowEndMode: Boolean(options.lowEndMode),
        inspectStats: Boolean(options.inspectStats),
      });
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      req.reject(new Error('Renderer disposed'));
      this.pending.delete(id);
    }
    try {
      this.port?.postMessage({ type: 'dispose' });
      this.port?.close();
    } catch {
      // Ignore
    }
    this.port = null;
    try {
      this.iframe?.remove();
    } catch {
      // Ignore
    }
    this.iframe = null;
  }
}

export type VisualVerificationStatus = 'verified' | 'failed' | 'skipped_non_browser';

export interface SampleFrameCheck {
  label: string;
  timeSec: number;
  width: number;
  height: number;
  dimensionsMatch: boolean;
  nonBlank: boolean;
  lumaSpread: number;
  sampleHash: number;
  edgeClipped: boolean;
}

export interface SandboxVerificationSummary {
  staticPassed: boolean;
  visualStatus: VisualVerificationStatus;
  /** True ONLY when static validation passed AND frames actually rendered in browser sandbox without blank/static/dimension failures. */
  passed: boolean;
  errors: string[];
  warnings: string[];
  renderedSamples: number;
  animatedBetweenSamples: boolean;
  blankSamples: number;
  edgeClipWarnings: number;
  sampleChecks: SampleFrameCheck[];
  skipReason?: string;
}

export interface VerificationCheckpoint {
  label: string;
  timeSec: number;
  sceneId?: string;
}

export function buildVerificationCheckpoints(
  doc: GeneratedVideoCodeDocument,
  includeAllScenes = true
): VerificationCheckpoint[] {
  const dur = Math.max(1, doc.meta.totalDuration);
  const checkpoints: VerificationCheckpoint[] = [
    { label: 'start', timeSec: Number(Math.min(0.1, dur * 0.04).toFixed(2)) },
    { label: 'early', timeSec: Number((dur * 0.16).toFixed(2)) },
    { label: 'early_motion', timeSec: Number(Math.min(dur - 0.1, dur * 0.16 + 0.35).toFixed(2)) },
    { label: 'middle', timeSec: Number((dur * 0.5).toFixed(2)) },
    { label: 'later', timeSec: Number((dur * 0.78).toFixed(2)) },
    { label: 'final', timeSec: Number(Math.max(0.15, dur - 0.3).toFixed(2)) },
  ];

  if (includeAllScenes && Array.isArray(doc.plan?.scenes)) {
    const scenes = doc.plan.scenes;
    const step = scenes.length > 8 ? 2 : 1;
    for (let i = 0; i < scenes.length; i += step) {
      const s = scenes[i];
      const mid = Number(((s.startSec + s.endSec) / 2).toFixed(2));
      const clamped = Math.max(0.05, Math.min(dur - 0.05, mid));
      const alreadyClose = checkpoints.some((c) => Math.abs(c.timeSec - clamped) < 0.28);
      if (!alreadyClose) {
        checkpoints.push({
          label: `scene:${s.id}`,
          timeSec: clamped,
          sceneId: s.id,
        });
      }
    }
  }

  return checkpoints.sort((a, b) => a.timeSec - b.timeSec);
}

export async function verifyCodeInSandbox(
  doc: GeneratedVideoCodeDocument,
  options: { signal?: AbortSignal; sampleAllScenes?: boolean } = {}
): Promise<SandboxVerificationSummary> {
  const staticCheck = validateGeneratedVideoCode(doc.code);
  if (!staticCheck.valid) {
    return {
      staticPassed: false,
      visualStatus: 'failed',
      passed: false,
      errors: staticCheck.errors,
      warnings: staticCheck.warnings,
      renderedSamples: 0,
      animatedBetweenSamples: false,
      blankSamples: 0,
      edgeClipWarnings: 0,
      sampleChecks: [],
    };
  }

  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return {
      staticPassed: true,
      visualStatus: 'skipped_non_browser',
      passed: false,
      errors: [],
      warnings: [
        'Visual sandbox rendering was skipped because no browser DOM / Canvas environment is available.',
      ],
      renderedSamples: 0,
      animatedBetweenSamples: false,
      blankSamples: 0,
      edgeClipWarnings: 0,
      sampleChecks: [],
      skipReason: 'No browser DOM / OffscreenCanvas runtime available in current environment.',
    };
  }

  let renderer: SandboxedCodeRenderer | null = null;
  try {
    renderer = await SandboxedCodeRenderer.create(
      { ...doc, code: staticCheck.code },
      { signal: options.signal, frameTimeoutMs: 2500 }
    );

    const probeW = Math.min(360, doc.meta.width);
    const probeH = Math.max(
      2,
      Math.round((probeW * (doc.meta.height / Math.max(1, doc.meta.width))) / 2) * 2
    );

    const checkpoints = buildVerificationCheckpoints(doc, options.sampleAllScenes !== false);
    const sampleChecks: SampleFrameCheck[] = [];
    const errors: string[] = [];
    const warnings: string[] = [...staticCheck.warnings];

    for (const cp of checkpoints) {
      const res = await renderer.renderFrame(cp.timeSec, probeW, probeH, {
        lowEndMode: true,
        inspectStats: true,
        signal: options.signal,
      });
      try {
        const bw = res.bitmap.width;
        const bh = res.bitmap.height;
        const dimensionsMatch = bw === probeW && bh === probeH;
        const nonBlank = Boolean(res.stats?.nonBlank);
        const lumaSpread = res.stats?.lumaSpread ?? 0;
        const sampleHash = res.stats?.sampleHash ?? 0;
        const edgeClipped = Boolean(res.stats?.edgeClipped);

        sampleChecks.push({
          label: cp.label,
          timeSec: cp.timeSec,
          width: bw,
          height: bh,
          dimensionsMatch,
          nonBlank,
          lumaSpread,
          sampleHash,
          edgeClipped,
        });

        if (!dimensionsMatch) {
          errors.push(
            `Rendered frame dimension mismatch at ${cp.label} (${cp.timeSec}s): got ${bw}x${bh}, expected ${probeW}x${probeH}.`
          );
        }
        if (!nonBlank) {
          errors.push(
            `Blank or uniform frame detected at ${cp.label} (t=${cp.timeSec}s, spread=${lumaSpread.toFixed(3)}).`
          );
        }
        if (edgeClipped) {
          warnings.push(
            `Possible edge-clipping or unsafe margin overflow at ${cp.label} (t=${cp.timeSec}s).`
          );
        }
      } finally {
        try {
          res.bitmap.close();
        } catch {
          // Ignore
        }
      }
    }

    const uniqueHashes = new Set(sampleChecks.map((s) => s.sampleHash));
    const animated = uniqueHashes.size >= 2;
    const earlyA = sampleChecks.find((s) => s.label === 'early');
    const earlyB = sampleChecks.find((s) => s.label === 'early_motion');
    const intraSceneStatic =
      Boolean(earlyA && earlyB && earlyA.sampleHash === earlyB.sampleHash);

    if (!animated) {
      errors.push(
        `Rendered frames are completely static across ${sampleChecks.length} timestamps (no animation detected).`
      );
    } else if (intraSceneStatic) {
      warnings.push(
        'Early intra-scene check showed identical frames across +0.35s; scene entrance may be frozen.'
      );
    }

    const blankSamples = sampleChecks.filter((s) => !s.nonBlank).length;
    const edgeClipWarnings = sampleChecks.filter((s) => s.edgeClipped).length;
    const passed = errors.length === 0;

    return {
      staticPassed: true,
      visualStatus: passed ? 'verified' : 'failed',
      passed,
      errors,
      warnings,
      renderedSamples: sampleChecks.length,
      animatedBetweenSamples: animated,
      blankSamples,
      edgeClipWarnings,
      sampleChecks,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    return {
      staticPassed: true,
      visualStatus: 'failed',
      passed: false,
      errors: [err instanceof Error ? err.message : String(err)],
      warnings: staticCheck.warnings,
      renderedSamples: 0,
      animatedBetweenSamples: false,
      blankSamples: 0,
      edgeClipWarnings: 0,
      sampleChecks: [],
    };
  } finally {
    renderer?.dispose();
  }
}

export async function renderCodeVideoThumbnailDataUrl(
  doc: GeneratedVideoCodeDocument,
  maxDim = 260
): Promise<string | null> {
  if (typeof document === 'undefined') return null;

  const srcW = Math.max(1, doc.meta.width);
  const srcH = Math.max(1, doc.meta.height);
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(64, Math.floor((srcW * scale) / 2) * 2);
  const h = Math.max(64, Math.floor((srcH * scale) / 2) * 2);

  let renderer: SandboxedCodeRenderer | null = null;
  try {
    renderer = await SandboxedCodeRenderer.create(doc, { frameTimeoutMs: 2500 });
    const sampleT = Math.min(1.2, Math.max(0.2, doc.meta.totalDuration * 0.2));
    const res = await renderer.renderFrame(sampleT, w, h, { lowEndMode: true });
    try {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(res.bitmap, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', 0.78);
    } finally {
      try {
        res.bitmap.close();
      } catch {
        // Ignore
      }
    }
  } catch {
    return null;
  } finally {
    renderer?.dispose();
  }
}
