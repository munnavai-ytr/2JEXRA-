export interface CodeValidationResult {
  valid: boolean;
  code: string;
  errors: string[];
  warnings: string[];
}

const MAX_VIDEO_CODE_LENGTH = 180_000;
const MIN_VIDEO_CODE_LENGTH = 30;

const FORBIDDEN_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\bwindow\b/, reason: 'Access to "window" is forbidden in video rendering code.' },
  { re: /\bdocument\b/, reason: 'Access to "document" is forbidden in video rendering code.' },
  { re: /\bglobalThis\b/, reason: 'Access to "globalThis" is forbidden in video rendering code.' },
  { re: /\bself\b/, reason: 'Access to "self" is forbidden in video rendering code.' },
  { re: /\bparent\b/, reason: 'Access to "parent" is forbidden in video rendering code.' },
  { re: /\btop\b/, reason: 'Access to "top" is forbidden in video rendering code.' },
  { re: /\bframes\b/, reason: 'Access to "frames" is forbidden in video rendering code.' },
  { re: /\bopener\b/, reason: 'Access to "opener" is forbidden in video rendering code.' },
  { re: /\blocation\b/, reason: 'Access to "location" is forbidden in video rendering code.' },
  { re: /\bhistory\b/, reason: 'Access to "history" is forbidden in video rendering code.' },
  { re: /\bnavigator\b/, reason: 'Access to "navigator" is forbidden in video rendering code.' },
  { re: /\blocalStorage\b/, reason: 'Access to "localStorage" is forbidden.' },
  { re: /\bsessionStorage\b/, reason: 'Access to "sessionStorage" is forbidden.' },
  { re: /\bindexedDB\b/, reason: 'Access to "indexedDB" is forbidden.' },
  { re: /\bcaches\b/, reason: 'Access to "caches" is forbidden.' },
  { re: /\bcookie\b/, reason: 'Access to cookies is forbidden.' },
  { re: /\bfetch\s*\(/, reason: 'Network requests via fetch() are forbidden.' },
  { re: /\bfetch\b/, reason: 'Reference to "fetch" is forbidden.' },
  { re: /\bXMLHttpRequest\b/, reason: 'Network requests via XMLHttpRequest are forbidden.' },
  { re: /\bWebSocket\b/, reason: 'Network connections via WebSocket are forbidden.' },
  { re: /\bEventSource\b/, reason: 'Network streams via EventSource are forbidden.' },
  { re: /\bsendBeacon\b/, reason: 'Network requests via sendBeacon are forbidden.' },
  { re: /\bimportScripts\b/, reason: 'Dynamic script loading via importScripts is forbidden.' },
  { re: /\bWorker\b/, reason: 'Spawning nested Workers is forbidden.' },
  { re: /\bSharedWorker\b/, reason: 'Spawning SharedWorker is forbidden.' },
  { re: /\bServiceWorker\b/, reason: 'Accessing ServiceWorker is forbidden.' },
  { re: /\beval\b/, reason: 'Dynamic evaluation via eval is forbidden.' },
  { re: /\bFunction\b/, reason: 'Dynamic code generation via Function constructor is forbidden.' },
  { re: /\bAsyncFunction\b/, reason: 'AsyncFunction constructor is forbidden.' },
  { re: /\bGeneratorFunction\b/, reason: 'GeneratorFunction constructor is forbidden.' },
  { re: /\bProxy\b/, reason: 'Proxy traps are forbidden.' },
  { re: /\bReflect\b/, reason: 'Reflect API is forbidden.' },
  { re: /\bWebAssembly\b/, reason: 'WebAssembly is forbidden.' },
  { re: /\bpostMessage\b/, reason: 'Messaging via postMessage is forbidden.' },
  { re: /\bBroadcastChannel\b/, reason: 'BroadcastChannel is forbidden.' },
  { re: /\bMessageChannel\b/, reason: 'MessageChannel is forbidden.' },
  { re: /\bSubtleCrypto\b|\bcrypto\b/, reason: 'Crypto APIs are forbidden in rendering code.' },
  { re: /\bprocess\b/, reason: 'Access to Node "process" is forbidden.' },
  { re: /\brequire\s*\(/, reason: 'CommonJS require() is forbidden.' },
  { re: /\bmodule\s*\.\s*exports\b|\bexports\b/, reason: 'Module exports mutation is forbidden.' },
  { re: /\bimport\s*\(/, reason: 'Dynamic import() is forbidden.' },
  { re: /^\s*import\s+/m, reason: 'ES static import statements are not allowed; use helpers `h`.' },
  { re: /__proto__/, reason: 'Prototype mutation via __proto__ is forbidden.' },
  { re: /\.\s*constructor\b|\[\s*['"`]constructor['"`]\s*\]/, reason: 'Constructor property escape is forbidden.' },
  { re: /\bwhile\s*\(\s*(?:true|1)\s*\)/, reason: 'Unbounded while(true) loops are forbidden.' },
  { re: /\bfor\s*\(\s*;\s*;\s*\)/, reason: 'Unbounded for(;;) loops are forbidden.' },
  { re: /\bsetTimeout\b|\bsetInterval\b/, reason: 'Timers (setTimeout/setInterval) are forbidden in deterministic frame code.' },
  { re: /\brequestAnimationFrame\b/, reason: 'requestAnimationFrame is forbidden; renderFrame(ctx, state, h) is called per frame.' },
  { re: /\bImage\s*\(|\bAudio\s*\(/, reason: 'Constructing Image() or Audio() is forbidden; use approved assets in state.assets.' },
  { re: /\bnew\s+OffscreenCanvas\b/, reason: 'Creating nested OffscreenCanvas instances manually is discouraged/disallowed.' },
];

/**
 * Strips JavaScript comments & string literal contents for identifier scanning,
 * while also verifying string literals, template literals, and brackets balance cleanly.
 */
function inspectSyntaxAndStripLiterals(code: string): {
  strippedCode: string;
  syntaxErrors: string[];
} {
  const syntaxErrors: string[] = [];
  const out: string[] = [];
  const stack: Array<{ ch: string; line: number }> = [];

  let i = 0;
  let line = 1;
  const n = code.length;

  const pushBracket = (ch: string) => {
    stack.push({ ch, line });
  };
  const popBracket = (expected: string, closing: string) => {
    const top = stack.pop();
    if (!top) {
      syntaxErrors.push(`Unexpected '${closing}' at line ${line}.`);
    } else if (top.ch !== expected) {
      syntaxErrors.push(
        `Mismatched '${closing}' at line ${line} (expected closing for '${top.ch}' from line ${top.line}).`
      );
    }
  };

  while (i < n) {
    const ch = code[i];
    const next = i + 1 < n ? code[i + 1] : '';

    if (ch === '\n') {
      line += 1;
      out.push('\n');
      i += 1;
      continue;
    }

    // Single-line comment
    if (ch === '/' && next === '/') {
      out.push(' ');
      i += 2;
      while (i < n && code[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // Multi-line comment
    if (ch === '/' && next === '*') {
      const startLine = line;
      out.push(' ');
      i += 2;
      let closed = false;
      while (i < n) {
        if (code[i] === '\n') line += 1;
        if (code[i] === '*' && i + 1 < n && code[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        syntaxErrors.push(`Unterminated block comment starting at line ${startLine}.`);
      }
      continue;
    }

    // Single or double quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const startLine = line;
      out.push('""');
      i += 1;
      let closed = false;
      while (i < n) {
        const c = code[i];
        if (c === '\\') {
          if (i + 1 < n && code[i + 1] === '\n') line += 1;
          i += 2;
          continue;
        }
        if (c === '\n' || c === '\r') {
          break;
        }
        if (c === quote) {
          closed = true;
          i += 1;
          break;
        }
        i += 1;
      }
      if (!closed) {
        syntaxErrors.push(`Unterminated string literal at line ${startLine}.`);
      }
      continue;
    }

    // Template literal (scan recursively for ${...})
    if (ch === '`') {
      const startLine = line;
      out.push('""');
      i += 1;
      let closed = false;
      let tmplDepth = 0;
      while (i < n) {
        const c = code[i];
        if (c === '\\') {
          if (i + 1 < n && code[i + 1] === '\n') line += 1;
          i += 2;
          continue;
        }
        if (c === '\n') line += 1;
        if (tmplDepth === 0 && c === '`') {
          closed = true;
          i += 1;
          break;
        }
        if (tmplDepth === 0 && c === '$' && i + 1 < n && code[i + 1] === '{') {
          tmplDepth = 1;
          out.push(' ');
          i += 2;
          continue;
        }
        if (tmplDepth > 0) {
          if (c === '{') tmplDepth += 1;
          else if (c === '}') tmplDepth -= 1;
          out.push(c);
          i += 1;
          continue;
        }
        i += 1;
      }
      if (!closed) {
        syntaxErrors.push(`Unterminated template literal starting at line ${startLine}.`);
      }
      continue;
    }

    // Track brackets outside comments & strings
    if (ch === '(' || ch === '{' || ch === '[') {
      pushBracket(ch);
    } else if (ch === ')') {
      popBracket('(', ')');
    } else if (ch === '}') {
      popBracket('{', '}');
    } else if (ch === ']') {
      popBracket('[', ']');
    }

    out.push(ch);
    i += 1;
  }

  for (const unclosed of stack) {
    syntaxErrors.push(`Unclosed '${unclosed.ch}' opened at line ${unclosed.line}.`);
  }

  return {
    strippedCode: out.join(''),
    syntaxErrors,
  };
}

export function extractExecutableVideoCode(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';

  // Check if fenced in ```js or ```javascript or generic ```
  const fenceMatch = trimmed.match(/```(?:javascript|js)?\s*\n([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    return fenceMatch[1].trim();
  }

  // Strip leading/trailing fences if unclosed at end
  return trimmed
    .replace(/^```(?:javascript|js)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

export function validateGeneratedVideoCode(rawCode: string): CodeValidationResult {
  const code = extractExecutableVideoCode(rawCode);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!code || code.length < MIN_VIDEO_CODE_LENGTH) {
    errors.push('Generated video code is empty or too short.');
    return { valid: false, code, errors, warnings };
  }

  if (code.length > MAX_VIDEO_CODE_LENGTH) {
    errors.push(`Generated video code exceeds max length (${code.length} > ${MAX_VIDEO_CODE_LENGTH}).`);
  }

  const { strippedCode, syntaxErrors } = inspectSyntaxAndStripLiterals(code);
  errors.push(...syntaxErrors);

  // Security scan on non-string/non-comment code
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.re.test(strippedCode)) {
      errors.push(rule.reason);
    }
  }

  // Also scan unstripped code for bracket-property prototype/constructor escapes (e.g. ({})["constructor"])
  if (/\[\s*['"`](?:constructor|__proto__|prototype)['"`]\s*\]/.test(code)) {
    errors.push('Bracket property prototype/constructor escape is forbidden.');
  }

  // Also check raw string against dangerous obfuscation schemes
  if (/\bexport\s+(?:default\s+)?function\b/.test(strippedCode)) {
    warnings.push('Stripped top-level ES module export keyword automatically.');
  }

  // Verify renderFrame entry point exists
  const hasRenderFrameFn =
    /\bfunction\s+renderFrame\s*\(/.test(strippedCode) ||
    /\b(?:const|let|var)\s+renderFrame\s*=\s*(?:\(|function\b)/.test(strippedCode);

  if (!hasRenderFrameFn) {
    errors.push(
      'Generated code must define a `function renderFrame(ctx, state, h)` entry point.'
    );
  }

  // Normalize accidental `export function renderFrame` if present
  const normalizedCode = code
    .replace(/\bexport\s+default\s+function\s+renderFrame\b/g, 'function renderFrame')
    .replace(/\bexport\s+(?=function\b|const\b|let\b)/g, '');

  return {
    valid: errors.length === 0,
    code: normalizedCode,
    errors,
    warnings,
  };
}
