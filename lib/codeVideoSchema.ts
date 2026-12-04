import { z } from 'zod';
import { getDimensionsForAspect } from './sceneSchema';
import type { AspectRatio, VideoResolution } from './types';

export const GeneratedVideoScenePlanSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  visualConcept: z.string().min(1),
  narration: z.string().optional(),
  // Optional structured direction fields (backward-compatible with existing projects)
  purpose: z.string().optional(),
  scriptSegment: z.string().optional(),
  primarySubject: z.string().optional(),
  supportingElements: z.array(z.string()).optional(),
  compositionDirection: z.string().optional(),
  motionDirection: z.string().optional(),
  transitionDirection: z.string().optional(),
  onScreenText: z.string().optional(),
});

export const GeneratedVideoPlanSchema = z.object({
  summary: z.string().min(1),
  visualStyle: z.string().min(1),
  scenes: z.array(GeneratedVideoScenePlanSchema).min(1),
});

export const GeneratedVideoCodeMetaSchema = z.object({
  title: z.string().min(1),
  aspect: z.enum(['9:16', '16:9', '1:1', '4:5']),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().int().min(12).max(60).default(30),
  totalDuration: z.number().min(1).max(300),
  language: z.string().min(1).default('en'),
  palette: z.array(z.string()).min(3),
  fontFamily: z.string().min(1).default('Inter'),
  look: z.string().optional(),
  uploadedImageId: z.string().optional(),
  qualityMode: z.enum(['fast', 'best']).optional(),
});

export const GeneratedVideoCodeDocumentSchema = z.object({
  version: z.literal(1),
  meta: GeneratedVideoCodeMetaSchema,
  plan: GeneratedVideoPlanSchema,
  code: z.string().min(30),
});

export type GeneratedVideoScenePlan = z.infer<typeof GeneratedVideoScenePlanSchema>;
export type GeneratedVideoPlan = z.infer<typeof GeneratedVideoPlanSchema>;
export type GeneratedVideoCodeMeta = z.infer<typeof GeneratedVideoCodeMetaSchema>;
export type GeneratedVideoCodeDocument = z.infer<typeof GeneratedVideoCodeDocumentSchema>;

export interface CodeVideoPalette {
  bg0: string;
  bg1: string;
  bg2: string;
  surface: string;
  accent: string;
  accent2: string;
  text: string;
  muted: string;
}

export interface CodeVideoRenderState {
  t: number;
  duration: number;
  progress: number;
  width: number;
  height: number;
  minDim: number;
  scale: number;
  fps: number;
  frame: number;
  aspect: AspectRatio;
  lowEndMode: boolean;
  language: string;
  fontFamily: string;
  palette: CodeVideoPalette;
  assets: Record<string, ImageBitmap | HTMLImageElement>;
}

export function getCodeVideoDimensions(
  aspect: AspectRatio,
  resolution: VideoResolution = '720p',
  lowEndMode = false
): { width: number; height: number } {
  const effectiveRes: VideoResolution =
    lowEndMode && resolution === '1080p' ? '720p' : resolution;
  const dims = getDimensionsForAspect(aspect, effectiveRes);
  return {
    width: Math.max(2, Math.floor(dims.width / 2) * 2),
    height: Math.max(2, Math.floor(dims.height / 2) * 2),
  };
}

export function sliceCodeVideoToDuration(
  doc: GeneratedVideoCodeDocument,
  maxSeconds = 3
): GeneratedVideoCodeDocument {
  const clampedDur = Number(
    Math.max(0.5, Math.min(doc.meta.totalDuration, maxSeconds)).toFixed(2)
  );
  return {
    ...doc,
    meta: {
      ...doc.meta,
      totalDuration: clampedDur,
    },
  };
}
