// CSS values for the native style engine: var() substitution, lengths in pixels, calc() and
// friends, and colors converted to what React Native draws (rgba()). Colors take every syntax a
// component's stylesheet writes: hex, rgb(), hsl(), hwb(), oklch(), oklab(), lab(), lch(),
// color-mix() and the named colors.

// ---- var() -----------------------------------------------------------------------------------

/** Replace every var(--name, fallback) in `value` with the custom property's value. */
export function substituteVars(value, custom, depth = 0) {
  // env(safe-area-inset-bottom) and the like: the app keeps its pages clear of the phone's own
  // bars, so there's nothing left to inset.
  if (value.includes('env(')) value = value.replace(/env\(\s*[\w-]+(?:\s+\d+)*\s*(?:,((?:[^()]|\([^()]*\))*))?\)/g, '0px');
  if (!value.includes('var(') || depth > 20) return value;
  let out = '';
  let i = 0;
  while (i < value.length) {
    const at = value.indexOf('var(', i);
    if (at === -1) { out += value.slice(i); break; }
    out += value.slice(i, at);
    const end = matchingParen(value, at + 3);
    const inner = value.slice(at + 4, end);
    const comma = topLevelComma(inner);
    const name = (comma === -1 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma === -1 ? null : inner.slice(comma + 1).trim();
    const found = custom.get(name);
    if (found !== undefined && found !== '' && found !== 'initial') out += substituteVars(found, custom, depth + 1);
    else if (fallback !== null) out += substituteVars(fallback, custom, depth + 1);
    else return null; // invalid at computed-value time
    i = end + 1;
  }
  return out;
}

export function matchingParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') { depth--; if (depth === 0) return i; }
  }
  return text.length;
}

function topLevelComma(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) return i;
  }
  return -1;
}

