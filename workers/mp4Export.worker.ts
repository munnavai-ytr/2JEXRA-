/// <reference lib="webworker" />

import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { SceneDocument } from '@/lib/sceneSchema';
import type { ExportPhase } from '@/lib/types';
import {
  AnyImageSource,
  createRendererCache,
  renderFrame,
} from '@/src/lib/renderer';

export interface WorkerStartMessage {
  type: 'start';
  sceneDoc: SceneDocument;
  width: number;
  height: number;
  fps: number;
  lowEndMode: boolean;
  codecConfig: VideoEncoderConfig;
  imageEntries: { id: string; bitmap: ImageBitmap }[];
}

export interface WorkerStartBitmapStreamMessage {
  type: 'startBitmapStream';
  totalDuration: number;
  width: number;
  height: number;
  fps: number;
  lowEndMode: boolean;
  codecConfig: VideoEncoderConfig;
}

export interface WorkerFrameBitmapMessage {
  type: 'frameBitmap';
  frameIndex: number;
  bitmap: ImageBitmap;
}

export interface WorkerFrameBitmapErrorMessage {
  type: 'frameBitmapError';
  frameIndex: number;
  message: string;
}

export interface WorkerCancelMessage {
  type: 'cancel';
}

export type WorkerInboundMessage =
  | WorkerStartMessage
  | WorkerStartBitmapStreamMessage
  | WorkerFrameBitmapMessage
  | WorkerFrameBitmapErrorMessage
  | WorkerCancelMessage;

export type WorkerOutboundMessage =
  | {
      type: 'requestFrame';
      frameIndex: number;
      timeSec: number;
    }
  | {
      type: 'progress';
      currentFrame: number;
      totalFrames: number;
      etaSec: number;
    }
  | {
      type: 'done';
      buffer: ArrayBuffer;
    }
  | {
      type: 'cancelled';
    }
  | {
      type: 'error';
      phase: ExportPhase;
      frameIndex: number;
      errorName: string;
      message: string;
    };

class WorkerPhaseError extends Error {
  phase: ExportPhase;
  frameIndex: number;
  errorName: string;

  constructor(phase: ExportPhase, frameIndex: number, errorName: string, message: string) {
    super(message);
    this.name = errorName;
    this.phase = phase;
    this.frameIndex = frameIndex;
    this.errorName = errorName;
  }
}

function toWorkerPhaseError(
  phase: ExportPhase,
  frameIndex: number,
  err: unknown
): WorkerPhaseError {
  if (err instanceof WorkerPhaseError) return err;
  if (err instanceof Error) {
    return new WorkerPhaseError(phase, frameIndex, err.name || 'Error', err.message || String(err));
  }
  return new WorkerPhaseError(phase, frameIndex, 'Error', String(err || 'Unknown worker error'));
}

let cancelled = false;
let activeReject: ((err: Error) => void) | null = null;
let pendingFrameResolver: {
  frameIndex: number;
  resolve: (bitmap: ImageBitmap) => void;
  reject: (err: Error) => void;
} | null = null;

async function tryLoadWorkerFonts(): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  const fontSet = (self as unknown as { fonts?: FontFaceSet }).fonts;
  if (!fontSet || typeof FontFace === 'undefined') return;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const cssUrl =
      'https://fonts.googleapis.com/css2?family=Atma:wght@400;500;600;700&family=Hind+Siliguri:wght@600;700&family=Inter:wght@400;600;700;800&family=Noto+Naskh+Arabic:wght@400;600;700&family=Noto+Sans+Bengali:wght@400;600;700;800&family=Noto+Sans+Devanagari:wght@400;600;700&display=swap';
    const res = await fetch(cssUrl, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return;
    const css = await res.text();

    const blocks = css.matchAll(/@font-face\s*\{([^}]+)\}/g);
    const loads: Promise<FontFace>[] = [];
    for (const match of blocks) {
      const body = match[1];
      const familyMatch = body.match(/font-family:\s*['"]?([^;'"]+)['"]?/i);
      const weightMatch = body.match(/font-weight:\s*(\d+)/i);
      const styleMatch = body.match(/font-style:\s*([a-z]+)/i);
      const rangeMatch = body.match(/unicode-range:\s*([^;]+)/i);
      const urlMatch = body.match(/url\((https:\/\/[^)]+\.woff2)\)/i);
      if (familyMatch && urlMatch) {
        const ff = new FontFace(familyMatch[1].trim(), `url(${urlMatch[1]})`, {
          weight: weightMatch ? weightMatch[1] : '400',
          style: styleMatch ? styleMatch[1] : 'normal',
          ...(rangeMatch ? { unicodeRange: rangeMatch[1].trim() } : {}),
        });
        fontSet.add(ff);
        loads.push(ff.load());
      }
      if (loads.length >= 96) break;
    }
    await Promise.allSettled(loads);
    if ('ready' in fontSet) {
      await fontSet.ready.catch(() => undefined);
    }
  } catch {
    // Fallback cleanly to built-in system fonts when offline
  }
}

