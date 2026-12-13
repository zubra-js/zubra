// <canvas> on a phone: the 2D context drawn by Skia (@shopify/react-native-skia's JS API, which
// the renderer hands over with `setCanvasBackend`). Each canvas is an offscreen Skia surface;
// the renderer draws a snapshot of it. `toBlob()` and `toDataURL()` encode it, and
// `createImageBitmap()` decodes a picked photo, so a page can shrink a photo before uploading it.
//
// Coordinates follow the web: a path's points are put through the transform in force when each
// is added (kept in device space here), and fills and strokes are drawn under the transform in
// force when they're asked for (so a scaled stroke is scaled).

import { parseColor } from '../style/values.js';

let Skia = null;
let readBytes = null; // (uri) => Promise<Uint8Array>: a picked file's bytes
let writeFile = null; // (bytes, type, name) => uri: bytes kept as a file to upload

/** The Skia JS API (`Skia` from @shopify/react-native-skia), and how to read and write files. */
export function setCanvasBackend(skia, files = {}) {
  Skia = skia;
  if (files.read) readBytes = files.read;
  if (files.write) writeFile = files.write;
}
export const canvasBackend = () => Skia;

const COLOR_RGBA = 4; // ColorType.RGBA_8888
const ALPHA_UNPREMUL = 3; // AlphaType.Unpremul
const FORMAT = { 'image/png': 4, 'image/jpeg': 3, 'image/webp': 6 };
const BLEND = {
  'source-over': 3, 'source-in': 5, 'source-out': 7, 'source-atop': 9, 'destination-over': 4, 'destination-in': 6,
  'destination-out': 8, 'destination-atop': 10, lighter: 12, copy: 1, xor: 11, multiply: 24, screen: 14, overlay: 15,
  darken: 16, lighten: 17, 'color-dodge': 18, 'color-burn': 19, 'hard-light': 20, 'soft-light': 21, difference: 22,
  exclusion: 23, hue: 25, saturation: 26, color: 27, luminosity: 28,
};

function skColor(value, fallback = [0, 0, 0, 1]) {
  const [r, g, b, a] = parseColor(String(value), fallback) ?? fallback;
  return Skia.Color(Float32Array.of(r / 255, g / 255, b / 255, a));
}

// ---- 2D affine matrices as [a, b, c, d, e, f] (the web's) ----------------------------------------