/** Split a value on top-level whitespace (or `sep`), keeping functions whole. */
export function splitValue(value, sep = ' ') {
  const out = [];
  let depth = 0;
  let current = '';
  for (const c of value) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (depth === 0 && (sep === ' ' ? /\s/.test(c) : c === sep)) {
      if (current.trim()) out.push(current.trim());
      current = '';
    } else current += c;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

// ---- lengths ---------------------------------------------------------------------------------------

/**
 * A length in pixels, or a percentage string, or null. `context` has `fontSize` (for em),
 * `rootFontSize` (rem), `width`/`height` (the viewport) and `percentOf` (a number to resolve %
 * against, or undefined to keep it as a percentage).
 */
export function length(value, context) {
  if (value == null) return null;
  const v = String(value).trim().toLowerCase();
  if (v === '0') return 0;
  if (v === 'auto') return 'auto';
  const m = /^(-?[\d.]+(?:e-?\d+)?)(px|rem|em|%|vw|vh|vmin|vmax|dvh|svh|lvh|dvw|svw|lvw|ch|ex|lh|pt|pc|in|cm|mm|q)?$/.exec(v);
  if (m) {
    const n = Number(m[1]);
    switch (m[2]) {
      case undefined: return n === 0 ? 0 : null;
      case 'px': return n;
      case 'rem': return n * (context.rootFontSize ?? 16);
      case 'em': return n * (context.fontSize ?? 16);
      case 'ch': return n * (context.fontSize ?? 16) * 0.5625; // (a "0" in the phone's own font)
      case 'ex': return n * (context.fontSize ?? 16) * 0.5;
      case 'lh': return n * (context.fontSize ?? 16) * 1.2;
      case '%': return context.percentOf !== undefined ? (n / 100) * context.percentOf : `${n}%`;
      case 'vw': case 'dvw': case 'svw': case 'lvw': return (n / 100) * (context.width ?? 390);
      case 'vh': case 'dvh': case 'svh': case 'lvh': return (n / 100) * (context.height ?? 844);
      case 'vmin': return (n / 100) * Math.min(context.width ?? 390, context.height ?? 844);
      case 'vmax': return (n / 100) * Math.max(context.width ?? 390, context.height ?? 844);
      case 'pt': return n * (4 / 3);
      case 'pc': return n * 16;
      case 'in': return n * 96;
      case 'cm': return n * 96 / 2.54;
      case 'mm': return n * 96 / 25.4;
      case 'q': return n * 96 / 101.6;
      default: return null;
    }
  }
  if (/^(calc|min|max|clamp)\(/.test(v)) return math(v, context);
  return null;
}

// calc(), min(), max() and clamp() over lengths, numbers and percentages (a percentage only when
// there's something to resolve it against, or when it stands alone).
function math(text, context) {
  try {
    const result = new MathParser(text, context).expression();
    if (result.unit === '%' && context.percentOf === undefined) return `${round(result.value)}%`;
    if (result.unit === '%') return (result.value / 100) * context.percentOf;
    return round(result.value);
  } catch {
    return null;
  }
}

const round = (n) => Math.round(n * 1000) / 1000;

class MathParser {
  constructor(text, context) {
    this.tokens = text.match(/-?[\d.]+(?:e-?\d+)?[a-z%]*|[a-z-]+\(|[()+\-*/,]|\s+/gi).filter((t) => !/^\s+$/.test(t));
    this.at = 0;
    this.context = context;
  }
  next() { return this.tokens[this.at++]; }
  peek() { return this.tokens[this.at]; }
  expression() {
    let left = this.term();
    while (this.peek() === '+' || this.peek() === '-') {
      const op = this.next();
      const right = this.term();
      left = combine(left, right, op);
    }
    return left;
  }
  term() {
    let left = this.factor();
    while (this.peek() === '*' || this.peek() === '/') {
      const op = this.next();
      const right = this.factor();
      if (op === '*') left = left.unit === '' ? { value: left.value * right.value, unit: right.unit } : { value: left.value * right.value, unit: left.unit };
      else left = { value: left.value / right.value, unit: left.unit };
    }
    return left;
  }
  factor() {
    const token = this.next();
    if (token === '(' ) { const inner = this.expression(); this.next(); return inner; }
    if (token === 'calc(') { const inner = this.expression(); this.next(); return inner; }
    if (token === 'min(' || token === 'max(' || token === 'clamp(') {
      const args = [this.expression()];
      while (this.peek() === ',') { this.next(); args.push(this.expression()); }
      this.next();
      const values = args.map((a) => a.value);
      const unit = args.find((a) => a.unit)?.unit ?? '';
      if (token === 'min(') return { value: Math.min(...values), unit };
      if (token === 'max(') return { value: Math.max(...values), unit };
      return { value: Math.min(Math.max(values[0], values[1]), values[2]), unit };
    }
    if (token === '-') { const inner = this.factor(); return { value: -inner.value, unit: inner.unit }; }
    const m = /^(-?[\d.]+(?:e-?\d+)?)([a-z%]*)$/i.exec(token ?? '');
    if (!m) throw new Error('not a number');
    const n = Number(m[1]);
    if (m[2] === '') return { value: n, unit: '' };
    if (m[2] === '%') {
      if (this.context.percentOf !== undefined) return { value: (n / 100) * this.context.percentOf, unit: 'px' };
      return { value: n, unit: '%' };
    }
    const px = length(token, this.context);
    if (typeof px !== 'number') throw new Error('not a length');
    return { value: px, unit: 'px' };
  }
}

function combine(left, right, op) {
  // A percentage mixed with a length can't be resolved without a box: keep the length part.
  if (left.unit === '%' && right.unit === 'px') return right;
  if (left.unit === 'px' && right.unit === '%') return left;
  return { value: op === '+' ? left.value + right.value : left.value - right.value, unit: left.unit || right.unit };
}

// ---- colors ---------------------------------------------------------------------------------------------

const NAMED = {
  transparent: [0, 0, 0, 0], black: [0, 0, 0, 1], white: [255, 255, 255, 1], red: [255, 0, 0, 1], green: [0, 128, 0, 1],
  blue: [0, 0, 255, 1], yellow: [255, 255, 0, 1], orange: [255, 165, 0, 1], purple: [128, 0, 128, 1], gray: [128, 128, 128, 1],
  grey: [128, 128, 128, 1], silver: [192, 192, 192, 1], maroon: [128, 0, 0, 1], olive: [128, 128, 0, 1], lime: [0, 255, 0, 1],
  aqua: [0, 255, 255, 1], cyan: [0, 255, 255, 1], teal: [0, 128, 128, 1], navy: [0, 0, 128, 1], fuchsia: [255, 0, 255, 1],
  magenta: [255, 0, 255, 1], pink: [255, 192, 203, 1], brown: [165, 42, 42, 1], gold: [255, 215, 0, 1], indigo: [75, 0, 130, 1],
  violet: [238, 130, 238, 1], crimson: [220, 20, 60, 1], coral: [255, 127, 80, 1], salmon: [250, 128, 114, 1], tomato: [255, 99, 71, 1],
  khaki: [240, 230, 140, 1], beige: [245, 245, 220, 1], ivory: [255, 255, 240, 1], lavender: [230, 230, 250, 1], tan: [210, 180, 140, 1],
  chocolate: [210, 105, 30, 1], firebrick: [178, 34, 34, 1], darkred: [139, 0, 0, 1], darkgreen: [0, 100, 0, 1], darkblue: [0, 0, 139, 1],
  darkgray: [169, 169, 169, 1], darkgrey: [169, 169, 169, 1], lightgray: [211, 211, 211, 1], lightgrey: [211, 211, 211, 1],
  dimgray: [105, 105, 105, 1], dimgrey: [105, 105, 105, 1], gainsboro: [220, 220, 220, 1], whitesmoke: [245, 245, 245, 1],
  slategray: [112, 128, 144, 1], slategrey: [112, 128, 144, 1], lightblue: [173, 216, 230, 1], skyblue: [135, 206, 235, 1],
  steelblue: [70, 130, 180, 1], royalblue: [65, 105, 225, 1], dodgerblue: [30, 144, 255, 1], deepskyblue: [0, 191, 255, 1],
  midnightblue: [25, 25, 112, 1], seagreen: [46, 139, 87, 1], forestgreen: [34, 139, 34, 1], limegreen: [50, 205, 50, 1],
  lightgreen: [144, 238, 144, 1], olivedrab: [107, 142, 35, 1], goldenrod: [218, 165, 32, 1], darkorange: [255, 140, 0, 1],
  orangered: [255, 69, 0, 1], hotpink: [255, 105, 180, 1], deeppink: [255, 20, 147, 1], plum: [221, 160, 221, 1],
  orchid: [218, 112, 214, 1], turquoise: [64, 224, 208, 1], wheat: [245, 222, 179, 1], linen: [250, 240, 230, 1],
  snow: [255, 250, 250, 1], honeydew: [240, 255, 240, 1], mintcream: [245, 255, 250, 1], aliceblue: [240, 248, 255, 1],
  ghostwhite: [248, 248, 255, 1], seashell: [255, 245, 238, 1], cornsilk: [255, 248, 220, 1], lemonchiffon: [255, 250, 205, 1],
  rebeccapurple: [102, 51, 153, 1], canvas: [255, 255, 255, 1], canvastext: [0, 0, 0, 1], buttonface: [240, 240, 240, 1],
  buttontext: [0, 0, 0, 1], field: [255, 255, 255, 1], fieldtext: [0, 0, 0, 1], graytext: [109, 109, 109, 1],
  highlight: [0, 120, 215, 1], highlighttext: [255, 255, 255, 1], linktext: [0, 0, 238, 1], accentcolor: [0, 102, 204, 1],
  accentcolortext: [255, 255, 255, 1], mark: [255, 255, 0, 1], marktext: [0, 0, 0, 1],
};

/** Parse a color into [r, g, b, a] (0–255, alpha 0–1), or null. `current` is currentColor. */
export function parseColor(value, current = [0, 0, 0, 1]) {
  if (value == null) return null;
  const v = String(value).trim().toLowerCase();
  if (v === 'currentcolor') return current;
  if (NAMED[v]) return NAMED[v];
  if (v[0] === '#') return hex(v.slice(1));
  const m = /^([a-z-]+)\((.*)\)$/s.exec(v);
  if (!m) return null;
  const [, fn, body] = m;
  if (fn === 'color-mix') return colorMix(body, current);
  if (fn === 'light-dark') return parseColor(splitValue(body, ',')[0], current);
  if (fn === 'color') return colorFunction(body, current);
  const { channels, alpha, from } = channelsOf(body, current);
  if (from) return relativeColor(fn, from, channels, alpha, current);
  if (channels.length < 3) return null;
  let rgb;
  switch (fn) {
    case 'rgb': case 'rgba': rgb = channels.map((c, i) => clamp255(numberOrPercent(c, 255))); break;
    case 'hsl': case 'hsla': rgb = hslToRgb(hue(channels[0]), numberOrPercent(channels[1], 100) / 100, numberOrPercent(channels[2], 100) / 100); break;
    case 'hwb': rgb = hwbToRgb(hue(channels[0]), numberOrPercent(channels[1], 100) / 100, numberOrPercent(channels[2], 100) / 100); break;
    case 'oklch': rgb = oklabToRgb(numberOrPercent(channels[0], 1), ...polar(numberOrPercent(channels[1], 0.4), hue(channels[2]))); break;
    case 'oklab': rgb = oklabToRgb(numberOrPercent(channels[0], 1), numberOrPercent(channels[1], 0.4), numberOrPercent(channels[2], 0.4)); break;
    case 'lab': rgb = labToRgb(numberOrPercent(channels[0], 100), numberOrPercent(channels[1], 125), numberOrPercent(channels[2], 125)); break;
    case 'lch': rgb = labToRgb(numberOrPercent(channels[0], 100), ...polar(numberOrPercent(channels[1], 150), hue(channels[2]))); break;
    default: return null;
  }
  return [...rgb.map(clamp255), alpha];
}

function channelsOf(body, current) {
  let text = body.trim();
  let from = null;
  const fm = /^from\s+(.+?)\s+((?:[\w.%-]+|calc\([^)]*\))\s+(?:[\w.%-]+|calc\([^)]*\))\s+(?:[\w.%-]+|calc\([^)]*\))(?:\s*\/\s*.+)?)$/s.exec(text);
  if (fm) { from = parseColor(fm[1], current); text = fm[2]; }
  let alpha = 1;
  let parts;
  if (text.includes('/')) {
    const [main, a] = text.split('/');
    parts = splitValue(main.replace(/,/g, ' '));
    alpha = a.trim() === 'none' ? 0 : numberOrPercent(a.trim(), 1);
  } else {
    parts = splitValue(text.replace(/,/g, ' '));
    if (parts.length === 4) alpha = numberOrPercent(parts.pop(), 1);
  }
  return { channels: parts, alpha: Math.max(0, Math.min(1, alpha)), from };
}