function waitInterruptible(ms: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (activeReject === onInterrupt) activeReject = null;
      resolve();
    }, ms);
    const onInterrupt = (err: Error) => {
      clearTimeout(timer);
      if (activeReject === onInterrupt) activeReject = null;
      reject(err);
    };
    activeReject = onInterrupt;
  });
}

function requestSandboxFrameFromHost(frameIndex: number, timeSec: number): Promise<ImageBitmap> {
  return new Promise<ImageBitmap>((resolve, reject) => {
    const prevCancelReject = activeReject;
    const onInterrupt = (err: Error) => {
      pendingFrameResolver = null;
      activeReject = prevCancelReject;
      reject(err);
    };
    activeReject = onInterrupt;
    pendingFrameResolver = {
      frameIndex,
      resolve: (bitmap) => {
        activeReject = null;
        pendingFrameResolver = null;
        resolve(bitmap);
      },
      reject: (err) => {
        activeReject = null;
        pendingFrameResolver = null;
        reject(err);
      },
    };
    self.postMessage({
      type: 'requestFrame',
      frameIndex,
      timeSec,
    } satisfies WorkerOutboundMessage);
  });
}

async function runExportLoop(params: {
  mode: 'sceneDoc' | 'bitmapStream';
  width: number;
  height: number;
  fps: number;
  lowEndMode: boolean;
  codecConfig: VideoEncoderConfig;
  totalDuration: number;
  sceneDoc?: SceneDocument;
  imageEntries?: { id: string; bitmap: ImageBitmap }[];
}) {
  const { mode, width, height, fps, lowEndMode, codecConfig, totalDuration, sceneDoc } = params;
  const imageEntries = params.imageEntries ?? [];
  const imageMap = new Map<string, AnyImageSource>();
  for (const entry of imageEntries) {
    imageMap.set(entry.id, entry.bitmap);
  }

  let encoder: VideoEncoder | null = null;
  let currentPhase: ExportPhase = 'configure';
  let currentFrameIndex = -1;
  let encoderError: Error | null = null;

  try {
    currentPhase = 'configure';
    if (mode === 'sceneDoc') {
      await tryLoadWorkerFonts();
    }

    if (cancelled) {
      self.postMessage({ type: 'cancelled' } satisfies WorkerOutboundMessage);
      return;
    }

    if (typeof VideoEncoder === 'undefined') {
      throw new WorkerPhaseError(
        'configure',
        -1,
        'UnsupportedError',
        'VideoEncoder is not available in this browser worker.'
      );
    }

    let canvas: OffscreenCanvas | null = null;
    let ctx: OffscreenCanvasRenderingContext2D | null = null;

    if (mode === 'sceneDoc') {
      if (typeof OffscreenCanvas === 'undefined') {
        throw new WorkerPhaseError(
          'configure',
          -1,
          'UnsupportedError',
          'OffscreenCanvas is not supported in this browser worker.'
        );
      }
      canvas = new OffscreenCanvas(width, height);
      ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new WorkerPhaseError(
          'configure',
          -1,
          'CanvasError',
          'Could not acquire 2D context on OffscreenCanvas.'
        );
      }
    }

    const totalFrames = Math.max(1, Math.ceil(totalDuration * fps));
    const frameDurationUs = Math.max(1, Math.round(1_000_000 / fps));
    const keyframeInterval = Math.max(1, Math.round(fps * 2));
    const maxQueueSize = lowEndMode ? 2 : 4;

    const muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: {
        codec: 'avc',
        width,
        height,
        frameRate: fps,
      },
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset',
    });

    const failFromCallback = (err: unknown) => {
      const wrapped = toWorkerPhaseError(currentPhase, currentFrameIndex, err);
      if (!encoderError) {
        encoderError = wrapped;
      }
      activeReject?.(wrapped);
      activeReject = null;
    };

    encoder = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          muxer.addVideoChunk(chunk, meta);
        } catch (err) {
          failFromCallback(err);
        }
      },
      error: (err) => {
        failFromCallback(err);
      },
    });

    try {
      encoder.configure(codecConfig);
    } catch (err) {
      throw toWorkerPhaseError('configure', -1, err);
    }

    if (encoderError) {
      throw encoderError;
    }

    currentPhase = 'encode';
    const cache = createRendererCache();
    const startMs = performance.now();
    let lastProgressReportMs = 0;

    for (let i = 0; i < totalFrames; i++) {
      currentFrameIndex = i;

      if (cancelled) {
        self.postMessage({ type: 'cancelled' } satisfies WorkerOutboundMessage);
        return;
      }
      if (encoderError) throw encoderError;

      while (encoder.encodeQueueSize >= maxQueueSize) {
        if (cancelled) {
          self.postMessage({ type: 'cancelled' } satisfies WorkerOutboundMessage);
          return;
        }
        if (encoderError) throw encoderError;
        await waitInterruptible(4);
      }

      if (cancelled) {
        self.postMessage({ type: 'cancelled' } satisfies WorkerOutboundMessage);
        return;
      }
      if (encoderError) throw encoderError;

      const timeSec = i / fps;
      const timestampUs = Math.trunc((i * 1_000_000) / fps);
      const isKeyFrame = i % keyframeInterval === 0;
      let frame: VideoFrame;

      if (mode === 'bitmapStream') {
        const bitmap = await requestSandboxFrameFromHost(i, timeSec);
        try {
          frame = new VideoFrame(bitmap, {
            timestamp: timestampUs,
            duration: frameDurationUs,
          });
        } finally {
          try {
            bitmap.close();
          } catch {
            // Ignore bitmap close error
          }
        }
      } else {
        renderFrame(ctx!, sceneDoc!, timeSec, width, height, {
          images: imageMap,
          cache,
          lowEndMode,
        });
        frame = new VideoFrame(canvas!, {
          timestamp: timestampUs,
          duration: frameDurationUs,
        });
      }

      try {
        encoder.encode(frame, { keyFrame: isKeyFrame });
      } finally {
        try {
          frame.close();
        } catch {
          // Ignore frame close errors
        }
      }

      if (encoderError) throw encoderError;

      const now = performance.now();
      if (now - lastProgressReportMs >= 60 || i === totalFrames - 1) {
        lastProgressReportMs = now;
        const elapsedSec = (now - startMs) / 1000;
        const framesDone = i + 1;
        const rate = framesDone / Math.max(0.05, elapsedSec);
        const remainingFrames = totalFrames - framesDone;
        const etaSec = remainingFrames > 0 ? Math.max(0, remainingFrames / rate) : 0;

        self.postMessage({
          type: 'progress',
          currentFrame: framesDone,
          totalFrames,
          etaSec,
        } satisfies WorkerOutboundMessage);
      }
    }

    currentPhase = 'flush';
    currentFrameIndex = totalFrames - 1;

    if (cancelled) {
      self.postMessage({ type: 'cancelled' } satisfies WorkerOutboundMessage);
      return;
    }
    if (encoderError) throw encoderError;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const flushTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (activeReject === onInterrupt) activeReject = null;
        reject(
          new WorkerPhaseError(
            'flush',
            currentFrameIndex,
            'TimeoutError',
            'VideoEncoder.flush() timed out after 30 seconds.'
          )
        );
      }, 30_000);

      const onInterrupt = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(flushTimer);
        if (activeReject === onInterrupt) activeReject = null;
        reject(err);
      };
      activeReject = onInterrupt;

      encoder!
        .flush()
        .then(() => {
          if (settled) return;
          settled = true;
          clearTimeout(flushTimer);
          if (activeReject === onInterrupt) activeReject = null;
          resolve();
        })
        .catch((err) => {
          if (settled) return;
          settled = true;
          clearTimeout(flushTimer);
          if (activeReject === onInterrupt) activeReject = null;
          reject(toWorkerPhaseError('flush', currentFrameIndex, err));
        });
    });

    if (cancelled) {
      self.postMessage({ type: 'cancelled' } satisfies WorkerOutboundMessage);
      return;
    }
    if (encoderError) throw encoderError;

    try {
      encoder.close();
    } catch {
      // Ignore close error after flush
    }
    encoder = null;

    let buffer: ArrayBuffer;
    try {
      currentPhase = 'finalize';
      muxer.finalize();
      buffer = muxer.target.buffer;
    } catch (err) {
      throw toWorkerPhaseError('finalize', currentFrameIndex, err);
    }

    try {
      currentPhase = 'transfer';
      self.postMessage(
        { type: 'done', buffer } satisfies WorkerOutboundMessage,
        [buffer]
      );
    } catch (err) {
      throw toWorkerPhaseError('transfer', currentFrameIndex, err);
    }
  } catch (err) {
    if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) {
      self.postMessage({ type: 'cancelled' } satisfies WorkerOutboundMessage);
      return;
    }

    const wrapped = toWorkerPhaseError(currentPhase, currentFrameIndex, err);
    self.postMessage({
      type: 'error',
      phase: wrapped.phase,
      frameIndex: wrapped.frameIndex,
      errorName: wrapped.errorName,
      message: wrapped.message,
    } satisfies WorkerOutboundMessage);
  } finally {
    activeReject = null;
    pendingFrameResolver = null;
    if (encoder) {
      try {
        encoder.close();
      } catch {
        // Ignore cleanup error
      }
      encoder = null;
    }
    for (const entry of imageEntries) {
      try {
        entry.bitmap.close();
      } catch {
        // Ignore bitmap cleanup error
      }
    }
  }
}

