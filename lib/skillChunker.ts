import type {
  SkillKeywordEntry,
  SkillOutlineItem,
  SkillSectionRecord,
} from './types';

export const SKILL_SECTION_TARGET_CHARS = 3400;
export const SKILL_SECTION_MAX_CHARS = 4000;
export const SKILL_SECTION_MIN_CHARS = 2400;

export class BinaryFileError extends Error {
  constructor(message = 'This looks like a binary file, not plain UTF-8 text.') {
    super(message);
    this.name = 'BinaryFileError';
  }
}

export function stripUtf8Bom(text: string): string {
  if (!text) return '';
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Conservative token estimator that accounts for Bengali/non-ASCII scripts
 * (which typically consume more tokens per character than English).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) ascii += 1;
    else nonAscii += 1;
  }
  return Math.max(1, Math.ceil(ascii * 0.28 + nonAscii * 0.65));
}

export function containsBinaryBytes(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  let suspiciousControls = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x00) {
      return true;
    }
    // Disallow non-whitespace ASCII control bytes (allow \t=0x09, \n=0x0A, \r=0x0D)
    if ((b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) || b === 0x7f) {
      suspiciousControls += 1;
    }
  }
  return suspiciousControls >= 4 && suspiciousControls / bytes.length > 0.01;
}

/**
 * Incremental UTF-8 validator & decoder that never corrupts multi-byte characters
 * across chunk boundaries and immediately rejects invalid UTF-8 or binary bytes.
 */
export class Utf8StreamValidator {
  private decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  private seenFirstChunk = false;

  push(bytes: Uint8Array): string {
    if (containsBinaryBytes(bytes)) {
      throw new BinaryFileError('This looks like a binary file, not plain UTF-8 text.');
    }
    try {
      let decoded = this.decoder.decode(bytes, { stream: true });
      if (!this.seenFirstChunk) {
        this.seenFirstChunk = true;
        decoded = stripUtf8Bom(decoded);
      }
      return decoded;
    } catch {
      throw new BinaryFileError('This file is not valid UTF-8 text.');
    }
  }

  finish(): string {
    try {
      return this.decoder.decode();
    } catch {
      throw new BinaryFileError('This file contains incomplete or invalid UTF-8 bytes.');
    }
  }
}

export function decodeUtf8BytesStrict(bytes: Uint8Array): string {
  const validator = new Utf8StreamValidator();
  return validator.push(bytes) + validator.finish();
}

const COMBINING_OR_JOINER_RE = /[\u0300-\u036f\u0981-\u0983\u09bc\u09be-\u09d7\u09e2\u09e3\u09cd\u200c\u200d\ufe00-\ufe0f]/;

/**
 * Returns a character index <= maxIdx that NEVER splits a UTF-16 surrogate pair
 * or a Unicode/Bengali grapheme cluster. Prefers clean paragraph, line, sentence,
 * or word boundaries.
 */
export function safeGraphemeSplitIndex(
  text: string,
  maxIdx: number,
  minPreferredIdx = Math.floor(maxIdx * 0.55)
): number {
  if (maxIdx >= text.length) return text.length;
  if (maxIdx <= 0) return 0;

  let limit = maxIdx;
  // Never land between high surrogate (0xD800..0xDBFF) and low surrogate (0xDC00..0xDFFF)
  if (limit > 0) {
    const prevCode = text.charCodeAt(limit - 1);
    const currCode = text.charCodeAt(limit);
    if (prevCode >= 0xd800 && prevCode <= 0xdbff && currCode >= 0xdc00 && currCode <= 0xdfff) {
      limit -= 1;
    }
  }

  // Try semantic boundaries first: paragraph -> newline -> sentence end -> whitespace
  const minBound = Math.max(1, Math.min(minPreferredIdx, limit - 1));
  const paraBreak = text.lastIndexOf('\n\n', limit);
  if (paraBreak >= minBound) {
    return paraBreak + 2;
  }

  const lineBreak = text.lastIndexOf('\n', limit);
  if (lineBreak >= minBound) {
    return lineBreak + 1;
  }

  for (let i = limit - 1; i >= minBound; i--) {
    const ch = text[i];
    if (
      (ch === '.' || ch === '!' || ch === '?' || ch === '।' || ch === '؟') &&
      (i + 1 >= text.length || /\s/.test(text[i + 1]))
    ) {
      return i + 1;
    }
  }

  for (let i = limit - 1; i >= minBound; i--) {
    if (text[i] === ' ' || text[i] === '\t') {
      return i + 1;
    }
  }

  // Fallback for unbroken strings (no spaces): step back to an exact grapheme boundary
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const windowStart = Math.max(0, limit - 64);
    const windowEnd = Math.min(text.length, limit + 16);
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    let lastValidLocal = 0;
    for (const seg of segmenter.segment(text.slice(windowStart, windowEnd))) {
      const globalEnd = windowStart + seg.index + seg.segment.length;
      if (globalEnd <= limit) {
        lastValidLocal = globalEnd;
      } else {
        break;
      }
    }
    if (lastValidLocal > 0) {
      return lastValidLocal;
    }
  }

  // Manual combining/virama fallback
  while (limit > 1 && COMBINING_OR_JOINER_RE.test(text[limit] || '')) {
    limit -= 1;
  }
  if (limit > 1 && text.charCodeAt(limit - 1) === 0x09cd) {
    limit -= 1;
  }
  if (limit > 1) {
    const prevCode = text.charCodeAt(limit - 1);
    if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
      limit -= 1;
    }
  }

  return Math.max(1, limit);
}

