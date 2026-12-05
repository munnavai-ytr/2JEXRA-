/// <reference lib="webworker" />

import {
  BinaryFileError,
  buildOutlineItem,
  extractSectionKeywords,
  IncrementalContentHasher,
  SKILL_SECTION_MAX_CHARS,
  splitTextIntoSections,
  Utf8StreamValidator,
} from '../lib/skillChunker';
import type {
  SkillKeywordEntry,
  SkillOutlineItem,
  SkillSectionRecord,
} from '../lib/types';

const READ_CHUNK_BYTES = 256 * 1024; // 256 KB chunks keep memory flat on mobile devices
const BUFFER_FLUSH_THRESHOLD_CHARS = 24_000;
const BATCH_SECTION_COUNT = 20;

export interface ProcessWorkerRequest {
  type: 'process';
  skillId: string;
  files: File[];
}

export type ProcessWorkerMessage =
  | {
      type: 'progress';
      percent: number;
      processedBytes: number;
      totalBytes: number;
      fileName: string;
    }
  | {
      type: 'batch';
      sections: SkillSectionRecord[];
      outlineItems: SkillOutlineItem[];
      keywordEntries: SkillKeywordEntry[];
    }
  | {
      type: 'done';
      contentHash: string;
      totalBytes: number;
      sectionCount: number;
      fileNames: string[];
    }
  | {
      type: 'error';
      message: string;
    };

function postMsg(msg: ProcessWorkerMessage): void {
  self.postMessage(msg);
}

/**
 * Finds a safe split boundary in `buffer` before buffering exceeds limits,
 * preferring a Markdown heading or paragraph break so multi-chunk streaming
 * never breaks a logical section awkwardly.
 */
function findSafeStreamingCutoff(buffer: string): number {
  if (buffer.length <= BUFFER_FLUSH_THRESHOLD_CHARS) return 0;
  const searchEnd = buffer.length - SKILL_SECTION_MAX_CHARS;
  if (searchEnd <= 2000) return 0;

  // Prefer splitting right before a Markdown heading
  const headingSearch = buffer.slice(0, searchEnd);
  const headingMatch = headingSearch.lastIndexOf('\n#');
  if (headingMatch >= 2000) {
    return headingMatch + 1;
  }

  // Otherwise split at a paragraph break
  const paraMatch = headingSearch.lastIndexOf('\n\n');
  if (paraMatch >= 2000) {
    return paraMatch + 2;
  }

  const lineMatch = headingSearch.lastIndexOf('\n');
  if (lineMatch >= 2000) {
    return lineMatch + 1;
  }

  return 0;
}

async function processFilesInWorker(skillId: string, files: File[]): Promise<void> {
  const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
  const fileNames = files.map((f) => f.name);
  const hasher = new IncrementalContentHasher();

  let processedBytes = 0;
  let sectionIndex = 0;
  let totalSections = 0;
  let lastProgressAt = 0;

  let pendingSections: SkillSectionRecord[] = [];
  let pendingOutline: SkillOutlineItem[] = [];
  let pendingKeywords: SkillKeywordEntry[] = [];

  const flushSectionBatch = () => {
    if (pendingSections.length === 0) return;
    postMsg({
      type: 'batch',
      sections: pendingSections,
      outlineItems: pendingOutline,
      keywordEntries: pendingKeywords,
    });
    pendingSections = [];
    pendingOutline = [];
    pendingKeywords = [];
  };

  const emitSections = (fileName: string, textChunk: string) => {
    const created = splitTextIntoSections({
      skillId,
      fileName,
      text: textChunk,
      startIndex: sectionIndex,
    });
    for (const sec of created) {
      sectionIndex = sec.index + 1;
      totalSections += 1;
      pendingSections.push(sec);
      pendingOutline.push(buildOutlineItem(sec));
      pendingKeywords.push({
        sectionId: sec.id,
        keywords: extractSectionKeywords(sec.text, sec.title),
      });
      if (pendingSections.length >= BATCH_SECTION_COUNT) {
        flushSectionBatch();
      }
    }
  };

  for (const file of files) {
    const validator = new Utf8StreamValidator();
    let textBuffer = '';

    for (let offset = 0; offset < file.size; offset += READ_CHUNK_BYTES) {
      const slice = file.slice(offset, Math.min(file.size, offset + READ_CHUNK_BYTES));
      const buf = await slice.arrayBuffer();
      const bytes = new Uint8Array(buf);

      const decoded = validator.push(bytes);
      if (decoded) {
        hasher.update(decoded);
        textBuffer += decoded;
      }

      const cutoff = findSafeStreamingCutoff(textBuffer);
      if (cutoff > 0) {
        const head = textBuffer.slice(0, cutoff);
        textBuffer = textBuffer.slice(cutoff);
        emitSections(file.name, head);
      }

      processedBytes += bytes.byteLength;
      const now = Date.now();
      if (now - lastProgressAt >= 80 || processedBytes >= totalBytes) {
        lastProgressAt = now;
        const percent =
          totalBytes > 0 ? Math.min(99, Math.round((processedBytes / totalBytes) * 100)) : 50;
        postMsg({
          type: 'progress',
          percent,
          processedBytes,
          totalBytes,
          fileName: file.name,
        });
      }
    }

    const tailDecoded = validator.finish();
    if (tailDecoded) {
      hasher.update(tailDecoded);
      textBuffer += tailDecoded;
    }

    if (textBuffer.trim()) {
      emitSections(file.name, textBuffer);
    }
  }

  flushSectionBatch();

  if (totalSections === 0) {
    postMsg({
      type: 'error',
      message: 'The selected file(s) had no readable text.',
    });
    return;
  }

  postMsg({
    type: 'done',
    contentHash: hasher.digestHex(),
    totalBytes,
    sectionCount: totalSections,
    fileNames,
  });
}

self.onmessage = async (event: MessageEvent<ProcessWorkerRequest>) => {
  const data = event.data;
  if (!data || data.type !== 'process') return;
  try {
    await processFilesInWorker(data.skillId, data.files);
  } catch (err) {
    const message =
      err instanceof BinaryFileError
        ? err.message
        : err instanceof Error
          ? err.message
          : 'Could not read the selected file(s).';
    postMsg({ type: 'error', message });
  }
};
