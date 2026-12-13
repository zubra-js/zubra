// Computed CSS → React Native styles. A view gets the box (layout, spacing, borders, background),
// text gets the inherited text properties. React Native's flexbox is the web's with other
// defaults, so `display` decides the direction: a flex container lays out in a row, as on the
// web, and everything else stacks in a column (block flow). Grids are laid out by the renderer
// from `gridColumns()`.

import { length, parseColor, formatColor, splitValue } from './values.js';

const ALIGN = {
  start: 'flex-start', 'flex-start': 'flex-start', 'self-start': 'flex-start', left: 'flex-start',
  end: 'flex-end', 'flex-end': 'flex-end', 'self-end': 'flex-end', right: 'flex-end',
  center: 'center', stretch: 'stretch', baseline: 'baseline', 'first baseline': 'baseline', 'last baseline': 'baseline', normal: 'stretch',
};
const JUSTIFY = {
  start: 'flex-start', 'flex-start': 'flex-start', left: 'flex-start', normal: 'flex-start',
  end: 'flex-end', 'flex-end': 'flex-end', right: 'flex-end', center: 'center',
  'space-between': 'space-between', 'space-around': 'space-around', 'space-evenly': 'space-evenly', stretch: 'flex-start',
};

/** The display a computed style ends up with ('none', 'flex', 'grid', 'block', 'inline' …). */
export function displayOf(computed) {
  const value = computed.values.get('display') ?? 'inline';
  if (!value.includes(' ')) return value;
  return value.trim().split(/\s+/).find((v) => v !== 'block' && v !== 'inline' && v !== 'flow-root' && v !== 'flow') ?? value.trim().split(/\s+/)[0];
}

function lengthContext(computed, engine) {
  return { fontSize: computed.fontSize, rootFontSize: engine.rootFontSize, width: engine.media.width, height: engine.media.height };
}

function px(value, context) {
  if (value == null) return undefined;
  const v = length(value, context);
  if (v === null || v === 'auto') return v === 'auto' ? 'auto' : undefined;
  return v;
}

function color(value, computed) {
  if (value == null) return undefined;
  const parsed = parseColor(value, computed.color);
  return parsed ? formatColor(parsed) : undefined;
}

// Styles already converted, by the computed values they came from (which elements share).
const viewStyles = new WeakMap();
const textStyles = new WeakMap();

function converted(cache, computed, engine, kind, convert) {
  let kinds = cache.get(computed.values);
  // (The lengths in them are the screen's: another one, or another root size, starts afresh.)
  if (!kinds || kinds.media !== engine.media || kinds.root !== engine.rootFontSize) cache.set(computed.values, (kinds = { media: engine.media, root: engine.rootFontSize }));
  return { ...(kinds[kind] ??= convert()) };
}

/** The React Native style for an element's box (a View): the caller's own copy. */
export function viewStyle(computed, engine, { flexItem = false, gridItem = false, holdsBlocks = false } = {}) {
  return converted(viewStyles, computed, engine, `${flexItem ? 1 : 0}${gridItem ? 1 : 0}${holdsBlocks ? 1 : 0}`, () => toViewStyle(computed, engine, { flexItem, gridItem, holdsBlocks }));
}