function relativeColor(fn, from, channels, alpha, current) {
  // `rgb(from x r g b / 50%)`: keep the channels named as themselves; enough for alpha changes.
  const [r, g, b, a] = from;
  if (fn === 'rgb' || fn === 'rgba') {
    const pick = (c, name, value) => (c === name ? value : clamp255(numberOrPercent(c, 255)));
    return [pick(channels[0], 'r', r), pick(channels[1], 'g', g), pick(channels[2], 'b', b), alpha === 1 && channels.length < 4 ? a : alpha];
  }
  return [r, g, b, alpha];
}

function colorFunction(body, current) {
  const parts = splitValue(body.split('/')[0]);
  const alpha = body.includes('/') ? numberOrPercent(body.split('/')[1].trim(), 1) : 1;
  const [space, ...c] = parts;
  const n = c.map((x) => numberOrPercent(x, 1));
  if (space === 'srgb') return [...n.map((x) => clamp255(x * 255)), alpha];
  if (space === 'srgb-linear') return [...n.map((x) => clamp255(gammaEncode(x) * 255)), alpha];
  if (space === 'display-p3') return [...n.map((x) => clamp255(x * 255)), alpha];
  return null;
}

function hex(h) {
  if (!/^[0-9a-f]+$/.test(h)) return null;
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
  if (h.length !== 6 && h.length !== 8) return null;
  const n = (i) => parseInt(h.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), h.length === 8 ? Math.round((n(6) / 255) * 1000) / 1000 : 1];
}

