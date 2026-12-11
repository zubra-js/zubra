// Shorthands expanded into the longhands the cascade keeps, so `padding: 1rem` followed by
// `padding-top: 0` ends with the top at 0, as in a browser. Values arrive with var() already
// substituted.

import { splitValue, parseColor } from './values.js';

const SIDES = ['top', 'right', 'bottom', 'left'];
const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
const BORDER_STYLES = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset']);
const GLOBAL = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);

function boxSides(value) {
  const parts = splitValue(value);
  const [t, r = t, b = t, l = r] = parts;
  return [t, r, b, l];
}

/** [longhand, value] pairs for `property: value`. */
export function expand(property, value) {
  if (GLOBAL.has(value)) {
    const longhands = LONGHANDS[property];
    return longhands ? longhands.map((name) => [name, value]) : [[property, value]];
  }
  switch (property) {
    case 'margin': case 'padding': {
      const sides = boxSides(value);
      return SIDES.map((side, i) => [`${property}-${side}`, sides[i]]);
    }
    case 'inset': {
      const sides = boxSides(value);
      return SIDES.map((side, i) => [side, sides[i]]);
    }
    case 'margin-inline': case 'padding-inline': case 'margin-block': case 'padding-block': {
      const [a, b = a] = splitValue(value);
      const base = property.split('-')[0];
      return property.endsWith('inline') ? [[`${base}-left`, a], [`${base}-right`, b]] : [[`${base}-top`, a], [`${base}-bottom`, b]];
    }
    case 'margin-inline-start': return [['margin-left', value]];
    case 'margin-inline-end': return [['margin-right', value]];
    case 'margin-block-start': return [['margin-top', value]];
    case 'margin-block-end': return [['margin-bottom', value]];
    case 'padding-inline-start': return [['padding-left', value]];
    case 'padding-inline-end': return [['padding-right', value]];
    case 'padding-block-start': return [['padding-top', value]];
    case 'padding-block-end': return [['padding-bottom', value]];
    case 'inset-inline': { const [a, b = a] = splitValue(value); return [['left', a], ['right', b]]; }
    case 'inset-block': { const [a, b = a] = splitValue(value); return [['top', a], ['bottom', b]]; }
    case 'inset-inline-start': return [['left', value]];
    case 'inset-inline-end': return [['right', value]];
    case 'inset-block-start': return [['top', value]];
    case 'inset-block-end': return [['bottom', value]];
    case 'inline-size': return [['width', value]];
    case 'block-size': return [['height', value]];
    case 'min-inline-size': return [['min-width', value]];
    case 'max-inline-size': return [['max-width', value]];
    case 'min-block-size': return [['min-height', value]];
    case 'max-block-size': return [['max-height', value]];
    case 'border': case 'border-top': case 'border-right': case 'border-bottom': case 'border-left':
    case 'border-inline': case 'border-block': case 'border-inline-start': case 'border-inline-end': case 'border-block-start': case 'border-block-end': {
      const { width, style, color } = borderParts(value);
      const sides = property === 'border' ? SIDES
        : property === 'border-inline' ? ['left', 'right'] : property === 'border-block' ? ['top', 'bottom']
        : property === 'border-inline-start' ? ['left'] : property === 'border-inline-end' ? ['right']
        : property === 'border-block-start' ? ['top'] : property === 'border-block-end' ? ['bottom']
        : [property.slice(7)];
      return sides.flatMap((side) => [[`border-${side}-width`, width], [`border-${side}-style`, style], [`border-${side}-color`, color]]);
    }
    case 'border-width': case 'border-style': case 'border-color': {
      const sides = boxSides(value);
      const kind = property.slice(7);
      return SIDES.map((side, i) => [`border-${side}-${kind}`, sides[i]]);
    }
    case 'border-inline-width': case 'border-inline-color': case 'border-inline-style': {
      const [a, b = a] = splitValue(value);
      const kind = property.split('-')[2];
      return [[`border-left-${kind}`, a], [`border-right-${kind}`, b]];
    }
    case 'border-block-width': case 'border-block-color': case 'border-block-style': {
      const [a, b = a] = splitValue(value);
      const kind = property.split('-')[2];
      return [[`border-top-${kind}`, a], [`border-bottom-${kind}`, b]];
    }
    case 'border-radius': {
      const [horizontal] = value.split('/');
      const parts = splitValue(horizontal);
      const [a, b = a, c = a, d = b] = parts;
      return CORNERS.map((corner, i) => [`border-${corner}-radius`, [a, b, c, d][i]]);
    }
    case 'border-start-start-radius': return [['border-top-left-radius', value]];
    case 'border-start-end-radius': return [['border-top-right-radius', value]];
    case 'border-end-start-radius': return [['border-bottom-left-radius', value]];
    case 'border-end-end-radius': return [['border-bottom-right-radius', value]];
    case 'gap': case 'grid-gap': {
      const [row, column = row] = splitValue(value);
      return [['row-gap', row], ['column-gap', column]];
    }
    case 'grid-row-gap': return [['row-gap', value]];
    case 'grid-column-gap': return [['column-gap', value]];
    case 'flex': return flex(value);
    case 'flex-flow': {
      const out = [];
      for (const part of splitValue(value)) {
        if (/wrap/.test(part)) out.push(['flex-wrap', part]);
        else out.push(['flex-direction', part]);
      }
      return out;
    }
    case 'place-items': { const [a, b = a] = splitValue(value); return [['align-items', a], ['justify-items', b]]; }
    case 'place-content': { const [a, b = a] = splitValue(value); return [['align-content', a], ['justify-content', b]]; }
    case 'place-self': { const [a, b = a] = splitValue(value); return [['align-self', a], ['justify-self', b]]; }
    case 'overflow': { const [x, y = x] = splitValue(value); return [['overflow-x', x], ['overflow-y', y]]; }
    case 'background': return background(value);
    case 'font': return font(value);
    case 'text-decoration': {
      const out = [['text-decoration-line', 'none']];
      for (const part of splitValue(value)) {
        if (/^(none|underline|overline|line-through|blink)$/.test(part)) out[0][1] = out[0][1] === 'none' ? part : `${out[0][1]} ${part}`;
        else if (/^(solid|double|dotted|dashed|wavy)$/.test(part)) out.push(['text-decoration-style', part]);
        else if (parseColor(part)) out.push(['text-decoration-color', part]);
      }
      return out;
    }
    case 'mask': case '-webkit-mask': {
      const image = /url\(\s*(['"]?)(.*?)\1\s*\)/.exec(value);
      return [['mask-image', image ? `url("${image[2]}")` : 'none']];
    }
    case '-webkit-mask-image': return [['mask-image', value]];
    case 'container': {
      const [name, type = 'normal'] = value.split('/').map((part) => part.trim());
      return [['container-name', name || 'none'], ['container-type', type]];
    }
    case 'list-style': return [['list-style-type', splitValue(value).find((p) => !/^(inside|outside)$/.test(p) && !p.startsWith('url(')) ?? 'disc']];
    case 'outline': case 'outline-offset': case 'transition': case 'animation': case 'will-change': case 'cursor': case 'user-select':
    case 'touch-action': case 'pointer-events': case 'scroll-behavior': case 'scroll-margin': case 'scroll-padding': case 'contain':
    case 'content-visibility': case 'appearance': case '-webkit-appearance': case 'accent-color': case 'caret-color': case 'resize':
      return [[property, value]];
    default:
      return [[property, value]];
  }
}

const LONGHANDS = {
  margin: SIDES.map((s) => `margin-${s}`),
  padding: SIDES.map((s) => `padding-${s}`),
  inset: SIDES,
  border: SIDES.flatMap((s) => [`border-${s}-width`, `border-${s}-style`, `border-${s}-color`]),
  'border-radius': CORNERS.map((c) => `border-${c}-radius`),
  'border-color': SIDES.map((s) => `border-${s}-color`),
  'border-width': SIDES.map((s) => `border-${s}-width`),
  'border-style': SIDES.map((s) => `border-${s}-style`),
  gap: ['row-gap', 'column-gap'],
  flex: ['flex-grow', 'flex-shrink', 'flex-basis'],
  background: ['background-color', 'background-image'],
  font: ['font-style', 'font-weight', 'font-size', 'line-height', 'font-family'],
  overflow: ['overflow-x', 'overflow-y'],
};

function borderParts(value) {
  let width = 'medium';
  let style = 'none';
  let color = 'currentcolor';
  if (value === 'none' || value === '0') return { width: '0', style: 'none', color };
  for (const part of splitValue(value)) {
    if (BORDER_STYLES.has(part)) style = part;
    else if (/^(thin|medium|thick)$/.test(part) || /^-?[\d.]/.test(part) || /^(calc|min|max|clamp)\(/.test(part)) width = part;
    else color = part;
  }
  return { width, style, color };
}

function flex(value) {
  const parts = splitValue(value);
  if (value === 'none') return [['flex-grow', '0'], ['flex-shrink', '0'], ['flex-basis', 'auto']];
  if (value === 'auto') return [['flex-grow', '1'], ['flex-shrink', '1'], ['flex-basis', 'auto']];
  if (parts.length === 1 && /^[\d.]+$/.test(parts[0])) return [['flex-grow', parts[0]], ['flex-shrink', '1'], ['flex-basis', '0%']];
  if (parts.length === 1) return [['flex-grow', '1'], ['flex-shrink', '1'], ['flex-basis', parts[0]]];
  if (parts.length === 2) {
    return /^[\d.]+$/.test(parts[1])
      ? [['flex-grow', parts[0]], ['flex-shrink', parts[1]], ['flex-basis', '0%']]
      : [['flex-grow', parts[0]], ['flex-shrink', '1'], ['flex-basis', parts[1]]];
  }
  return [['flex-grow', parts[0]], ['flex-shrink', parts[1]], ['flex-basis', parts[2]]];
}

function background(value) {
  // Only the color draws natively; a gradient contributes its first color.
  const layers = splitValue(value, ',');
  const last = layers[layers.length - 1] ?? '';
  let color = 'transparent';
  let image = 'none';
  for (const part of splitValue(last)) {
    if (parseColor(part)) color = part;
    else if (/gradient\(|url\(/.test(part)) image = part;
  }
  // Every layer's image (gradients stack), not only the last one's.
  const images = layers.map((layer) => splitValue(layer).find((part) => /gradient\(|url\(/.test(part))).filter(Boolean);
  if (images.length) image = images.join(', ');
  if (color === 'transparent' && image !== 'none') {
    const m = /gradient\((.*)\)$/s.exec(images[0] ?? image);
    const stop = m && splitValue(m[1], ',').map((s) => splitValue(s)[0]).find((s) => parseColor(s));
    if (stop) return [['background-color', stop], ['background-image', image]];
  }
  return [['background-color', color], ['background-image', image]];
}

function font(value) {
  if (/^(caption|icon|menu|message-box|small-caption|status-bar|system-ui)$/.test(value)) return [['font-family', 'system-ui']];
  const parts = splitValue(value);
  let style = 'normal';
  let weight = 'normal';
  let size = 'medium';
  let lineHeight = 'normal';
  let i = 0;
  for (; i < parts.length; i++) {
    const p = parts[i];
    if (/^(italic|oblique)$/.test(p)) style = p;
    else if (/^(bold|bolder|lighter|\d{3})$/.test(p)) weight = p;
    else if (p === 'normal' || /^(small-caps)$/.test(p)) continue;
    else break;
  }
  const sizePart = parts[i] ?? 'medium';
  const [s, lh] = sizePart.split('/');
  size = s;
  if (lh) lineHeight = lh;
  else if (parts[i + 1] === '/') { lineHeight = parts[i + 2]; i += 2; }
  const family = parts.slice(i + 1).join(' ');
  return [['font-style', style], ['font-weight', weight], ['font-size', size], ['line-height', lineHeight], ['font-family', family || 'inherit']];
}

/** Properties a child inherits from its parent when it doesn't set them. */
export const INHERITED = new Set([
  'color', 'font-family', 'font-size', 'font-style', 'font-weight', 'font-variant', 'font-variant-numeric', 'line-height',
  'letter-spacing', 'word-spacing', 'text-align', 'text-transform', 'text-indent', 'white-space', 'visibility', 'direction',
  'list-style-type', 'cursor', 'text-shadow', 'tab-size', 'hyphens', 'overflow-wrap', 'word-break', 'quotes', 'caret-color',
  'accent-color', 'color-scheme', 'text-wrap', 'font-feature-settings', 'pointer-events', 'user-select', '-webkit-text-fill-color',
]);
