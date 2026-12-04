/**
 * Self-contained deterministic Canvas 2D helper toolkit injected into the isolated
 * rendering sandbox AND exported as pure TS helper builders for unit verification.
 *
 * ZERO external dependencies, ZERO network calls, ZERO DOM/Window references.
 */

export const SANDBOX_HELPERS_SOURCE = `
'use strict';
var __defaultFontFamily = 'Inter';

function clamp(v, min, max) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function invLerp(a, b, v) {
  if (a === b) return 0;
  return clamp((v - a) / (b - a), 0, 1);
}

function remap(v, inMin, inMax, outMin, outMax) {
  return lerp(outMin, outMax, invLerp(inMin, inMax, v));
}

function smoothstep(edge0, edge1, x) {
  var t = clamp((x - edge0) / (edge1 - edge0 || 1), 0, 1);
  return t * t * (3 - 2 * t);
}

function segment(t, start, end) {
  var dur = Math.max(0.0001, end - start);
  var active = t >= start && t <= end;
  var localT = clamp(t - start, 0, dur);
  var progress = clamp((t - start) / dur, 0, 1);
  return { active: active, localT: localT, duration: dur, progress: progress };
}

var ease = {
  linear: function (t) { return clamp(t, 0, 1); },
  inQuad: function (t) { var x = clamp(t, 0, 1); return x * x; },
  outQuad: function (t) { var x = clamp(t, 0, 1); return 1 - (1 - x) * (1 - x); },
  inOutQuad: function (t) {
    var x = clamp(t, 0, 1);
    return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  },
  outCubic: function (t) { var x = clamp(t, 0, 1); return 1 - Math.pow(1 - x, 3); },
  inOutCubic: function (t) {
    var x = clamp(t, 0, 1);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  },
  outQuart: function (t) { var x = clamp(t, 0, 1); return 1 - Math.pow(1 - x, 4); },
  outExpo: function (t) {
    var x = clamp(t, 0, 1);
    return x === 1 ? 1 : 1 - Math.pow(2, -10 * x);
  },
  outBack: function (t) {
    var x = clamp(t, 0, 1);
    var c1 = 1.70158;
    var c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  },
  spring: function (t) {
    var x = clamp(t, 0, 1);
    if (x === 0 || x === 1) return x;
    return 1 - Math.exp(-6.5 * x) * Math.cos(11 * x);
  }
};

function mulberry32(seed) {
  var a = (seed >>> 0) || 1;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rand(seed) {
  var s = typeof seed === 'number' ? Math.floor(seed * 2654435761) : 1337;
  var rng = mulberry32(s);
  return rng();
}

function hash2D(ix, iy) {
  var h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function noise2D(x, y) {
  var ix = Math.floor(x);
  var iy = Math.floor(y);
  var fx = x - ix;
  var fy = y - iy;
  var ux = fx * fx * (3 - 2 * fx);
  var uy = fy * fy * (3 - 2 * fy);
  var a = hash2D(ix, iy);
  var b = hash2D(ix + 1, iy);
  var c = hash2D(ix, iy + 1);
  var d = hash2D(ix + 1, iy + 1);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

var BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
function fmtNum(val, language) {
  var str = String(val);
  if (language === 'bn') {
    return str.replace(/\\d/g, function (d) { return BN_DIGITS[Number(d)] || d; });
  }
  return str;
}

function parseHexRgb(hex) {
  if (typeof hex !== 'string') return { r: 245, g: 196, b: 81 };
  var clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
  }
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return { r: 245, g: 196, b: 81 };
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16)
  };
}

function rgba(hexOrColor, alpha) {
  var a = clamp(alpha === undefined ? 1 : alpha, 0, 1);
  if (typeof hexOrColor === 'string' && !hexOrColor.trim().startsWith('#')) {
    return hexOrColor;
  }
  var rgb = parseHexRgb(hexOrColor);
  return 'rgba(' + rgb.r + ',' + rgb.g + ',' + rgb.b + ',' + a.toFixed(3) + ')';
}

function mixColor(hexA, hexB, t) {
  var k = clamp(t, 0, 1);
  var a = parseHexRgb(hexA);
  var b = parseHexRgb(hexB);
  var r = Math.round(lerp(a.r, b.r, k));
  var g = Math.round(lerp(a.g, b.g, k));
  var bl = Math.round(lerp(a.b, b.b, k));
  return 'rgb(' + r + ',' + g + ',' + bl + ')';
}

function roundRectPath(ctx, x, y, w, h, r) {
  var radius = Math.max(0, Math.min(r || 0, Math.min(Math.abs(w), Math.abs(h)) / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function fillRoundRect(ctx, x, y, w, h, r, fill, stroke, lineWidth) {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, r);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth || 2;
    ctx.stroke();
  }
  ctx.restore();
}

function gradientBg(ctx, w, h, colors, angleDeg) {
  var cols = Array.isArray(colors) && colors.length > 0 ? colors : ['#0A0C14', '#131828'];
  if (cols.length === 1) {
    ctx.fillStyle = cols[0];
    ctx.fillRect(0, 0, w, h);
    return;
  }
  var rad = ((angleDeg === undefined ? 135 : angleDeg) * Math.PI) / 180;
  var cx = w / 2;
  var cy = h / 2;
  var half = Math.hypot(w, h) / 2;
  var dx = Math.cos(rad) * half;
  var dy = Math.sin(rad) * half;
  var grad = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
  for (var i = 0; i < cols.length; i++) {
    grad.addColorStop(cols.length === 1 ? 0 : i / (cols.length - 1), cols[i]);
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}

function vignette(ctx, w, h, strength) {
  var s = clamp(strength === undefined ? 0.38 : strength, 0, 0.9);
  var grad = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.25, w * 0.5, h * 0.5, Math.hypot(w, h) * 0.58);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,' + s + ')');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}

function grid(ctx, w, h, step, color, alpha) {
  var st = Math.max(16, step || 48);
  ctx.save();
  ctx.strokeStyle = rgba(color || '#ffffff', alpha === undefined ? 0.08 : alpha);
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (var x = 0; x <= w; x += st) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, h);
  }
  for (var y = 0; y <= h; y += st) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(w, y + 0.5);
  }
  ctx.stroke();
  ctx.restore();
}

function fontStackForState(family) {
  var base = (family || 'Inter').trim();
  return '"' + base + '", "Noto Sans Bengali", "Hind Siliguri", "Inter", system-ui, -apple-system, sans-serif';
}

function font(sizePx, weight, family) {
  var px = Math.max(8, Math.round(sizePx || 24));
  var w = weight || 700;
  return w + ' ' + px + 'px ' + fontStackForState(family || __defaultFontFamily);
}

function wrapLines(ctx, text, maxWidth) {
  var safeText = String(text || '');
  if (!safeText) return [];
  var paragraphs = safeText.split(/\\r?\\n/);
  var lines = [];
  var maxW = Math.max(40, maxWidth || 400);
  for (var p = 0; p < paragraphs.length; p++) {
    var para = paragraphs[p].trim();
    if (!para) {
      lines.push('');
      continue;
    }
    var words = para.split(/\\s+/);
    var current = words[0] || '';
    for (var i = 1; i < words.length; i++) {
      var candidate = current + ' ' + words[i];
      if (ctx.measureText(candidate).width <= maxW) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function drawTextBlock(ctx, text, x, y, maxWidth, opts) {
  var o = opts || {};
  var size = Math.max(10, o.fontSize || 32);
  var weight = o.weight || 700;
  var lineHeight = (o.lineHeight || 1.25) * size;
  var align = o.align || 'center';
  var vAlign = o.vAlign || 'top';
  var color = o.color || '#F8FAFC';
  var family = o.family || __defaultFontFamily;
  var maxLines = o.maxLines || 12;

  ctx.save();
  ctx.font = font(size, weight, family);
  ctx.textAlign = align;
  ctx.textBaseline = 'top';
  ctx.fillStyle = color;
  if (o.shadow) {
    ctx.shadowColor = o.shadow;
    ctx.shadowBlur = o.shadowBlur || 14;
    ctx.shadowOffsetY = o.shadowY || 4;
  }

  var lines = wrapLines(ctx, text, maxWidth).slice(0, maxLines);
  var totalH = lines.length * lineHeight;
  var startY = vAlign === 'middle' ? y - totalH / 2 : vAlign === 'bottom' ? y - totalH : y;
  for (var i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], x, startY + i * lineHeight);
  }
  ctx.restore();
  return totalH;
}

function drawKineticWords(ctx, text, x, y, maxWidth, progress, opts) {
  var o = opts || {};
  var words = String(text || '').trim().split(/\\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  var visibleCount = Math.max(1, Math.ceil(clamp(progress, 0, 1) * words.length));
  var shown = words.slice(0, visibleCount).join(' ');
  return drawTextBlock(ctx, shown, x, y, maxWidth, o);
}

function createHelpers(defaultFontFamily, assetsMap) {
  __defaultFontFamily = defaultFontFamily || 'Inter';
  return {
    clamp: clamp,
    lerp: lerp,
    invLerp: invLerp,
    remap: remap,
    smoothstep: smoothstep,
    segment: segment,
    ease: ease,
    mulberry32: mulberry32,
    rand: rand,
    noise2D: noise2D,
    fmtNum: fmtNum,
    rgba: rgba,
    mixColor: mixColor,
    roundRectPath: roundRectPath,
    fillRoundRect: fillRoundRect,
    gradientBg: gradientBg,
    vignette: vignette,
    grid: grid,
    font: function (sizePx, weight, family) {
      return font(sizePx, weight, family || defaultFontFamily);
    },
    wrapLines: wrapLines,
    drawTextBlock: drawTextBlock,
    drawKineticWords: drawKineticWords,
    drawAssetCover: function (ctx, assetId, x, y, w, h, radius) {
      var img = assetsMap && assetsMap[assetId];
      if (!img) return false;
      var iw = img.width || 1;
      var ih = img.height || 1;
      var scale = Math.max(w / iw, h / ih);
      var dw = iw * scale;
      var dh = ih * scale;
      var dx = x + (w - dw) / 2;
      var dy = y + (h - dh) / 2;
      ctx.save();
      if (radius) {
        roundRectPath(ctx, x, y, w, h, radius);
        ctx.clip();
      } else {
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
      }
      ctx.drawImage(img, dx, dy, dw, dh);
      ctx.restore();
      return true;
    },
    drawAssetContain: function (ctx, assetId, x, y, w, h, radius) {
      var img = assetsMap && assetsMap[assetId];
      if (!img) return false;
      var iw = img.width || 1;
      var ih = img.height || 1;
      var scale = Math.min(w / iw, h / ih);
      var dw = iw * scale;
      var dh = ih * scale;
      var dx = x + (w - dw) / 2;
      var dy = y + (h - dh) / 2;
      ctx.save();
      if (radius) {
        roundRectPath(ctx, x, y, w, h, radius);
        ctx.clip();
      }
      ctx.drawImage(img, dx, dy, dw, dh);
      ctx.restore();
      return true;
    }
  };
}
`;
