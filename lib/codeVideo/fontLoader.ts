'use client';

export interface PreloadedFontAsset {
  family: string;
  weight: string;
  style: string;
  unicodeRange?: string;
  buffer: ArrayBuffer;
}

const GOOGLE_FONTS_CSS_URL =
  'https://fonts.googleapis.com/css2?family=Atma:wght@400;500;600;700&family=Hind+Siliguri:wght@600;700&family=Inter:wght@400;600;700;800&family=Noto+Naskh+Arabic:wght@400;600;700&family=Noto+Sans+Bengali:wght@400;600;700;800&family=Noto+Sans+Devanagari:wght@400;600;700&display=swap';

let cachedFontPromise: Promise<PreloadedFontAsset[]> | null = null;

/**
 * Fetches Google Fonts WOFF2 binary buffers ONCE in the parent window so that
 * null-origin sandboxed iframes (with connect-src 'none') can register real
 * fonts via `new FontFace(family, arrayBuffer)` without making network calls.
 */
export async function loadSandboxedFontBuffers(): Promise<PreloadedFontAsset[]> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return [];
  if (typeof navigator !== 'undefined' && !navigator.onLine) return [];

  if (!cachedFontPromise) {
    cachedFontPromise = (async () => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetch(GOOGLE_FONTS_CSS_URL, { signal: controller.signal });
        clearTimeout(timer);
        if (!res.ok) return [];

        const css = await res.text();
        const blocks = css.matchAll(/@font-face\s*\{([^}]+)\}/g);
        const jobs: Array<Promise<PreloadedFontAsset | null>> = [];

        for (const match of blocks) {
          const body = match[1];
          const familyMatch = body.match(/font-family:\s*['"]?([^;'"]+)['"]?/i);
          const weightMatch = body.match(/font-weight:\s*(\d+)/i);
          const styleMatch = body.match(/font-style:\s*([a-z]+)/i);
          const rangeMatch = body.match(/unicode-range:\s*([^;]+)/i);
          const urlMatch = body.match(/url\((https:\/\/[^)]+\.woff2)\)/i);

          if (!familyMatch || !urlMatch) continue;
          const family = familyMatch[1].trim();
          const weight = weightMatch ? weightMatch[1] : '400';
          const style = styleMatch ? styleMatch[1] : 'normal';
          const unicodeRange = rangeMatch ? rangeMatch[1].trim() : undefined;
          const fontUrl = urlMatch[1];

          jobs.push(
            (async () => {
              try {
                const fc = new AbortController();
                const ft = setTimeout(() => fc.abort(), 5000);
                const fontRes = await fetch(fontUrl, { signal: fc.signal });
                clearTimeout(ft);
                if (!fontRes.ok) return null;
                const buffer = await fontRes.arrayBuffer();
                return { family, weight, style, unicodeRange, buffer };
              } catch {
                return null;
              }
            })()
          );

          if (jobs.length >= 64) break;
        }

        const settled = await Promise.all(jobs);
        return settled.filter((item): item is PreloadedFontAsset => item !== null);
      } catch {
        return [];
      }
    })();
  }

  return cachedFontPromise;
}
