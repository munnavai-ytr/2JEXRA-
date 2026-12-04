'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Download,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
} from 'lucide-react';
import type { GeneratedVideoCodeDocument } from '@/lib/codeVideoSchema';
import { SandboxedCodeRenderer } from '@/lib/codeVideo/sandboxRuntime';
import type { SceneDocument } from '@/lib/sceneSchema';
import {
  AnyImageSource,
  createRendererCache,
  ensureRendererFontsLoaded,
  preloadSceneImages,
  renderFrame,
} from '@/src/lib/renderer';
import { useAppStore } from '@/store/useAppStore';
import { ExportModal } from './ExportModal';

interface PreviewPlayerProps {
  projectId?: string;
  sceneDoc?: SceneDocument | null;
  generatedCode?: GeneratedVideoCodeDocument | null;
  currentTime: number;
  onTimeChange: (timeSec: number) => void;
  onExportSaved?: () => void;
}

function formatTime(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function PreviewPlayer({
  projectId,
  sceneDoc,
  generatedCode,
  currentTime,
  onTimeChange,
  onExportSaved,
}: PreviewPlayerProps) {
  const lowEndMode = useAppStore((s) => s.settings.lowEndMode);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const cacheRef = useRef(createRendererCache());
  const imagesRef = useRef<Map<string, AnyImageSource>>(new Map());
  const sandboxRef = useRef<SandboxedCodeRenderer | null>(null);
  const renderInFlightRef = useRef(false);
  const queuedTimeRef = useRef<number | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const activeTarget = generatedCode ?? sceneDoc ?? null;
  const [readyTarget, setReadyTarget] = useState<unknown>(null);
  const [sandboxErrorState, setSandboxErrorState] = useState<{
    target: unknown;
    message: string;
  } | null>(null);

  const assetsReady = Boolean(activeTarget && readyTarget === activeTarget);
  const sandboxError =
    sandboxErrorState && sandboxErrorState.target === activeTarget
      ? sandboxErrorState.message
      : '';

  const timeRef = useRef(currentTime);
  useEffect(() => {
    timeRef.current = currentTime;
  }, [currentTime]);

  const isCodeMode = Boolean(generatedCode);

  const videoMeta = useMemo(() => {
    if (generatedCode) {
      return {
        title: generatedCode.meta.title,
        aspect: generatedCode.meta.aspect,
        width: generatedCode.meta.width,
        height: generatedCode.meta.height,
        sceneCount: generatedCode.plan.scenes.length,
        totalDuration: Math.max(0.5, generatedCode.meta.totalDuration),
      };
    }
    if (sceneDoc) {
      return {
        title: sceneDoc.meta.title,
        aspect: sceneDoc.meta.aspect,
        width: sceneDoc.meta.width,
        height: sceneDoc.meta.height,
        sceneCount: sceneDoc.scenes.length,
        totalDuration: Math.max(
          0.5,
          sceneDoc.scenes.reduce((acc, s) => acc + s.duration, 0)
        ),
      };
    }
    return {
      title: 'Preview',
      aspect: '9:16' as const,
      width: 720,
      height: 1280,
      sceneCount: 1,
      totalDuration: 10,
    };
  }, [generatedCode, sceneDoc]);

  const totalDuration = videoMeta.totalDuration;

  // Boot isolated sandbox renderer for Code-to-Video OR preload fonts/images for legacy SceneDocument
  useEffect(() => {
    let active = true;

    if (generatedCode) {
      let created: SandboxedCodeRenderer | null = null;
      SandboxedCodeRenderer.create(generatedCode, { frameTimeoutMs: 3000 })
        .then((renderer) => {
          if (!active) {
            renderer.dispose();
            return;
          }
          created = renderer;
          sandboxRef.current?.dispose();
          sandboxRef.current = renderer;
          setSandboxErrorState(null);
          setReadyTarget(generatedCode);
        })
        .catch((err) => {
          if (!active) return;
          setSandboxErrorState({
            target: generatedCode,
            message:
              err instanceof Error ? err.message : 'Failed to initialize video sandbox.',
          });
        });

      return () => {
        active = false;
        created?.dispose();
        if (sandboxRef.current === created) {
          sandboxRef.current = null;
        }
      };
    }

    if (sceneDoc) {
      sandboxRef.current?.dispose();
      sandboxRef.current = null;
      Promise.all([
        ensureRendererFontsLoaded(),
        preloadSceneImages(sceneDoc, imagesRef.current),
      ]).then(() => {
        if (active) {
          setSandboxErrorState(null);
          setReadyTarget(sceneDoc);
        }
      });
    }

    return () => {
      active = false;
    };
  }, [generatedCode, sceneDoc]);

  const drawAtTimeRef = useRef<(t: number) => void>(() => {});

  const drawAtTime = useCallback(
    (t: number) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dprCap =
        typeof window !== 'undefined'
          ? Math.min(lowEndMode ? 1 : 1.5, window.devicePixelRatio || 1)
          : 1;
      const scale = lowEndMode ? 0.65 * dprCap : Math.min(1, 0.85 * dprCap);
      const targetW = Math.max(2, Math.round((videoMeta.width * scale) / 2) * 2);
      const targetH = Math.max(2, Math.round((videoMeta.height * scale) / 2) * 2);

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      if (isCodeMode) {
        const renderer = sandboxRef.current;
        if (!renderer) return;

        if (renderInFlightRef.current) {
          queuedTimeRef.current = t;
          return;
        }

        renderInFlightRef.current = true;
        renderer
          .renderFrame(t, targetW, targetH, { lowEndMode })
          .then((res) => {
            try {
              const targetCanvas = canvasRef.current;
              const targetCtx = targetCanvas?.getContext('2d');
              if (targetCanvas && targetCtx) {
                if (targetCanvas.width !== targetW || targetCanvas.height !== targetH) {
                  targetCanvas.width = targetW;
                  targetCanvas.height = targetH;
                }
                targetCtx.clearRect(0, 0, targetW, targetH);
                targetCtx.drawImage(res.bitmap, 0, 0, targetW, targetH);
              }
            } finally {
              try {
                res.bitmap.close();
              } catch {
                // Ignore
              }
            }
          })
          .catch((err) => {
            if (!(err instanceof DOMException && err.name === 'AbortError')) {
              setSandboxErrorState({
                target: activeTarget,
                message: err instanceof Error ? err.message : 'Frame render error',
              });
              setIsPlaying(false);
            }
          })
          .finally(() => {
            renderInFlightRef.current = false;
            const nextQueued = queuedTimeRef.current;
            queuedTimeRef.current = null;
            if (nextQueued !== null && sandboxRef.current) {
              drawAtTimeRef.current(nextQueued);
            }
          });
        return;
      }

      if (sceneDoc) {
        renderFrame(ctx, sceneDoc, t, targetW, targetH, {
          images: imagesRef.current,
          cache: cacheRef.current,
          lowEndMode,
        });
      }
    },
    [isCodeMode, activeTarget, sceneDoc, videoMeta.width, videoMeta.height, lowEndMode]
  );

  useEffect(() => {
    drawAtTimeRef.current = drawAtTime;
  }, [drawAtTime]);

  // Instant redraw whenever project, currentTime, or assetsReady updates while paused
  useEffect(() => {
    if (!assetsReady) return;
    if (!isPlaying) {
      drawAtTime(currentTime);
    }
  }, [assetsReady, isPlaying, currentTime, drawAtTime]);

  // Pause preview automatically when tab is hidden
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        setIsPlaying(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Playback RAF loop (throttled to 24fps in low-end mode)
  useEffect(() => {
    if (!isPlaying || !assetsReady) return;

    let rafId = 0;
    let lastTs = performance.now();
    let lastRenderTs = 0;
    let localCursor = timeRef.current;
    const minFrameGapMs = lowEndMode ? 1000 / 24 : 0;

    const tick = (now: number) => {
      if (document.visibilityState === 'hidden') {
        setIsPlaying(false);
        return;
      }

      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      localCursor += dt;

      if (localCursor >= totalDuration) {
        if (loop) {
          localCursor = localCursor % totalDuration;
        } else {
          localCursor = totalDuration;
          drawAtTime(localCursor);
          onTimeChange(localCursor);
          setIsPlaying(false);
          return;
        }
      }

      if (now - lastRenderTs >= minFrameGapMs) {
        lastRenderTs = now;
        drawAtTime(localCursor);
        onTimeChange(localCursor);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, assetsReady, totalDuration, loop, lowEndMode, drawAtTime, onTimeChange]);

  // Sync fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const togglePlay = () => {
    if (!isPlaying && currentTime >= totalDuration - 0.05) {
      onTimeChange(0);
    }
    setIsPlaying((p) => !p);
  };

  const toggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial on restricted iOS Safari/iframes
    }
  };

  const aspectStyle = useMemo(() => {
    switch (videoMeta.aspect) {
      case '9:16':
        return 'aspect-[9/16] max-h-[540px]';
      case '16:9':
        return 'aspect-video w-full';
      case '1:1':
        return 'aspect-square max-h-[480px]';
      case '4:5':
        return 'aspect-[4/5] max-h-[520px]';
    }
  }, [videoMeta.aspect]);

  return (
    <div
      ref={containerRef}
      className="rounded-[20px] bg-white dark:bg-[#13141a] border border-zinc-200 dark:border-white/[0.08] p-4 sm:p-5 space-y-4 shadow-sm"
    >
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base sm:text-lg font-display font-semibold text-zinc-900 dark:text-zinc-50 truncate">
            {videoMeta.title}
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
            {videoMeta.aspect} · {videoMeta.width}×{videoMeta.height} ·{' '}
            {videoMeta.sceneCount} {videoMeta.sceneCount === 1 ? 'scene' : 'scenes'}
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setIsPlaying(false);
            setExportOpen(true);
          }}
          className="min-h-[44px] px-4 py-2 rounded-xl jexra-gradient text-zinc-950 text-xs sm:text-sm font-semibold inline-flex items-center gap-2 hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" />
          <span>Export MP4</span>
        </button>
      </div>

      {/* Canvas Viewport */}
      <div className="w-full rounded-2xl bg-[#060608] border border-zinc-200 dark:border-white/[0.06] p-2 sm:p-4 flex items-center justify-center overflow-hidden relative">
        <canvas
          ref={canvasRef}
          onClick={togglePlay}
          className={`${aspectStyle} w-auto max-w-full rounded-xl shadow-2xl cursor-pointer bg-[#09090b]`}
        />

        {!assetsReady && !sandboxError && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/50 pointer-events-none">
            <div className="flex items-center gap-2 rounded-xl bg-[#13141a]/90 border border-white/[0.1] px-3.5 py-2 text-xs text-zinc-200">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F5C451]" />
              <span>Preparing video runtime...</span>
            </div>
          </div>
        )}

        {sandboxError && (
          <div className="absolute inset-4 flex items-center justify-center bg-black/80 rounded-xl p-4">
            <div className="max-w-xs text-center space-y-2">
              <AlertCircle className="w-5 h-5 text-rose-400 mx-auto" />
              <p className="text-xs text-rose-300 leading-relaxed">{sandboxError}</p>
            </div>
          </div>
        )}
      </div>

      {/* Scrubber */}
      <div className="space-y-2">
        <input
          type="range"
          min={0}
          max={totalDuration}
          step={0.033}
          aria-label="Timeline scrubber"
          value={Math.min(currentTime, totalDuration)}
          onChange={(e) => {
            setIsPlaying(false);
            onTimeChange(Number(e.target.value));
          }}
          className="w-full h-2 rounded-lg appearance-none bg-zinc-200 dark:bg-white/[0.1] accent-[#F5C451] cursor-pointer"
        />

        {/* Controls */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
              className="min-h-[44px] min-w-[44px] px-3.5 rounded-xl jexra-gradient text-zinc-950 font-semibold text-xs inline-flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity"
            >
              {isPlaying ? <Pause className="w-4 h-4 fill-zinc-950" /> : <Play className="w-4 h-4 fill-zinc-950" />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsPlaying(false);
                onTimeChange(0);
              }}
              aria-label="Restart from beginning"
              className="min-h-[44px] min-w-[44px] rounded-xl bg-zinc-100 dark:bg-white/[0.06] hover:bg-zinc-200 dark:hover:bg-white/[0.1] text-zinc-700 dark:text-zinc-200 flex items-center justify-center transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <span className="ml-1 text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-300 whitespace-nowrap">
              {formatTime(currentTime)} / {formatTime(totalDuration)}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setLoop((l) => !l)}
              aria-label={loop ? 'Disable loop' : 'Enable loop'}
              aria-pressed={loop}
              className={`min-h-[44px] min-w-[44px] px-3 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 border transition-colors ${
                loop
                  ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 border-zinc-900 dark:border-white'
                  : 'bg-zinc-100 dark:bg-white/[0.05] text-zinc-600 dark:text-zinc-400 border-zinc-200 dark:border-white/[0.08]'
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Loop</span>
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-zinc-100 dark:bg-white/[0.06] hover:bg-zinc-200 dark:hover:bg-white/[0.1] text-zinc-700 dark:text-zinc-200 flex items-center justify-center transition-colors"
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      </div>

      <ExportModal
        open={exportOpen}
        projectId={projectId}
        sceneDoc={sceneDoc}
        generatedCode={generatedCode}
        onClose={() => setExportOpen(false)}
        onExportSaved={() => onExportSaved?.()}
      />
    </div>
  );
}