const MARKDOWN_HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;

function extractFirstLinePreview(text: string, fallbackTitle: string): string {
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const cleaned = raw.replace(/^#{1,6}\s+/, '').trim();
    if (cleaned) {
      return cleaned.slice(0, 120);
    }
  }
  return fallbackTitle.slice(0, 120);
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'with',
  'this',
  'from',
  'your',
  'you',
  'are',
  'was',
  'were',
  'will',
  'have',
  'has',
  'had',
  'into',
  'not',
  'but',
  'can',
  'use',
  'using',
  'when',
  'what',
  'how',
  'all',
  'any',
  'about',
  'more',
  'make',
  'keep',
  'must',
  'only',
  'should',
  'একটি',
  'এবং',
  'করে',
  'করা',
  'হয়',
  'হবে',
  'থেকে',
  'নিয়ে',
  'জন্য',
  'এই',
  'তার',
  'যে',
  'না',
  'আর',
  'বা',
]);

export function tokenizeForKeywords(text: string): string[] {
  if (!text) return [];
  const matches = text.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? [];
  const out: string[] = [];
  for (const tok of matches) {
    if (STOP_WORDS.has(tok)) continue;
    if (tok.length < 2) continue;
    out.push(tok);
  }
  return out;
}

export function extractSectionKeywords(text: string, title = ''): string[] {
  const counts = new Map<string, number>();
  for (const tok of tokenizeForKeywords(title)) {
    counts.set(tok, (counts.get(tok) ?? 0) + 3);
  }
  for (const tok of tokenizeForKeywords(text)) {
    counts.set(tok, (counts.get(tok) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 24)
    .map(([word]) => word);
}

export function buildOutlineItem(section: SkillSectionRecord): SkillOutlineItem {
  return {
    id: section.id,
    index: section.index,
    fileName: section.fileName,
    title: section.title,
    firstLine: extractFirstLinePreview(section.text, section.title),
    charCount: section.charCount,
    approxTokens: estimateTokens(section.text),
  };
}

function splitOversizedSection(params: {
  skillId: string;
  fileName: string;
  baseTitle: string;
  bodyText: string;
  startIndex: number;
  maxChars?: number;
}): SkillSectionRecord[] {
  const maxChars = params.maxChars ?? SKILL_SECTION_TARGET_CHARS;
  const trimmed = params.bodyText.trim();
  if (!trimmed) return [];

  if (trimmed.length <= SKILL_SECTION_MAX_CHARS) {
    const id = `${params.skillId}:${params.startIndex}`;
    return [
      {
        id,
        skillId: params.skillId,
        index: params.startIndex,
        fileName: params.fileName,
        title: params.baseTitle,
        text: trimmed,
        charCount: trimmed.length,
      },
    ];
  }

  const parts: string[] = [];
  let cursor = 0;
  while (cursor < trimmed.length) {
    const remaining = trimmed.length - cursor;
    if (remaining <= SKILL_SECTION_MAX_CHARS) {
      const tail = trimmed.slice(cursor).trim();
      if (tail) parts.push(tail);
      break;
    }
    const minSlice = Math.min(SKILL_SECTION_MIN_CHARS, Math.floor(maxChars * 0.65));
    const localSplit = safeGraphemeSplitIndex(
      trimmed.slice(cursor, cursor + SKILL_SECTION_MAX_CHARS + 1),
      maxChars,
      minSlice
    );
    const slice = trimmed.slice(cursor, cursor + localSplit).trim();
    if (slice) parts.push(slice);
    cursor += localSplit;
    while (cursor < trimmed.length && (trimmed[cursor] === '\n' || trimmed[cursor] === ' ')) {
      cursor += 1;
    }
  }

  return parts.map((partText, idx) => {
    const sectionIndex = params.startIndex + idx;
    const title =
      parts.length > 1 ? `${params.baseTitle} (${idx + 1}/${parts.length})` : params.baseTitle;
    return {
      id: `${params.skillId}:${sectionIndex}`,
      skillId: params.skillId,
      index: sectionIndex,
      fileName: params.fileName,
      title,
      text: partText,
      charCount: partText.length,
    };
  });
}

/**
 * Splits UTF-8 text into structured sections:
 * - Splits by Markdown headings (`#`..`######`) when present
 * - Splits heading-less or oversized sections into ~3,000–4,000 char chunks
 *   respecting paragraph/sentence/word & Unicode grapheme boundaries.
 */
export function splitTextIntoSections(params: {
  skillId: string;
  fileName: string;
  text: string;
  startIndex?: number;
}): SkillSectionRecord[] {
  const normalized = stripUtf8Bom(params.text).replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const rawBlocks: Array<{ title: string; body: string }> = [];

  let currentTitle = '';
  let currentLines: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      currentLines.push(line);
      continue;
    }
    if (!inFence) {
      const m = line.match(MARKDOWN_HEADING_RE);
      if (m) {
        const body = currentLines.join('\n').trim();
        if (body) {
          rawBlocks.push({
            title: currentTitle || extractFirstLinePreview(body, params.fileName),
            body,
          });
        }
        currentTitle = m[2].trim().slice(0, 100);
        currentLines = [line];
        continue;
      }
    }
    currentLines.push(line);
  }

  const finalBody = currentLines.join('\n').trim();
  if (finalBody) {
    rawBlocks.push({
      title: currentTitle || extractFirstLinePreview(finalBody, params.fileName),
      body: finalBody,
    });
  }

  const out: SkillSectionRecord[] = [];
  let nextIdx = params.startIndex ?? 0;

  for (const block of rawBlocks) {
    const chunked = splitOversizedSection({
      skillId: params.skillId,
      fileName: params.fileName,
      baseTitle: block.title || params.fileName,
      bodyText: block.body,
      startIndex: nextIdx,
    });
    for (const sec of chunked) {
      out.push(sec);
      nextIdx = sec.index + 1;
    }
  }

  return out;
}