function toViewStyle(computed, engine, { flexItem, gridItem, holdsBlocks }) {
  const v = computed.values;
  const context = lengthContext(computed, engine);
  const style = {};
  const display = displayOf(computed);
  if (display === 'flex' || display === 'inline-flex') {
    style.flexDirection = v.get('flex-direction') ?? 'row';
    const wrap = v.get('flex-wrap');
    if (wrap === 'wrap' || wrap === 'wrap-reverse') style.flexWrap = wrap;
  } else if (display === 'table-row') {
    style.flexDirection = 'row';
  } else {
    style.flexDirection = 'column';
  }
  if (display === 'table-cell') { style.flexGrow = 1; style.flexBasis = 0; }
  // An inline box shrinks to its content on a line; as a flex item it is blockified and stretches.
  // (An inline element holding blocks — a custom element with no display of its own, around its
  // template — is as wide as its container, as on the web.)
  if (!flexItem && (display === 'inline-flex' || display === 'inline-block' || display === 'inline-grid' || (display === 'inline' && !holdsBlocks))) style.alignSelf = 'flex-start';

  const isFlex = display === 'flex' || display === 'inline-flex';
  const isGrid = display === 'grid' || display === 'inline-grid';
  const alignItems = v.get('align-items');
  if (alignItems && isFlex) style.alignItems = ALIGN[alignItems] ?? 'stretch';
  if (isGrid) {
    // A grid is drawn as a column (of rows): its inline axis is the cross axis, so justify-items
    // aligns across, and align-items (or align-content) along — centring an icon in its button.
    const across = v.get('justify-items');
    if (across && across !== 'normal' && across !== 'legacy') style.alignItems = ALIGN[across] ?? 'stretch';
    const along = v.get('align-content') && v.get('align-content') !== 'normal' ? v.get('align-content') : alignItems;
    if (along && along !== 'normal' && along !== 'stretch') style.justifyContent = JUSTIFY[along] ?? ALIGN[along] ?? 'flex-start';
  }
  const justify = v.get('justify-content');
  if (justify && isFlex) style.justifyContent = JUSTIFY[justify] ?? 'flex-start';
  const alignContent = v.get('align-content') ?? (style.flexWrap ? 'stretch' : undefined); // the web's default
  if (alignContent && isFlex) style.alignContent = ALIGN[alignContent] ?? JUSTIFY[alignContent];
  // Block flow centres nothing; `margin: auto` on a fixed-width box centres it (below).

  const rowGap = px(v.get('row-gap'), context);
  const columnGap = px(v.get('column-gap'), context);
  if (typeof rowGap === 'number' && (isFlex || display === 'grid' || display === 'inline-grid')) style.rowGap = rowGap;
  if (typeof columnGap === 'number' && (isFlex || display === 'grid' || display === 'inline-grid')) style.columnGap = columnGap;

  // Flex item properties: nothing to a block in block flow, or in a grid.
  const inFlex = flexItem && !gridItem;
  const grow = v.get('flex-grow');
  if (inFlex && grow !== undefined && !Number.isNaN(Number(grow))) style.flexGrow = Number(grow);
  // The web's flex items shrink unless told not to (React Native's don't): long text wraps
  // instead of pushing its neighbours out of the row.
  const shrink = v.get('flex-shrink');
  // In block flow nothing shrinks: a block taller than its container overflows it.
  style.flexShrink = shrink !== undefined && !Number.isNaN(Number(shrink)) ? Number(shrink) : flexItem ? 1 : 0;
  const basis = v.get('flex-basis');
  if (inFlex && basis !== undefined && basis !== 'auto' && basis !== 'content') {
    const b = px(basis, context);
    if (b !== undefined && b !== 'auto') style.flexBasis = b;
  }
  // In a grid (drawn as a column), justify-self aligns across; align-self is along the column.
  // In block flow neither does anything.
  const alignSelf = !flexItem ? null : gridItem ? v.get('justify-self') : v.get('align-self');
  if (alignSelf && alignSelf !== 'auto' && alignSelf !== 'normal') style.alignSelf = ALIGN[alignSelf] ?? 'auto';

  for (const name of ['width', 'height', 'min-width', 'min-height', 'max-width', 'max-height']) {
    const raw = v.get(name);
    if (raw === undefined || raw === 'none' || raw === 'auto') continue;
    if (/^(fit-content|max-content|min-content)/.test(raw)) {
      if (name === 'width') style.alignSelf ??= 'flex-start';
      continue;
    }
    const value = px(raw, context);
    if (value !== undefined && value !== 'auto') style[camel(name)] = value;
  }
  const ratio = v.get('aspect-ratio');
  if (ratio && ratio !== 'auto') {
    const [a, b = '1'] = ratio.replace('auto', '').split('/').map((s) => Number(s.trim()));
    if (a && b) style.aspectRatio = a / b;
  }

  for (const side of ['top', 'right', 'bottom', 'left']) {
    const S = side[0].toUpperCase() + side.slice(1);
    const margin = v.get(`margin-${side}`);
    if (margin !== undefined) {
      const m = px(margin, context);
      if (m !== undefined) style[`margin${S}`] = m;
    }
    const padding = v.get(`padding-${side}`);
    if (padding !== undefined) {
      const p = px(padding, context);
      if (typeof p === 'number' || (typeof p === 'string' && p.endsWith('%'))) style[`padding${S}`] = p;
    }
    const borderStyle = v.get(`border-${side}-style`) ?? 'none';
    if (borderStyle !== 'none' && borderStyle !== 'hidden') {
      const w = v.get(`border-${side}-width`) ?? 'medium';
      const width = w === 'thin' ? 1 : w === 'medium' ? 3 : w === 'thick' ? 5 : px(w, context);
      if (typeof width === 'number' && width > 0) {
        style[`border${S}Width`] = width;
        const c = color(v.get(`border-${side}-color`) ?? 'currentcolor', computed);
        if (c) style[`border${S}Color`] = c;
        if (borderStyle === 'dashed' || borderStyle === 'dotted') style.borderStyle = borderStyle;
      }
    }
    const inset = v.get(side);
    if (inset !== undefined && inset !== 'auto') {
      const p = px(inset, context);
      if (p !== undefined && p !== 'auto') style[side] = p;
    }
  }
  // Android draws a dashed border only where it's one border all the way round.
  if (style.borderStyle && ['Top', 'Right', 'Bottom', 'Left'].every((S) => style[`border${S}Width`] === style.borderTopWidth && style[`border${S}Color`] === style.borderTopColor)) {
    style.borderWidth = style.borderTopWidth;
    style.borderColor = style.borderTopColor;
    for (const S of ['Top', 'Right', 'Bottom', 'Left']) { delete style[`border${S}Width`]; delete style[`border${S}Color`]; }
  }
  // Auto side margins on a block: with a width or max-width it is centred at that width (and no
  // wider than its container); without one they are 0. React Native would shrink it to fit.
  if (!flexItem && (style.marginLeft === 'auto' || style.marginRight === 'auto')) {
    const both = style.marginLeft === 'auto' && style.marginRight === 'auto';
    const sized = style.width !== undefined || style.maxWidth !== undefined;
    if (style.marginLeft === 'auto') delete style.marginLeft;
    if (style.marginRight === 'auto') delete style.marginRight;
    if (sized) {
      style.width ??= '100%';
      style.alignSelf = both ? 'center' : 'flex-start';
    }
  }
  for (const corner of ['top-left', 'top-right', 'bottom-right', 'bottom-left']) {
    const raw = v.get(`border-${corner}-radius`);
    if (raw === undefined) continue;
    const first = splitValue(raw)[0];
    let r = px(first, context);
    if (typeof r === 'string' && r.endsWith('%')) r = parseFloat(r) >= 50 ? 9999 : parseFloat(r);
    if (typeof r === 'number' && r > 0) style[`border${camel(corner).replace(/^./, (c) => c.toUpperCase())}Radius`] = r;
  }

  // Gradients: React Native draws linear and radial ones from the CSS text, with each stop's
  // color written in a syntax it reads.
  const image = v.get('background-image');
  if (image && /(^|,\s*)(linear|radial)-gradient\(/.test(image)) {
    const gradients = splitValue(image, ',').filter((layer) => /^(linear|radial)-gradient\(/.test(layer)).map((layer) => gradientWithColors(layer, computed));
    if (gradients.length) style.backgroundImage = gradients.join(', ');
  }
  const background = v.get('background-color');
  if (background) {
    const c = color(background, computed);
    if (c && c !== 'rgba(0, 0, 0, 0)') style.backgroundColor = c;
  }
  const opacity = v.get('opacity');
  if (opacity !== undefined) {
    const o = opacity.endsWith('%') ? parseFloat(opacity) / 100 : Number(opacity);
    if (!Number.isNaN(o) && o < 1) style.opacity = o;
  }
  if (v.get('visibility') === 'hidden' || v.get('visibility') === 'collapse') style.opacity = 0;
  // Visually hidden (`.sr-only`): clipped away, still read by a screen reader.
  const clip = v.get('clip-path') ?? v.get('clip');
  if (clip && /inset\(\s*50%|rect\(\s*0(px)?[\s,]+0/.test(clip)) style.opacity = 0;
  const position = v.get('position');
  if (position === 'absolute' || position === 'fixed') style.position = 'absolute';
  else if (position === 'relative') style.position = 'relative';
  else {
    delete style.top; delete style.right; delete style.bottom; delete style.left;
    // React Native's views are `relative` unless told: what's absolute inside this one is placed
    // by the nearest box that says it's positioned, as on the web. (One that's transformed is.)
    const moved = ['transform', 'translate', 'rotate', 'scale'].some((name) => v.has(name) && v.get(name) !== 'none');
    if (position !== 'sticky' && !moved && !(flexItem && v.get('z-index'))) style.position = 'static';
  }
  const z = v.get('z-index');
  if (z && z !== 'auto') style.zIndex = Number(z);
  const overflowX = v.get('overflow-x');
  const overflowY = v.get('overflow-y');
  if ([overflowX, overflowY].some((o) => o === 'hidden' || o === 'clip' || o === 'auto' || o === 'scroll')) style.overflow = 'hidden';
  const shadow = v.get('box-shadow');
  if (shadow && shadow !== 'none') {
    const converted = shadowWithColors(shadow, computed);
    if (converted) style.boxShadow = converted;
  }
  // `translate`, `rotate` and `scale` come before `transform`, as on the web.
  const parts = [];
  const translate = v.get('translate');
  if (translate && translate !== 'none') { const [x, y = '0px'] = splitValue(translate); parts.push(`translate(${x}, ${y})`); }
  const rotate = v.get('rotate');
  if (rotate && rotate !== 'none' && /^-?[\d.]+(deg|rad|turn)$/.test(rotate)) parts.push(`rotate(${rotate})`);
  const scale = v.get('scale');
  if (scale && scale !== 'none') { const [x, y = x] = splitValue(scale); parts.push(`scale(${x}, ${y})`); }
  const transform = v.get('transform');
  if (transform && transform !== 'none') parts.push(transform);
  const combined = parts.join(' ').replace(/translate\(([^,)]+),\s*([^)]+)\)/g, 'translateX($1) translateY($2)').replace(/scale\(([^,)]+),\s*([^)]+)\)/g, 'scaleX($1) scaleY($2)');
  if (combined && /^(\s*(translate[XY]?|scale[XY]?|rotate[XYZ]?|skew[XY]?)\([^)]*\))+\s*$/.test(combined)) {
    const pixels = combined.replace(/(-?[\d.]+)(rem|em|vw|vh)\b/g, (text) => { const n = length(text, context); return typeof n === 'number' ? `${round(n)}px` : text; });
    // A share of the element's own size (`translate(-50%)`) is a list to React Native.
    if (!pixels.includes('%')) style.transform = pixels;
    else style.transform = [...pixels.matchAll(/([a-zA-Z]+)\(\s*([^)]+?)\s*\)/g)].map(([, name, value]) => ({ [name]: /^-?[\d.]+(px)?$/.test(value) ? parseFloat(value) : value }));
  }
  // (An outline is a ring outside the box: the focus rings pages draw.)
  const outline = v.get('outline');
  if (outline && !/^(none|0)/.test(outline)) {
    const parts = splitValue(outline);
    const width = parts.map((part) => px(part, context)).find((n) => typeof n === 'number');
    const paint = parts.map((part) => (/^[a-z#]/i.test(part) && !/^(auto|solid|dashed|dotted|double)$/.test(part) ? color(part, computed) : undefined)).find(Boolean);
    if (width) {
      style.outlineWidth = width;
      style.outlineColor = paint ?? formatColor(computed.color);
      style.outlineStyle = parts.find((part) => part === 'dashed' || part === 'dotted') ?? 'solid';
      const offset = px(v.get('outline-offset'), context);
      if (typeof offset === 'number') style.outlineOffset = offset;
    }
  }
  return style;
}

function gradientWithColors(gradient, computed) {
  const open = gradient.indexOf('(');
  const args = splitValue(gradient.slice(open + 1, -1), ',').map((arg) => splitValue(arg).map((token) => {
    if (/^(to|at|circle|ellipse|closest|farthest|in)\b/.test(token) || /^-?[\d.]/.test(token) || /^(top|bottom|left|right|center)$/.test(token)) return token;
    const color = parseColor(token, computed.color);
    if (color) return formatColor(color);
    const n = length(token, { fontSize: computed.fontSize, rootFontSize: 16 });
    return typeof n === 'number' ? `${n}px` : token;
  }).join(' '));
  return `${gradient.slice(0, open)}(${args.join(', ')})`;
}

function shadowWithColors(shadow, computed) {
  // React Native reads `box-shadow` (the New Architecture), but not every color syntax: write
  // each shadow's color out as rgba().
  return splitValue(shadow, ',').map((one) => {
    const parts = splitValue(one);
    const out = [];
    let found = false;
    for (const part of parts) {
      const c = /^[a-z#]/i.test(part) && part !== 'inset' ? parseColor(part, computed.color) : null;
      if (c) { out.push(formatColor(c)); found = true; }
      else if (part === 'inset') out.push('inset');
      else if (/^-?[\d.]+(px)?$/.test(part) || part === '0') out.push(part.endsWith('px') || part === '0' ? part : `${part}px`);
      else {
        const n = length(part, { fontSize: computed.fontSize, rootFontSize: 16 });
        if (typeof n === 'number') out.push(`${n}px`);
        else return null;
      }
    }
    if (!found) out.push(formatColor(computed.color));
    return out.join(' ');
  }).filter(Boolean).join(', ') || null;
}

const WEIGHTS = { normal: '400', bold: '700', lighter: '300', bolder: '700' };

/** The React Native style for text (inherited properties). */
export function textStyle(computed, engine) {
  return converted(textStyles, computed, engine, 'text', () => toTextStyle(computed, engine));
}

function toTextStyle(computed, engine) {
  const v = computed.values;
  // (Android draws text of a color with no alpha at all in its default, black: nearly none, then.)
  const [r, g, b, a] = computed.color;
  const style = { color: formatColor(a > 0 ? computed.color : [r, g, b, 0.01]), fontSize: round(computed.fontSize) };
  const weight = v.get('font-weight');
  if (weight) {
    const n = WEIGHTS[weight] ?? (/^\d+$/.test(weight) ? String(Math.min(900, Math.max(100, Math.round(Number(weight) / 100) * 100))) : undefined);
    if (n && n !== '400') style.fontWeight = n;
  }
  if (v.get('font-style') === 'italic' || v.get('font-style') === 'oblique') style.fontStyle = 'italic';
  const family = v.get('font-family');
  if (family && /\bmonospace\b|ui-monospace|menlo|consolas|courier/i.test(family)) style.fontFamily = 'monospace';
  const lineHeight = v.get('line-height');
  if (lineHeight && lineHeight !== 'normal') {
    if (/^[\d.]+$/.test(lineHeight)) style.lineHeight = round(Number(lineHeight) * computed.fontSize);
    else {
      const lh = length(lineHeight, { fontSize: computed.fontSize, rootFontSize: engine.rootFontSize, percentOf: computed.fontSize });
      if (typeof lh === 'number') style.lineHeight = round(lh);
    }
    // React Native clips glyphs taller than the line: never go below the font's size.
    if (style.lineHeight !== undefined && style.lineHeight < computed.fontSize * 1.05) style.lineHeight = round(computed.fontSize * 1.05);
  }
  const spacing = v.get('letter-spacing');
  if (spacing && spacing !== 'normal') {
    const ls = length(spacing, { fontSize: computed.fontSize, rootFontSize: engine.rootFontSize });
    if (typeof ls === 'number') style.letterSpacing = round(ls);
  }
  const align = v.get('text-align');
  if (align) style.textAlign = align === 'start' ? 'left' : align === 'end' ? 'right' : align === 'match-parent' ? 'auto' : align;
  const transform = v.get('text-transform');
  if (transform && transform !== 'none') style.textTransform = transform;
  const decoration = v.get('text-decoration-line');
  if (decoration && decoration !== 'none') {
    const lines = decoration.split(/\s+/).filter((d) => d === 'underline' || d === 'line-through');
    if (lines.length) style.textDecorationLine = lines.join(' ');
    const dc = v.get('text-decoration-color');
    if (dc) style.textDecorationColor = color(dc, computed);
  }
  const variant = v.get('font-variant-numeric');
  if (variant && variant !== 'normal') {
    const known = variant.split(/\s+/).filter((x) => ['tabular-nums', 'oldstyle-nums', 'lining-nums', 'proportional-nums'].includes(x));
    if (known.length) style.fontVariant = known;
  }
  return style;
}

/** The color a checkbox or radio button is ticked in (`accent-color`), or undefined. */
export function accentColor(computed) {
  const accent = computed.values.get('accent-color');
  return accent && accent !== 'auto' ? color(accent, computed) : undefined;
}

/** Whether text in this element stays on one line (white-space: nowrap) or ends in an ellipsis. */
export function textLayout(computed) {
  const v = computed.values;
  const nowrap = v.get('white-space') === 'nowrap' || v.get('text-wrap') === 'nowrap' || v.get('text-wrap-mode') === 'nowrap';
  const ellipsis = v.get('text-overflow') === 'ellipsis';
  const clamp = v.get('-webkit-line-clamp') ?? v.get('line-clamp');
  if (clamp && /^\d+$/.test(clamp)) return { numberOfLines: Number(clamp), ellipsizeMode: 'tail' };
  if (nowrap || ellipsis) return { numberOfLines: 1, ellipsizeMode: ellipsis ? 'tail' : 'clip' };
  return null;
}

/**
 * A grid's columns, for the renderer to lay rows of children out in: a list of track sizes
 * (`{ fr }` or `{ px }` or `{ auto: true }`), or null for a single column.
 */
export function gridColumns(computed, engine, available) {
  const template = computed.values.get('grid-template-columns');
  if (!template || template === 'none') return null;
  const context = { fontSize: computed.fontSize, rootFontSize: engine.rootFontSize, width: engine.media.width, height: engine.media.height };
  const gap = length(computed.values.get('column-gap') ?? '0', context);
  const tracks = [];
  for (const token of splitValue(template)) {
    const repeat = /^repeat\(\s*([\w-]+)\s*,\s*(.+)\)$/s.exec(token);
    if (repeat) {
      const [, count, track] = repeat;
      if (count === 'auto-fill' || count === 'auto-fit') {
        // As many as fit: of the track's largest size if that's a length, or of its smallest.
        const room = available ?? engine.media.width;
        const size = (text) => { const n = length(text.trim(), { ...context, percentOf: room }); return typeof n === 'number' && n > 0 ? n : null; };
        const inner = /^minmax\((.+)\)$/s.exec(track.trim())?.[1];
        const [least, most] = inner ? splitValue(inner, ',').map(size) : [size(track), size(track)];
        const each = least !== null && most !== null ? Math.max(least, most) : least;
        const n = each ? Math.max(1, Math.floor((room + (gap || 0)) / (each + (gap || 0)))) : 1;
        for (let i = 0; i < n; i++) tracks.push(most !== null ? { px: each } : { fr: 1 });
      } else {
        const inner = splitValue(track).map((t) => trackSize(t, context));
        for (let i = 0; i < Number(count); i++) tracks.push(...inner);
      }
      continue;
    }
    if (/^\[.*\]$/.test(token)) continue; // line names
    tracks.push(trackSize(token, context));
  }
  return tracks.length > 1 ? tracks : null;
}

/**
 * `grid-template-rows` as tracks (`{ px }`, `{ fr }` or `{ auto }`), or null; `grid-auto-rows` is
 * the size of each row past them (`auto` returns it as the last track, `repeat()` expanded).
 */
export function gridRowTracks(computed, engine) {
  const context = { fontSize: computed.fontSize, rootFontSize: engine.rootFontSize, width: engine.media.width, height: engine.media.height };
  const read = (template) => {
    if (!template || template === 'none' || template === 'auto') return null;
    const tracks = [];
    for (const token of splitValue(template)) {
      if (/^\[.*\]$/.test(token)) continue;
      const repeat = /^repeat\(\s*(\d+)\s*,\s*(.+)\)$/s.exec(token);
      if (repeat) { const inner = splitValue(repeat[2]).map((t) => trackSize(t, context)); for (let i = 0; i < Number(repeat[1]); i++) tracks.push(...inner); continue; }
      tracks.push(trackSize(token, context));
    }
    return tracks.length ? tracks : null;
  };
  const rows = read(computed.values.get('grid-template-rows'));
  const auto = read(computed.values.get('grid-auto-rows'))?.[0] ?? null;
  if (!rows && !auto) return null;
  return { rows: rows ?? [], auto };
}

function trackSize(token, context) {
  if (/^[\d.]+fr$/.test(token)) return { fr: parseFloat(token) };
  const minmax = /^minmax\(\s*([^,]+),\s*(.+)\)$/.exec(token);
  if (minmax) {
    if (/fr$/.test(minmax[2].trim())) return { fr: parseFloat(minmax[2]) || 1 };
    const max = length(minmax[2].trim(), context);
    if (typeof max === 'number') return { px: max };
    // `minmax(5rem, max-content)`: as wide as its content, and that at least.
    const min = length(minmax[1].trim(), context);
    if (/^(max-content|min-content|auto|fit-content)/.test(minmax[2].trim())) return { auto: true, max: minmax[2].trim() === 'max-content', min: typeof min === 'number' ? min : undefined };
    return { fr: 1 };
  }
  const n = length(token, context);
  if (typeof n === 'number') return { px: n };
  return { auto: true, max: token === 'max-content' };
}

const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const round = (n) => Math.round(n * 100) / 100;