const IDENTITY = [1, 0, 0, 1, 0, 0];
const multiply = ([a1, b1, c1, d1, e1, f1], [a2, b2, c2, d2, e2, f2]) => [
  a1 * a2 + c1 * b2, b1 * a2 + d1 * b2, a1 * c2 + c1 * d2, b1 * c2 + d1 * d2, a1 * e2 + c1 * f2 + e1, b1 * e2 + d1 * f2 + f1,
];
function invert([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  if (!det) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}
const apply = ([a, b, c, d, e, f], x, y) => [a * x + c * y + e, b * x + d * y + f];
const toSkMatrix = ([a, b, c, d, e, f]) => [a, c, e, b, d, f, 0, 0, 1];

// ---- paths --------------------------------------------------------------------------------------

function newBuilder() {
  return Skia.PathBuilder ? Skia.PathBuilder.Make() : Skia.Path.Make();
}
const built = (builder) => (builder.build ? builder.build() : builder.copy());

/** A path as the web builds it: its points in device space, by the matrix it's handed. */
class PathRecorder {
  constructor() { this.reset(); }
  reset() { this.builder = newBuilder(); this.open = false; this.start = null; this.last = null; }
  ensure(x, y) { if (!this.open) this.moveTo(x, y); }
  moveTo(x, y) { this.builder.moveTo(x, y); this.open = true; this.start = [x, y]; this.last = [x, y]; }
  lineTo(x, y) { if (!this.open) return this.moveTo(x, y); this.builder.lineTo(x, y); this.last = [x, y]; }
  quadTo(cx, cy, x, y) { this.ensure(cx, cy); this.builder.quadTo(cx, cy, x, y); this.last = [x, y]; }
  cubicTo(c1x, c1y, c2x, c2y, x, y) { this.ensure(c1x, c1y); this.builder.cubicTo(c1x, c1y, c2x, c2y, x, y); this.last = [x, y]; }
  close() { if (!this.open) return; this.builder.close(); this.last = this.start; }
}

/** The web's path methods, for both the context and Path2D: points through `matrix()` as added. */
const pathMethods = {
  moveTo(x, y) { this._path.moveTo(...apply(this._matrix(), x, y)); },
  lineTo(x, y) { this._path.lineTo(...apply(this._matrix(), x, y)); },
  closePath() { this._path.close(); },
  quadraticCurveTo(cx, cy, x, y) { const m = this._matrix(); this._path.quadTo(...apply(m, cx, cy), ...apply(m, x, y)); },
  bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { const m = this._matrix(); this._path.cubicTo(...apply(m, c1x, c1y), ...apply(m, c2x, c2y), ...apply(m, x, y)); },
  rect(x, y, w, h) { this.moveTo(x, y); this.lineTo(x + w, y); this.lineTo(x + w, y + h); this.lineTo(x, y + h); this.closePath(); this.moveTo(x, y); },
  roundRect(x, y, w, h, radii = 0) {
    const r = Math.max(0, Math.min(Array.isArray(radii) ? Number(radii[0]?.x ?? radii[0] ?? 0) : Number(radii?.x ?? radii), Math.abs(w) / 2, Math.abs(h) / 2));
    this.moveTo(x + r, y);
    this.arcTo(x + w, y, x + w, y + h, r);
    this.arcTo(x + w, y + h, x, y + h, r);
    this.arcTo(x, y + h, x, y, r);
    this.arcTo(x, y, x + w, y, r);
    this.closePath();
    this.moveTo(x, y);
  },
  arc(x, y, r, start, end, ccw = false) { this.ellipse(x, y, r, r, 0, start, end, ccw); },
  ellipse(x, y, rx, ry, rotation, start, end, ccw = false) {
    // Sampled as cubic pieces of at most a quarter turn, each through the matrix (so it's right
    // under any transform).
    let sweep = end - start;
    const full = Math.PI * 2;
    if (!ccw && sweep < 0) sweep = (sweep % full) + full;
    if (ccw && sweep > 0) sweep = (sweep % full) - full;
    if (!ccw && end - start >= full) sweep = full;
    if (ccw && start - end >= full) sweep = -full;
    const pieces = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
    const step = sweep / pieces;
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const point = (t) => { const px = rx * Math.cos(t); const py = ry * Math.sin(t); return [x + px * cos - py * sin, y + px * sin + py * cos]; };
    const tangent = (t) => { const px = -rx * Math.sin(t); const py = ry * Math.cos(t); return [px * cos - py * sin, px * sin + py * cos]; };
    const [sx, sy] = point(start);
    if (this._path.open) this.lineTo(sx, sy); else this.moveTo(sx, sy);
    const k = (4 / 3) * Math.tan(step / 4);
    for (let i = 0; i < pieces; i++) {
      const a = start + i * step;
      const b = a + step;
      const [ax, ay] = point(a);
      const [bx, by] = point(b);
      const [tax, tay] = tangent(a);
      const [tbx, tby] = tangent(b);
      this.bezierCurveTo(ax + k * tax, ay + k * tay, bx - k * tbx, by - k * tby, bx, by);
    }
  },
  arcTo(x1, y1, x2, y2, r) {
    const m = this._matrix();
    const inverse = invert(m);
    if (!this._path.open) this.moveTo(x1, y1);
    const [x0, y0] = inverse ? apply(inverse, ...this._path.last) : this._path.last;
    const v1 = [x0 - x1, y0 - y1];
    const v2 = [x2 - x1, y2 - y1];
    const l1 = Math.hypot(...v1);
    const l2 = Math.hypot(...v2);
    const angle = Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / (l1 * l2 || 1))));
    if (!r || !l1 || !l2 || angle === 0 || angle === Math.PI) { this.lineTo(x1, y1); return; }
    const distance = r / Math.tan(angle / 2);
    const t1 = [x1 + (v1[0] / l1) * distance, y1 + (v1[1] / l1) * distance];
    const t2 = [x1 + (v2[0] / l2) * distance, y1 + (v2[1] / l2) * distance];
    const cross = v1[0] * v2[1] - v1[1] * v2[0];
    const normal = cross > 0 ? [-v1[1] / l1, v1[0] / l1] : [v1[1] / l1, -v1[0] / l1];
    const cx = t1[0] + normal[0] * r;
    const cy = t1[1] + normal[1] * r;
    this.lineTo(...t1);
    const a = Math.atan2(t1[1] - cy, t1[0] - cx);
    const b = Math.atan2(t2[1] - cy, t2[0] - cx);
    this.ellipse(cx, cy, r, r, 0, a, b, cross > 0);
  },
};

export class Path2D {
  constructor(from) {
    this._path = new PathRecorder();
    this._matrix = () => IDENTITY;
    if (from instanceof Path2D) this.addPath(from);
    else if (typeof from === 'string') {
      const parsed = Skia.Path.MakeFromSVGString(from);
      if (parsed) { this._path.builder = Skia.PathBuilder ? Skia.PathBuilder.MakeFromPath(parsed) : parsed; this._path.open = true; const p = parsed.getLastPt?.(); this._path.last = p ? [p.x, p.y] : [0, 0]; this._path.start = this._path.last; }
    }
  }
  addPath(other, transform) {
    const m = transform ? [transform.a ?? 1, transform.b ?? 0, transform.c ?? 0, transform.d ?? 1, transform.e ?? 0, transform.f ?? 0] : IDENTITY;
    this._path.builder.addPath(built(other._path.builder), Skia.Matrix(toSkMatrix(m)));
    this._path.open = true;
    this._path.last = other._path.last;
  }
}
Object.assign(Path2D.prototype, pathMethods);