export function buildSectionsAndMetadata(params: {
  skillId: string;
  files: Array<{ fileName: string; text: string }>;
}): {
  sections: SkillSectionRecord[];
  outline: SkillOutlineItem[];
  keywordIndex: SkillKeywordEntry[];
} {
  const sections: SkillSectionRecord[] = [];
  let cursorIdx = 0;

  for (const file of params.files) {
    const fileSections = splitTextIntoSections({
      skillId: params.skillId,
      fileName: file.fileName,
      text: file.text,
      startIndex: cursorIdx,
    });
    for (const sec of fileSections) {
      sections.push(sec);
      cursorIdx = sec.index + 1;
    }
  }

  const outline = sections.map(buildOutlineItem);
  const keywordIndex = sections.map((sec) => ({
    sectionId: sec.id,
    keywords: extractSectionKeywords(sec.text, sec.title),
  }));

  return { sections, outline, keywordIndex };
}

/**
 * Local keyword fallback ranker used if the Select step returns invalid JSON
 * or zero matching section IDs.
 */
export function scoreSectionsByKeywords(params: {
  outline: readonly SkillOutlineItem[];
  keywordIndex: readonly SkillKeywordEntry[];
  queryText: string;
  maxSections?: number;
}): string[] {
  const { outline, keywordIndex, queryText } = params;
  if (outline.length === 0) return [];

  const queryTokens = Array.from(new Set(tokenizeForKeywords(queryText)));
  const kwById = new Map<string, string[]>();
  for (const entry of keywordIndex) {
    kwById.set(entry.sectionId, entry.keywords);
  }

  const scored = outline.map((item) => {
    const sectionKws = kwById.get(item.id) ?? [];
    const titleLower = `${item.title} ${item.firstLine}`.toLowerCase();
    let score = 0;

    for (const qTok of queryTokens) {
      if (sectionKws.includes(qTok)) score += 3;
      if (titleLower.includes(qTok)) score += 4;
    }

    // Slight preference for earlier overview sections when scores tie
    if (item.index === 0) score += 0.5;

    return { id: item.id, index: item.index, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });

  const cap = params.maxSections ?? Math.min(outline.length, 10);
  return scored.slice(0, cap).map((s) => s.id);
}

/**
 * Deterministic incremental 64-bit FNV-1a hash in hex (safe across browsers & Node
 * without keeping full file bytes in memory).
 */
export class IncrementalContentHasher {
  private h1 = 0x811c9dc5;
  private h2 = 0x9e3779b9;

  update(text: string): void {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      this.h1 ^= code & 0xff;
      this.h1 = Math.imul(this.h1, 0x01000193);
      this.h2 ^= (code >>> 8) ^ (code & 0xff);
      this.h2 = Math.imul(this.h2, 0x01000193);
    }
  }

  digestHex(): string {
    const a = (this.h1 >>> 0).toString(16).padStart(8, '0');
    const b = (this.h2 >>> 0).toString(16).padStart(8, '0');
    return `${a}${b}`;
  }
}

export function hashSkillText(text: string): string {
  const hasher = new IncrementalContentHasher();
  hasher.update(text);
  return hasher.digestHex();
}
