'use client';

import type {
  SkillKeywordEntry,
  SkillMetaRecord,
  SkillOutlineItem,
  SkillSectionRecord,
} from './types';
import type { ProcessWorkerMessage } from '../workers/skillProcessor.worker';
import {
  BinaryFileError,
  buildOutlineItem,
  extractSectionKeywords,
  IncrementalContentHasher,
  splitTextIntoSections,
  Utf8StreamValidator,
} from './skillChunker';

export interface SkillProcessingProgress {
  percent: number;
  processedBytes: number;
  totalBytes: number;
  fileName: string;
  phase: 'reading' | 'saving';
}

export interface ProcessSkillFilesResult {
  meta: SkillMetaRecord;
}

const FALLBACK_CHUNK_BYTES = 256 * 1024;

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Streams, validates (rejects binary / non-UTF-8 files), chunks, indexes,
 * and saves Skill sections inside a Web Worker so the main UI stays responsive.
 */
export async function processAndSaveSkillFiles(params: {
  skillId: string;
  name: string;
  files: File[];
  createdAt?: string;
  signal?: AbortSignal;
  onProgress?: (progress: SkillProcessingProgress) => void;
  saveBatch: (sections: SkillSectionRecord[]) => Promise<void>;
  saveMeta: (meta: SkillMetaRecord) => Promise<void>;
  cleanupOnCancel: (skillId: string) => Promise<void>;
}): Promise<ProcessSkillFilesResult> {
  const { skillId, name, files, signal, onProgress, saveBatch, saveMeta, cleanupOnCancel } = params;

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const allOutline: SkillOutlineItem[] = [];
  const allKeywords: SkillKeywordEntry[] = [];
  let writeQueue: Promise<void> = Promise.resolve();
  let aborted = false;

  const enqueueBatch = (sections: SkillSectionRecord[]) => {
    writeQueue = writeQueue.then(async () => {
      if (aborted || signal?.aborted) return;
      await saveBatch(sections);
    });
  };

  let donePayload: {
    contentHash: string;
    totalBytes: number;
    sectionCount: number;
    fileNames: string[];
  } | null = null;

  if (typeof Worker !== 'undefined') {
    donePayload = await new Promise<{
      contentHash: string;
      totalBytes: number;
      sectionCount: number;
      fileNames: string[];
    }>((resolve, reject) => {
      const worker = new Worker(
        new URL('../workers/skillProcessor.worker.ts', import.meta.url),
        { type: 'module' }
      );

      const cleanupAbort = () => {
        aborted = true;
        worker.terminate();
        reject(new DOMException('Aborted', 'AbortError'));
      };

      if (signal) {
        signal.addEventListener('abort', cleanupAbort, { once: true });
      }

      worker.onmessage = (event: MessageEvent<ProcessWorkerMessage>) => {
        const msg = event.data;
        if (!msg) return;

        if (msg.type === 'progress') {
          onProgress?.({
            percent: Math.min(92, Math.round(msg.percent * 0.92)),
            processedBytes: msg.processedBytes,
            totalBytes: msg.totalBytes,
            fileName: msg.fileName,
            phase: 'reading',
          });
        } else if (msg.type === 'batch') {
          allOutline.push(...msg.outlineItems);
          allKeywords.push(...msg.keywordEntries);
          enqueueBatch(msg.sections);
        } else if (msg.type === 'done') {
          signal?.removeEventListener('abort', cleanupAbort);
          worker.terminate();
          resolve({
            contentHash: msg.contentHash,
            totalBytes: msg.totalBytes,
            sectionCount: msg.sectionCount,
            fileNames: msg.fileNames,
          });
        } else if (msg.type === 'error') {
          signal?.removeEventListener('abort', cleanupAbort);
          worker.terminate();
          reject(new Error(msg.message));
        }
      };

      worker.onerror = (err) => {
        signal?.removeEventListener('abort', cleanupAbort);
        worker.terminate();
        reject(new Error(err.message || 'Skill file processor failed.'));
      };

      worker.postMessage({ type: 'process', skillId, files });
    }).catch(async (err) => {
      aborted = true;
      await writeQueue.catch(() => {});
      await cleanupOnCancel(skillId).catch(() => {});
      throw err;
    });
  } else {
    // Yielded fallback when Worker global is unavailable
    try {
      const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
      const hasher = new IncrementalContentHasher();
      let processedBytes = 0;
      let sectionIndex = 0;
      let totalSections = 0;

      for (const file of files) {
        const validator = new Utf8StreamValidator();
        let fileText = '';
        for (let offset = 0; offset < file.size; offset += FALLBACK_CHUNK_BYTES) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          const buf = await file
            .slice(offset, Math.min(file.size, offset + FALLBACK_CHUNK_BYTES))
            .arrayBuffer();
          const bytes = new Uint8Array(buf);
          const decoded = validator.push(bytes);
          hasher.update(decoded);
          fileText += decoded;
          processedBytes += bytes.byteLength;
          onProgress?.({
            percent: totalBytes > 0 ? Math.round((processedBytes / totalBytes) * 85) : 50,
            processedBytes,
            totalBytes,
            fileName: file.name,
            phase: 'reading',
          });
          await yieldToMainThread();
        }
        const tail = validator.finish();
        hasher.update(tail);
        fileText += tail;

        const secs = splitTextIntoSections({
          skillId,
          fileName: file.name,
          text: fileText,
          startIndex: sectionIndex,
        });
        for (const sec of secs) {
          sectionIndex = sec.index + 1;
          totalSections += 1;
          allOutline.push(buildOutlineItem(sec));
          allKeywords.push({
            sectionId: sec.id,
            keywords: extractSectionKeywords(sec.text, sec.title),
          });
        }
        if (secs.length > 0) {
          enqueueBatch(secs);
        }
      }

      if (totalSections === 0) {
        throw new BinaryFileError('The selected file(s) had no readable text.');
      }

      donePayload = {
        contentHash: hasher.digestHex(),
        totalBytes,
        sectionCount: totalSections,
        fileNames: files.map((f) => f.name),
      };
    } catch (err) {
      aborted = true;
      await writeQueue.catch(() => {});
      await cleanupOnCancel(skillId).catch(() => {});
      throw err;
    }
  }

  onProgress?.({
    percent: 95,
    processedBytes: donePayload.totalBytes,
    totalBytes: donePayload.totalBytes,
    fileName: donePayload.fileNames[donePayload.fileNames.length - 1] || '',
    phase: 'saving',
  });

  try {
    await writeQueue;
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const now = new Date().toISOString();
    const meta: SkillMetaRecord = {
      id: skillId,
      name,
      fileNames: donePayload.fileNames,
      totalBytes: donePayload.totalBytes,
      sectionCount: donePayload.sectionCount,
      outline: allOutline,
      keywordIndex: allKeywords,
      contentHash: donePayload.contentHash,
      createdAt: params.createdAt || now,
      updatedAt: now,
    };

    await saveMeta(meta);

    onProgress?.({
      percent: 100,
      processedBytes: donePayload.totalBytes,
      totalBytes: donePayload.totalBytes,
      fileName: donePayload.fileNames[donePayload.fileNames.length - 1] || '',
      phase: 'saving',
    });

    return { meta };
  } catch (err) {
    await cleanupOnCancel(skillId).catch(() => {});
    throw err;
  }
}