function numberOrPercent(text, scale) {
  const t = String(text).trim();
  if (t === 'none') return 0;
  if (t.endsWith('%')) return (parseFloat(t) / 100) * scale;
  return parseFloat(t);
}
function hue(text) {
  const t = String(text).trim();
  if (t === 'none') return 0;
  const n = parseFloat(t);
  if (t.endsWith('turn')) return n * 360;
  if (t.endsWith('rad')) return (n * 180) / Math.PI;
  if (t.endsWith('grad')) return n * 0.9;
  return n;
}
const clamp255 = (n) => Math.max(0, Math.min(255, Math.round(n)));
const polar = (c, h) => [c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];

function hslToRgb(h, s, l) {
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

function hwbToRgb(h, w, b) {
  if (w + b >= 1) { const g = (w / (w + b)) * 255; return [g, g, g]; }
  return hslToRgb(h, 1, 0.5).map((c) => (c / 255) * (1 - w - b) * 255 + w * 255);
}

const gammaEncode = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
const gammaDecode = (x) => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4));

function oklabToRgb(L, a, b) {
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return [r, g, bl].map((x) => gammaEncode(Math.max(0, Math.min(1, x))) * 255);
}

function rgbToOklab([r, g, b]) {
  const [lr, lg, lb] = [r, g, b].map((x) => gammaDecode(x / 255));
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function labToRgb(L, a, b) {
  // CIE Lab (D50) → XYZ → linear sRGB (D65, Bradford-adapted).
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const e = 216 / 24389;
  const k = 24389 / 27;
  const xr = fx ** 3 > e ? fx ** 3 : (116 * fx - 16) / k;
  const yr = L > k * e ? fy ** 3 : L / k;
  const zr = fz ** 3 > e ? fz ** 3 : (116 * fz - 16) / k;
  const [X, Y, Z] = [xr * 0.96422, yr, zr * 0.82521];
  const r = 3.1338561 * X - 1.6168667 * Y - 0.4906146 * Z;
  const g = -0.9787684 * X + 1.9161415 * Y + 0.033454 * Z;
  const bl = 0.0719453 * X - 0.2289914 * Y + 1.4052427 * Z;
  return [r, g, bl].map((x) => gammaEncode(Math.max(0, Math.min(1, x))) * 255);
}

function colorMix(body, current) {
  const parts = splitValue(body, ',');
  if (parts.length < 3) return null;
  const space = parts[0].replace(/^in\s+/, '').trim().split(/\s+/)[0];
  const parse = (text) => {
    const m = /^(.*?)(?:\s+([\d.]+)%)?$/s.exec(text.trim());
    const pm = /^([\d.]+)%\s+(.*)$/s.exec(text.trim());
    if (pm) return { color: parseColor(pm[2], current), p: Number(pm[1]) / 100 };
    return { color: parseColor(m[1], current), p: m[2] === undefined ? null : Number(m[2]) / 100 };
  };
  const one = parse(parts[1]);
  const two = parse(parts[2]);
  if (!one.color || !two.color) return null;
  let p1 = one.p;
  let p2 = two.p;
  if (p1 === null && p2 === null) { p1 = 0.5; p2 = 0.5; }
  else if (p1 === null) p1 = 1 - p2;
  else if (p2 === null) p2 = 1 - p1;
  const sum = p1 + p2;
  if (sum === 0) return null;
  const scale = Math.min(sum, 1);
  const w1 = p1 / sum;
  const w2 = p2 / sum;
  // Premultiplied interpolation of the channels in the mixing space.
  const a1 = one.color[3];
  const a2 = two.color[3];
  const alpha = (a1 * w1 + a2 * w2);
  const mixChannels = (c1, c2) => c1.map((c, i) => (alpha === 0 ? 0 : (c * a1 * w1 + c2[i] * a2 * w2) / alpha));
  let rgb;
  if (space === 'srgb' || space === 'srgb-linear') {
    rgb = mixChannels(one.color.slice(0, 3), two.color.slice(0, 3));
  } else if (space === 'oklch' || space === 'lch' || space === 'hsl') {
    // Polar: mix lightness and chroma, and hue the short way round (in oklch's terms).
    const toLch = (c) => { const [L, a, b] = rgbToOklab(c); return [L, Math.hypot(a, b), (Math.atan2(b, a) * 180) / Math.PI]; };
    const [L1, C1, H1] = toLch(one.color);
    const [L2, C2, H2] = toLch(two.color);
    let h1 = C1 < 1e-4 ? H2 : H1;
    let h2 = C2 < 1e-4 ? H1 : H2;
    if (h2 - h1 > 180) h1 += 360; else if (h2 - h1 < -180) h2 += 360;
    const [L, C] = mixChannels([L1, C1], [L2, C2]);
    const H = h1 * w1 + h2 * w2;
    rgb = oklabToRgb(L, ...polar(C, H));
  } else {
    // oklab (and lab, xyz, … approximated in oklab).
    const [L, a, b] = mixChannels(rgbToOklab(one.color), rgbToOklab(two.color));
    rgb = oklabToRgb(L, a, b);
  }
  return [...rgb.map(clamp255), Math.round(alpha * scale * 1000) / 1000];
}

/** A color as React Native writes it. */
export function formatColor(rgba) {
  const [r, g, b, a] = rgba;
  return a >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Math.round(a * 1000) / 1000})`;
}

/** Whether a value is (or starts with) a color, for shorthands like `border` and `background`. */
export const looksLikeColor = (token) => parseColor(token) !== null;