self.onmessage = async (event: MessageEvent<WorkerInboundMessage>) => {
  const msg = event.data;

  if (msg.type === 'cancel') {
    cancelled = true;
    if (pendingFrameResolver) {
      pendingFrameResolver.reject(new DOMException('Export cancelled', 'AbortError'));
      pendingFrameResolver = null;
    }
    activeReject?.(new DOMException('Export cancelled', 'AbortError'));
    activeReject = null;
    return;
  }

  if (msg.type === 'frameBitmap') {
    if (pendingFrameResolver && pendingFrameResolver.frameIndex === msg.frameIndex) {
      pendingFrameResolver.resolve(msg.bitmap);
    } else {
      try {
        msg.bitmap.close();
      } catch {
        // Ignore stale bitmap
      }
    }
    return;
  }

  if (msg.type === 'frameBitmapError') {
    if (pendingFrameResolver && pendingFrameResolver.frameIndex === msg.frameIndex) {
      pendingFrameResolver.reject(
        new WorkerPhaseError('encode', msg.frameIndex, 'SandboxRenderError', msg.message)
      );
    }
    return;
  }

  if (msg.type === 'start') {
    cancelled = false;
    activeReject = null;
    pendingFrameResolver = null;
    const totalDuration = Math.max(
      0.5,
      msg.sceneDoc.scenes.reduce((acc, s) => acc + s.duration, 0)
    );
    await runExportLoop({
      mode: 'sceneDoc',
      width: msg.width,
      height: msg.height,
      fps: msg.fps,
      lowEndMode: msg.lowEndMode,
      codecConfig: msg.codecConfig,
      totalDuration,
      sceneDoc: msg.sceneDoc,
      imageEntries: msg.imageEntries,
    });
    return;
  }

  if (msg.type === 'startBitmapStream') {
    cancelled = false;
    activeReject = null;
    pendingFrameResolver = null;
    await runExportLoop({
      mode: 'bitmapStream',
      width: msg.width,
      height: msg.height,
      fps: msg.fps,
      lowEndMode: msg.lowEndMode,
      codecConfig: msg.codecConfig,
      totalDuration: Math.max(0.5, msg.totalDuration),
    });
  }
};