// ---- gradients and patterns ---------------------------------------------------------------------

export class CanvasGradient {
  constructor(kind, args) { this._kind = kind; this._args = args; this._stops = []; }
  addColorStop(offset, color) {
    if (!(offset >= 0 && offset <= 1)) throw Object.assign(new Error('The offset is out of range.'), { name: 'IndexSizeError' });
    this._stops.push([Number(offset), color]);
  }
  _shader(matrix) {
    const stops = [...this._stops].sort((a, b) => a[0] - b[0]);
    if (!stops.length) return null;
    const colors = stops.map(([, c]) => skColor(c));
    const positions = stops.map(([o]) => o);
    const local = Skia.Matrix(toSkMatrix(matrix));
    const a = this._args;
    if (this._kind === 'linear') return Skia.Shader.MakeLinearGradient({ x: a[0], y: a[1] }, { x: a[2], y: a[3] }, colors, positions, 0, local);
    if (this._kind === 'radial') return Skia.Shader.MakeTwoPointConicalGradient({ x: a[0], y: a[1] }, a[2], { x: a[3], y: a[4] }, a[5], colors, positions, 0, local);
    return Skia.Shader.MakeSweepGradient?.(a[1], a[2], colors, positions, 0, local, 0, (a[0] * 180) / Math.PI, (a[0] * 180) / Math.PI + 360) ?? null;
  }
}

export class CanvasPattern {
  constructor(image, repetition) { this._image = image; this._repetition = repetition ?? 'repeat'; }
  _shader(matrix) {
    const tile = (axis) => (this._repetition === 'repeat' || this._repetition === `repeat-${axis}` || this._repetition === '' ? 0 /* repeat */ : 3 /* decal */);
    return this._image.makeShaderOptions?.(tile('x'), tile('y'), 1, 0, Skia.Matrix(toSkMatrix(matrix))) ?? null;
  }
}

// ---- images -------------------------------------------------------------------------------------

export class ImageData {
  constructor(a, b, c) {
    if (a instanceof Uint8ClampedArray) { this.data = a; this.width = b; this.height = c ?? a.length / 4 / b; }
    else { this.width = a; this.height = b; this.data = new Uint8ClampedArray(a * b * 4); }
    this.colorSpace = 'srgb';
  }
}

export class ImageBitmap {
  constructor(image) { this._image = image; }
  get width() { return this._image?.width() ?? 0; }
  get height() { return this._image?.height() ?? 0; }
  close() { this._image = null; }
}

/** The Skia image a drawImage() source draws, or null (not loaded, or not one). */
function imageOf(source) {
  if (!source) return null;
  if (source instanceof ImageBitmap) return source._image;
  if (source.localName === 'canvas') return source._surface ? source._snapshot() : null;
  if (source.localName === 'img') return source._skImage ?? null;
  if (source._skImage) return source._skImage;
  return null;
}

function bytesFromDataURL(url) {
  const comma = url.indexOf(',');
  const head = url.slice(5, comma);
  const body = url.slice(comma + 1);
  if (/;base64$/.test(head)) return Uint8Array.from(globalThis.atob(body), (ch) => ch.charCodeAt(0));
  return new TextEncoder().encode(decodeURIComponent(body));
}

/** A file's, a blob's or an address's bytes. */
async function bytesOf(source) {
  if (source?._bytes) return source._bytes;
  const uri = typeof source === 'string' ? source : source?.uri ?? source?._uri;
  if (uri) {
    if (uri.startsWith('data:')) return bytesFromDataURL(uri);
    if (readBytes && !/^https?:/.test(uri)) return readBytes(uri);
    const response = await globalThis.fetch(uri);
    return new Uint8Array(await response.arrayBuffer());
  }
  if (typeof source?.arrayBuffer === 'function') return new Uint8Array(await source.arrayBuffer());
  throw new TypeError('The source image could not be decoded.');
}

async function decode(source) {
  if (!Skia) throw new Error('<canvas> needs @shopify/react-native-skia');
  const bytes = await bytesOf(source);
  const image = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(bytes));
  if (!image) throw Object.assign(new Error('The source image could not be decoded.'), { name: 'InvalidStateError' });
  return image;
}

/** `createImageBitmap(source, [sx, sy, sw, sh], options)`: a picked file, a blob, an image or a canvas, decoded. */
export async function createImageBitmap(source, ...rest) {
  let image = imageOf(source);
  if (!image && source?.localName === 'img') image = await loadImage(source);
  if (!image && source instanceof ImageData) image = imageFromData(source);
  if (!image) image = await decode(source);
  const options = typeof rest[rest.length - 1] === 'object' ? rest.pop() : {};
  const [sx = 0, sy = 0, sw = image.width(), sh = image.height()] = rest;
  const width = options.resizeWidth ?? (options.resizeHeight ? Math.round((sw * options.resizeHeight) / sh) : sw);
  const height = options.resizeHeight ?? (options.resizeWidth ? Math.round((sh * options.resizeWidth) / sw) : sh);
  if (sx === 0 && sy === 0 && sw === image.width() && sh === image.height() && width === sw && height === sh) return new ImageBitmap(image);
  const surface = Skia.Surface.Make(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
  surface.getCanvas().drawImageRectOptions(image, Skia.XYWHRect(sx, sy, sw, sh), Skia.XYWHRect(0, 0, width, height), 1, 1, null);
  surface.flush();
  return new ImageBitmap(surface.makeImageSnapshot());
}

function imageFromData(data) {
  return Skia.Image.MakeImage({ width: data.width, height: data.height, colorType: COLOR_RGBA, alphaType: ALPHA_UNPREMUL }, Skia.Data.fromBytes(new Uint8Array(data.data.buffer, data.data.byteOffset, data.data.byteLength)), data.width * 4);
}

/** Loads an <img>'s picture for drawImage() (fires load or error on it, as a browser's would). */
export function loadImage(img) {
  const src = img.src;
  if (!src || !Skia) return Promise.resolve(null);
  if (img._skImageSrc === src) return img._skImageLoad ?? Promise.resolve(img._skImage);
  img._skImageSrc = src;
  img._skImage = null;
  img._skImageLoad = decode(src).then((image) => {
    if (img._skImageSrc !== src) return null;
    img._skImage = image;
    img.dispatchEvent(new (globalThis.Event)('load'));
    return image;
  }, () => {
    if (img._skImageSrc === src) img.dispatchEvent(new (globalThis.Event)('error'));
    return null;
  });
  return img._skImageLoad;
}

// ---- the context --------------------------------------------------------------------------------

const STATE_KEYS = ['fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit', 'globalAlpha', 'globalCompositeOperation', 'font', 'textAlign', 'textBaseline', 'direction', 'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY', 'imageSmoothingEnabled', 'imageSmoothingQuality', 'lineDashOffset', 'filter', 'letterSpacing'];

function initialState() {
  return {
    fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', miterLimit: 10,
    globalAlpha: 1, globalCompositeOperation: 'source-over', font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic',
    direction: 'inherit', shadowColor: 'rgba(0, 0, 0, 0)', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
    imageSmoothingEnabled: true, imageSmoothingQuality: 'low', lineDash: [], lineDashOffset: 0, filter: 'none', letterSpacing: '0px',
    matrix: IDENTITY, clips: 0,
  };
}

/** `font` shorthand → size in pixels, weight, style and family. */
function parseFont(font) {
  const m = /^\s*(?:(italic|oblique|normal)\s+)?(?:(small-caps|normal)\s+)?(?:(bold|bolder|lighter|normal|\d{3})\s+)?(?:(?:[\w-]+)\s+)?([\d.]+)(px|pt|em|rem)(?:\/[\w.%]+)?\s+(.+)$/.exec(font);
  if (!m) return null;
  const n = Number(m[4]);
  const size = m[5] === 'pt' ? (n * 4) / 3 : m[5] === 'em' || m[5] === 'rem' ? n * 16 : n;
  const weight = m[3] === 'bold' || m[3] === 'bolder' ? 700 : m[3] === 'lighter' ? 300 : Number(m[3]) || 400;
  return { size, weight, italic: m[1] === 'italic' || m[1] === 'oblique', family: m[6].split(',')[0].trim().replace(/^["']|["']$/g, '') };
}

export class CanvasRenderingContext2D {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this._options = options;
    this._state = initialState();
    this._stack = [];
    this._path = new PathRecorder();
  }

  _surface() { return this.canvas._ensureSurface(); }
  _sk() { return this._surface().getCanvas(); }
  _matrix() { return this._state.matrix; }
  _changed() { this.canvas._drawn(); }

  getContextAttributes() { return { alpha: this._options.alpha !== false, colorSpace: 'srgb', desynchronized: false, willReadFrequently: !!this._options.willReadFrequently }; }

  // state
  save() {
    this._stack.push({ ...this._state, lineDash: [...this._state.lineDash] });
    this._sk().save();
  }
  restore() {
    const state = this._stack.pop();
    if (!state) return;
    this._state = state;
    this._sk().restore();
  }
  reset() {
    this.canvas._resetSurface();
    this._state = initialState();
    this._stack = [];
    this._path.reset();
  }
  isContextLost() { return false; }

  // transforms: kept here, and Skia's canvas moved by what changed
  _setMatrix(next) {
    const inverse = invert(this._state.matrix);
    // (Skia's canvas multiplies on the right: what takes the old matrix to the new one.)
    if (inverse) this._sk().concat(toSkMatrix(multiply(inverse, next)));
    else {
      // (From a matrix that can't be undone, start over from the saved state's.)
      const canvas = this._sk();
      canvas.restore(); canvas.save();
      const base = this._stack.length ? this._stack[this._stack.length - 1].matrix : IDENTITY;
      const back = invert(base);
      if (back) canvas.concat(toSkMatrix(multiply(back, next)));
    }
    this._state.matrix = next;
  }
  translate(x, y) { this._setMatrix(multiply(this._state.matrix, [1, 0, 0, 1, x, y])); }
  scale(x, y) { this._setMatrix(multiply(this._state.matrix, [x, 0, 0, y, 0, 0])); }
  rotate(angle) { const c = Math.cos(angle); const s = Math.sin(angle); this._setMatrix(multiply(this._state.matrix, [c, s, -s, c, 0, 0])); }
  transform(a, b, c, d, e, f) { this._setMatrix(multiply(this._state.matrix, [a, b, c, d, e, f])); }
  setTransform(a = 1, b = 0, c = 0, d = 1, e = 0, f = 0) {
    if (typeof a === 'object') ({ a = 1, b = 0, c = 0, d = 1, e = 0, f = 0 } = a);
    this._setMatrix([a, b, c, d, e, f]);
  }
  resetTransform() { this._setMatrix(IDENTITY); }
  getTransform() {
    const [a, b, c, d, e, f] = this._state.matrix;
    const DOMMatrix = globalThis.DOMMatrix;
    return DOMMatrix ? new DOMMatrix([a, b, c, d, e, f]) : { a, b, c, d, e, f, is2D: true, isIdentity: a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0 };
  }

  // styles
  setLineDash(segments) { const list = [...segments].map(Number); if (list.some((n) => !(n >= 0))) return; this._state.lineDash = list.length % 2 ? [...list, ...list] : list; }
  getLineDash() { return [...this._state.lineDash]; }
  createLinearGradient(x0, y0, x1, y1) { return new CanvasGradient('linear', [x0, y0, x1, y1]); }
  createRadialGradient(x0, y0, r0, x1, y1, r1) { return new CanvasGradient('radial', [x0, y0, r0, x1, y1, r1]); }
  createConicGradient(angle, x, y) { return new CanvasGradient('conic', [angle, x, y]); }
  createPattern(source, repetition) { const image = imageOf(source); return image ? new CanvasPattern(image, repetition) : null; }

  _paint(stroke) {
    const s = this._state;
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    const style = stroke ? s.strokeStyle : s.fillStyle;
    if (style instanceof CanvasGradient || style instanceof CanvasPattern) {
      const shader = style._shader(IDENTITY);
      if (shader) paint.setShader(shader);
    } else paint.setColor(skColor(style));
    paint.setAlphaf(paint.getAlphaf ? paint.getAlphaf() * s.globalAlpha : s.globalAlpha);
    paint.setBlendMode(BLEND[s.globalCompositeOperation] ?? 3);
    if (stroke) {
      paint.setStyle(1);
      paint.setStrokeWidth(s.lineWidth);
      paint.setStrokeCap({ butt: 0, round: 1, square: 2 }[s.lineCap] ?? 0);
      paint.setStrokeJoin({ miter: 0, round: 1, bevel: 2 }[s.lineJoin] ?? 0);
      paint.setStrokeMiter(s.miterLimit);
      if (s.lineDash.length) paint.setPathEffect(Skia.PathEffect.MakeDash(s.lineDash, s.lineDashOffset));
    } else paint.setStyle(0);
    const shadow = parseColor(s.shadowColor, [0, 0, 0, 0]);
    if (shadow && shadow[3] > 0 && (s.shadowBlur || s.shadowOffsetX || s.shadowOffsetY)) {
      // (A shadow's offset isn't transformed on the web: drawn under the matrix, it's undone here.)
      const [a, b, c, d] = s.matrix;
      const inverse = invert([a, b, c, d, 0, 0]) ?? IDENTITY;
      const [dx, dy] = apply(inverse, s.shadowOffsetX, s.shadowOffsetY);
      paint.setImageFilter(Skia.ImageFilter.MakeDropShadow(dx, dy, s.shadowBlur / 2, s.shadowBlur / 2, skColor(s.shadowColor), null));
    }
    return paint;
  }

  // rectangles
  fillRect(x, y, w, h) { this._sk().drawRect(Skia.XYWHRect(x, y, w, h), this._paint(false)); this._changed(); }
  strokeRect(x, y, w, h) { this._sk().drawRect(Skia.XYWHRect(x, y, w, h), this._paint(true)); this._changed(); }
  clearRect(x, y, w, h) {
    const paint = Skia.Paint();
    paint.setBlendMode(0);
    this._sk().drawRect(Skia.XYWHRect(x, y, w, h), paint);
    this._changed();
  }

  // paths
  beginPath() { this._path.reset(); }
  _userPath(path = this._path, fillRule = 'nonzero') {
    // Device space back to the current matrix's, drawn under it (so a stroke is scaled by it).
    const builder = Skia.PathBuilder ? Skia.PathBuilder.MakeFromPath(built(path.builder)) : built(path.builder);
    const inverse = invert(this._state.matrix);
    if (inverse) builder.transform(Skia.Matrix(toSkMatrix(inverse)));
    builder.setFillType(fillRule === 'evenodd' ? 1 : 0);
    return built(builder);
  }
  _pathArgs(args) {
    const [first, second] = args;
    if (first instanceof Path2D) return [first._path, second ?? 'nonzero'];
    return [this._path, first ?? 'nonzero'];
  }
  fill(...args) { const [path, rule] = this._pathArgs(args); this._sk().drawPath(this._userPath(path, rule), this._paint(false)); this._changed(); }
  stroke(path) { this._sk().drawPath(this._userPath(path instanceof Path2D ? path._path : this._path), this._paint(true)); this._changed(); }
  clip(...args) { const [path, rule] = this._pathArgs(args); this._sk().clipPath(this._userPath(path, rule), 1, true); }
  isPointInPath(...args) {
    const path = args[0] instanceof Path2D ? args.shift()._path : this._path;
    const [x, y, rule] = args;
    const p = this._userPath(path, rule);
    const inverse = invert(this._state.matrix);
    const [ux, uy] = inverse ? apply(inverse, x, y) : [x, y];
    return p.contains(ux, uy);
  }
  isPointInStroke() { return false; }

  // text
  _font() {
    const parsed = parseFont(this._state.font) ?? { size: 10, weight: 400, italic: false, family: 'sans-serif' };
    let typeface = null;
    try {
      const manager = Skia.FontMgr?.System?.();
      typeface = manager?.matchFamilyStyle?.(parsed.family === 'sans-serif' ? 'sans-serif' : parsed.family, { weight: parsed.weight, width: 5, slant: parsed.italic ? 1 : 0 }) ?? null;
    } catch { typeface = null; }
    return Skia.Font(typeface ?? this.canvas.ownerDocument?._canvasTypeface ?? undefined, parsed.size);
  }
  measureText(text) {
    const font = this._font();
    const width = font.getTextWidth(String(text));
    const metrics = font.getMetrics?.() ?? { ascent: -font.getSize() * 0.8, descent: font.getSize() * 0.2 };
    const bounds = font.measureText?.(String(text));
    return {
      width,
      actualBoundingBoxLeft: bounds ? -bounds.x : 0, actualBoundingBoxRight: bounds ? bounds.x + bounds.width : width,
      actualBoundingBoxAscent: bounds ? -bounds.y : -metrics.ascent, actualBoundingBoxDescent: bounds ? bounds.y + bounds.height : metrics.descent,
      fontBoundingBoxAscent: -metrics.ascent, fontBoundingBoxDescent: metrics.descent,
      emHeightAscent: -metrics.ascent, emHeightDescent: metrics.descent, alphabeticBaseline: 0, hangingBaseline: -metrics.ascent * 0.8, ideographicBaseline: metrics.descent,
    };
  }
  _text(text, x, y, maxWidth, stroke) {
    const font = this._font();
    const string = String(text);
    let width = font.getTextWidth(string);
    const metrics = font.getMetrics?.() ?? { ascent: -font.getSize() * 0.8, descent: font.getSize() * 0.2 };
    const align = this._state.textAlign;
    const rtl = this._state.direction === 'rtl';
    let dx = 0;
    if (align === 'center') dx = -width / 2;
    else if (align === 'right' || (align === 'end' && !rtl) || (align === 'start' && rtl)) dx = -width;
    const baseline = this._state.textBaseline;
    const dy = baseline === 'top' || baseline === 'hanging' ? -metrics.ascent : baseline === 'middle' ? (-metrics.ascent - metrics.descent) / 2 : baseline === 'bottom' || baseline === 'ideographic' ? -metrics.descent : 0;
    const canvas = this._sk();
    canvas.save();
    if (maxWidth !== undefined && width > maxWidth && width > 0) {
      // Squeezed to fit, as a browser does.
      canvas.translate(x, y);
      canvas.scale(maxWidth / width, 1);
      canvas.translate(-x, -y);
      if (align === 'center') dx = -width / 2;
      width = maxWidth;
    }
    canvas.drawText(string, x + dx, y + dy, this._paint(stroke), font);
    canvas.restore();
    this._changed();
  }
  fillText(text, x, y, maxWidth) { this._text(text, x, y, maxWidth, false); }
  strokeText(text, x, y, maxWidth) { this._text(text, x, y, maxWidth, true); }

  // images
  drawImage(source, ...args) {
    const image = imageOf(source);
    if (!image) {
      if (source?.localName === 'img') loadImage(source);
      return;
    }
    const iw = image.width();
    const ih = image.height();
    let src;
    let dst;
    if (args.length === 2) { src = [0, 0, iw, ih]; dst = [args[0], args[1], iw, ih]; }
    else if (args.length === 4) { src = [0, 0, iw, ih]; dst = args; }
    else { src = args.slice(0, 4); dst = args.slice(4, 8); }
    const paint = this._paint(false);
    paint.setShader?.(null);
    paint.setColor(Skia.Color(Float32Array.of(0, 0, 0, 1)));
    paint.setAlphaf(this._state.globalAlpha);
    // (Smoothing: linear between pixels and mipmaps when shrinking, as browsers do at "low".)
    const smooth = this._state.imageSmoothingEnabled;
    this._sk().drawImageRectOptions(image, Skia.XYWHRect(...src), Skia.XYWHRect(...dst), smooth ? 1 : 0, smooth ? 1 : 0, paint);
    this._changed();
  }

  // pixels
  createImageData(a, b) { return a instanceof ImageData ? new ImageData(a.width, a.height) : new ImageData(Math.abs(a), Math.abs(b)); }
  getImageData(x, y, w, h) {
    const snapshot = this.canvas._snapshot();
    const pixels = snapshot.readPixels(x, y, { width: w, height: h, colorType: COLOR_RGBA, alphaType: ALPHA_UNPREMUL });
    const data = new Uint8ClampedArray(w * h * 4);
    if (pixels) data.set(pixels.subarray ? pixels.subarray(0, data.length) : pixels);
    return new ImageData(data, w, h);
  }
  putImageData(data, dx, dy, sx = 0, sy = 0, sw = data.width, sh = data.height) {
    const image = imageFromData(data);
    const canvas = this._sk();
    canvas.save();
    // In device space, ignoring the matrix, clip, alpha and compositing: the pixels replace what's there.
    const inverse = invert(this._state.matrix);
    if (inverse) canvas.concat(toSkMatrix(inverse));
    const paint = Skia.Paint();
    paint.setBlendMode(1);
    canvas.drawImageRectOptions(image, Skia.XYWHRect(sx, sy, sw, sh), Skia.XYWHRect(dx + sx, dy + sy, sw, sh), 0, 0, paint);
    canvas.restore();
    this._changed();
  }
}
for (const key of STATE_KEYS) {
  if (key in CanvasRenderingContext2D.prototype) continue;
  Object.defineProperty(CanvasRenderingContext2D.prototype, key, {
    get() { return this._state[key]; },
    set(value) {
      if ((key === 'lineWidth' || key === 'miterLimit') && !(Number(value) > 0)) return;
      if (key === 'globalAlpha' && !(Number(value) >= 0 && Number(value) <= 1)) return;
      if (key === 'globalCompositeOperation' && !(value in BLEND)) return;
      if ((key === 'fillStyle' || key === 'strokeStyle') && typeof value === 'string') {
        const color = parseColor(value, null);
        if (!color) return;
        const [r, g, b, a] = color;
        // (Read back as a browser gives it: #rrggbb, or rgba() when see-through.)
        value = a === 1 ? `#${[r, g, b].map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}` : `rgba(${r}, ${g}, ${b}, ${a})`;
      }
      this._state[key] = typeof this._state[key] === 'number' ? Number(value) : value;
    },
  });
}
Object.defineProperty(CanvasRenderingContext2D.prototype, '_path', { writable: true, value: null });
Object.assign(CanvasRenderingContext2D.prototype, pathMethods);

// ---- the element's side ---------------------------------------------------------------------------

/** What <canvas> needs beyond HTMLElement: mixed into its class (dom/nodes.js). */
export const canvasElement = {
  get width() { const n = parseInt(this.getAttribute('width') ?? '', 10); return n >= 0 ? n : 300; },
  set width(value) { this.setAttribute('width', String(Math.max(0, Math.floor(Number(value) || 0)))); },
  get height() { const n = parseInt(this.getAttribute('height') ?? '', 10); return n >= 0 ? n : 150; },
  set height(value) { this.setAttribute('height', String(Math.max(0, Math.floor(Number(value) || 0)))); },
  getContext(kind, options) {
    if (kind !== '2d' || !Skia) return null;
    this._context ??= new CanvasRenderingContext2D(this, options);
    return this._context;
  },
  _ensureSurface() {
    const w = Math.max(1, this.width);
    const h = Math.max(1, this.height);
    if (!this._surface || this._surfaceSize !== `${w}x${h}`) {
      // A new size clears it and its context's state, as on the web (the first surface doesn't:
      // what was set before the first drawing stays).
      const resized = !!this._surface;
      this._surface = Skia.Surface.Make(w, h);
      this._surfaceSize = `${w}x${h}`;
      this._image = null;
      if (resized && this._context) { this._context._state = initialState(); this._context._stack = []; this._context._path.reset(); }
      this._surface.getCanvas().save();
      // (A context whose matrix was set before there was a surface: the surface takes it.)
      const m = this._context?._state.matrix;
      if (m && m !== IDENTITY) this._surface.getCanvas().concat(toSkMatrix(m));
    }
    return this._surface;
  },
  _resetSurface() { this._surface = null; this._ensureSurface(); this._drawn(); },
  _snapshot() {
    const surface = this._ensureSurface();
    if (!this._image) { surface.flush(); this._image = surface.makeImageSnapshot(); }
    return this._image;
  },
  _drawn() {
    this._image = null;
    // Drawn on the screen once a frame, however many calls drew it.
    if (this._drawQueued) return;
    this._drawQueued = true;
    queueMicrotask(() => { this._drawQueued = false; this.ownerDocument?._canvasDrawn?.(this); });
  },
  _encode(type, quality) {
    const format = FORMAT[type] ?? 4;
    const q = typeof quality === 'number' && quality >= 0 && quality <= 1 ? Math.round(quality * 100) : 92;
    return { bytes: this._snapshot().encodeToBytes(format, q), type: FORMAT[type] ? type : 'image/png' };
  },
  toDataURL(type = 'image/png', quality) {
    if (!Skia || !this.width || !this.height) return 'data:,';
    const format = FORMAT[type] ?? 4;
    const q = typeof quality === 'number' && quality >= 0 && quality <= 1 ? Math.round(quality * 100) : 92;
    return `data:${FORMAT[type] ? type : 'image/png'};base64,${this._snapshot().encodeToBase64(format, q)}`;
  },
  toBlob(callback, type, quality) {
    if (!Skia || !this.width || !this.height) { queueMicrotask(() => callback(null)); return; }
    const { bytes, type: made } = this._encode(type, quality);
    const blob = new NativeBlob([bytes], { type: made });
    queueMicrotask(() => callback(blob));
  },
  transferControlToOffscreen() { throw Object.assign(new Error('OffscreenCanvas is not supported here.'), { name: 'NotSupportedError' }); },
  captureStream() { throw Object.assign(new Error('captureStream is not supported here.'), { name: 'NotSupportedError' }); },
};

// ---- files: Blob, File, FileList, DataTransfer ---------------------------------------------------------

function partBytes(part) {
  if (part == null) return new Uint8Array(0);
  if (part instanceof Uint8Array) return part;
  if (part instanceof ArrayBuffer) return new Uint8Array(part);
  if (ArrayBuffer.isView(part)) return new Uint8Array(part.buffer, part.byteOffset, part.byteLength);
  if (part instanceof NativeBlob && part._bytes) return part._bytes;
  return new TextEncoder().encode(String(part));
}

/**
 * A Blob that's either bytes in memory or a file on the phone (`uri`, as a picker gives and React
 * Native uploads). Bytes are written to a file when an upload needs one.
 */
export class NativeBlob {
  constructor(parts = [], options = {}) {
    this.type = String(options.type ?? '').toLowerCase();
    const list = [...parts];
    const file = list.length === 1 && list[0] && !(list[0] instanceof NativeBlob && list[0]._bytes) && (list[0].uri || list[0]._uri);
    if (file) {
      this._uri = list[0].uri ?? list[0]._uri;
      this.size = list[0].size ?? 0;
      this._bytes = null;
      if (!this.type && list[0].type) this.type = list[0].type;
    } else {
      const chunks = list.map(partBytes);
      const size = chunks.reduce((sum, c) => sum + c.length, 0);
      const bytes = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
      this._bytes = bytes;
      this.size = size;
    }
  }
  /** The file it's kept in, written now if it's only in memory (what an upload sends). */
  get uri() {
    if (!this._uri && this._bytes && writeFile) this._uri = writeFile(this._bytes, this.type, this.name);
    return this._uri ?? null;
  }
  async arrayBuffer() { const bytes = await bytesOf(this); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); }
  async bytes() { return new Uint8Array(await this.arrayBuffer()); }
  async text() { return new TextDecoder().decode(await bytesOf(this)); }
  slice(start = 0, end = this.size, type = '') {
    if (!this._bytes) throw new TypeError('A file on the phone can be sliced once read: read it with arrayBuffer() first.');
    return new NativeBlob([this._bytes.slice(start, end)], { type });
  }
}

export class NativeFile extends NativeBlob {
  constructor(parts, name, options = {}) {
    super(parts, options);
    this.name = String(name);
    this.lastModified = options.lastModified ?? Date.now();
  }
}

function fileList(files) {
  const list = [...files];
  list.item = (index) => list[index] ?? null;
  return list;
}

export class DataTransfer {
  constructor() {
    const files = [];
    this._files = files;
    this.items = {
      add(data, type) {
        if (typeof data === 'string') return null;
        files.push(data);
        return { kind: 'file', type: data.type, getAsFile: () => data };
      },
      remove(index) { files.splice(index, 1); },
      clear() { files.length = 0; },
      get length() { return files.length; },
    };
    this.dropEffect = 'none';
    this.effectAllowed = 'all';
    this.types = [];
  }
  get files() { return fileList(this._files); }
  getData() { return ''; }
  setData() {}
  clearData() {}
}

export const fileReading = { bytesOf };
