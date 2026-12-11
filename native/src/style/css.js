// A stylesheet parser for the native style engine: rules with their selectors and declarations,
// and the at-rules a component's stylesheet uses around them — @layer (blocks and the order
// statement), @scope, @media, @supports and nesting. @keyframes, @font-face and @property are
// read past; @container rules never apply (a phone renders no container queries).

import { parseSelector } from '../dom/selectors.js';
import { parseDeclarations } from '../dom/nodes.js';

/**
 * Parse `css` into `{ rules, layers }`: each rule is `{ selector, text, declarations, layer,
 * scope, media, supports, order }`, and `layers` lists the layer names in the order they were
 * first named.
 */
export function parseStylesheet(css, origin = 0) {
  const text = stripComments(css);
  const layers = [];
  const rules = [];
  const state = { order: 0, anonymous: 0, keyframes: new Map() };
  parseBlock(text, { layer: null, scope: null, media: [], supports: true, parents: null }, layers, rules, state, origin);
  return { rules, layers, keyframes: state.keyframes };
}

function stripComments(css) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < css.length) {
    const c = css[i];
    if (quote) {
      out += c;
      if (c === '\\') { out += css[i + 1] ?? ''; i += 2; continue; }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; out += c; i++; continue; }
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? css.length : end + 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Split a block's body into statements: `prelude { body }` or `prelude;`. */
function* statements(text) {
  let i = 0;
  const n = text.length;
  while (i < n) {
    let start = i;
    let quote = null;
    let paren = 0;
    while (i < n) {
      const c = text[i];
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; i++; continue; }
      if (c === '"' || c === "'") { quote = c; i++; continue; }
      if (c === '(') paren++;
      else if (c === ')') paren--;
      else if (paren === 0 && (c === '{' || c === ';' || c === '}')) break;
      i++;
    }
    const prelude = text.slice(start, i).trim();
    if (i >= n) { if (prelude) yield { prelude, body: null }; break; }
    if (text[i] === ';' || text[i] === '}') {
      i++;
      if (prelude) yield { prelude, body: null };
      continue;
    }
    // A block: find its matching brace.
    let depth = 1;
    const bodyStart = ++i;
    quote = null;
    while (i < n && depth > 0) {
      const c = text[i];
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      i++;
    }
    yield { prelude, body: text.slice(bodyStart, i - 1) };
  }
}

function layerName(parentLayer, name) {
  return parentLayer ? `${parentLayer}.${name}` : name;
}

function declareLayer(layers, name) {
  // A sublayer comes before its parent's own rules: `a.b` sorts within `a`.
  if (!layers.includes(name)) layers.push(name);
}

function parseBlock(text, context, layers, rules, state, origin) {
  for (const { prelude, body } of statements(text)) {
    if (prelude.startsWith('@')) {
      const at = /^@([\w-]+)\s*(.*)$/s.exec(prelude);
      const name = at?.[1].toLowerCase();
      const rest = at?.[2].trim() ?? '';
      if (name === 'layer') {
        if (body === null) {
          for (const layer of rest.split(',').map((s) => s.trim()).filter(Boolean)) declareLayer(layers, layerName(context.layer, layer));
        } else {
          const layer = layerName(context.layer, rest || `__anonymous${state.anonymous++}`);
          declareLayer(layers, layer);
          parseBlock(body, { ...context, layer }, layers, rules, state, origin);
        }
        continue;
      }
      if (body === null) continue; // @import, @charset, @namespace
      if (name === 'media') {
        parseBlock(body, { ...context, media: [...context.media, rest] }, layers, rules, state, origin);
        continue;
      }
      if (name === 'supports') {
        parseBlock(body, { ...context, supports: context.supports && supports(rest) }, layers, rules, state, origin);
        continue;
      }
      if (name === 'scope') {
        const m = /^(?:\(([^)]*)\))?\s*(?:to\s*\(([^)]*)\))?$/s.exec(rest);
        const scope = {
          root: m?.[1] ? safeSelector(m[1]) : null,
          limit: m?.[2] ? safeSelector(m[2]) : null,
        };
        parseBlock(body, { ...context, scope }, layers, rules, state, origin);
        continue;
      }
      if (name === 'container') {
        // `@container [name] (condition)`: matched against the nearest query container.
        const m = /^([a-zA-Z_][\w-]*)?\s*(.*)$/s.exec(rest);
        const named = m?.[1] && !/^(not|and|or)$/.test(m[1]) ? m[1] : null;
        const condition = named ? m[2] : rest;
        parseBlock(body, { ...context, containers: [...(context.containers ?? []), { name: named, query: condition.trim() }] }, layers, rules, state, origin);
        continue;
      }
      if (name === 'starting-style') {
        // Where a transition starts from when the element is first styled.
        parseBlock(body, { ...context, starting: true }, layers, rules, state, origin);
        continue;
      }
      if (name === 'keyframes' || name === '-webkit-keyframes') {
        const frames = [];
        for (const frame of statements(body)) {
          if (frame.body === null) continue;
          const declarations = parseDeclarations(frame.body);
          for (const selector of frame.prelude.split(',').map((part) => part.trim().toLowerCase())) {
            const offset = selector === 'from' ? 0 : selector === 'to' ? 1 : /^[\d.]+%$/.test(selector) ? parseFloat(selector) / 100 : null;
            if (offset !== null) frames.push({ offset, declarations });
          }
        }
        frames.sort((a, b) => a.offset - b.offset);
        state.keyframes.set(rest.replace(/^["']|["']$/g, ''), frames);
        continue;
      }
      // @font-face, @property, @page …: nothing a phone applies.
      continue;
    }
    if (body === null) continue;
    addRule(prelude, body, context, layers, rules, state, origin);
  }
}

function addRule(prelude, body, context, layers, rules, state, origin) {
  // Nesting: the parent's selectors stand for `&` (or come first, with a descendant combinator).
  let selectorText = prelude;
  if (context.parents) {
    selectorText = splitList(prelude)
      .map((part) => {
        const own = part.trim();
        return context.parents
          .map((parent) => (own.includes('&') ? own.replaceAll('&', `:is(${parent})`) : `:is(${parent}) ${own}`))
          .join(', ');
      })
      .join(', ');
  }
  // Declarations and nested rules share the body.
  const nested = [];
  let declarationsText = '';
  for (const piece of statementsWithDeclarations(body)) {
    if (piece.body === null) declarationsText += `${piece.prelude};`;
    else nested.push(piece);
  }
  const selector = safeSelector(selectorText);
  if (selector) {
    const declarations = parseDeclarations(declarationsText);
    if (declarations.length) {
      rules.push({
        selector, text: selectorText, declarations, layer: context.layer, scope: context.scope,
        media: context.media, supports: context.supports, containers: context.containers ?? null, order: state.order++, origin,
        ...(context.starting ? { starting: true } : {}),
      });
    }
  }
  for (const piece of nested) {
    const child = { ...context, parents: splitList(selectorText) };
    if (piece.prelude.startsWith('@')) parseBlock(`${piece.prelude}{${piece.body}}`, child, layers, rules, state, origin);
    else addRule(piece.prelude, piece.body, child, layers, rules, state, origin);
  }
}

// Like statements(), but a declaration's value can't open a block, so `a: b;` stays one piece.
function* statementsWithDeclarations(text) {
  yield* statements(text);
}

function splitList(text) {
  const out = [];
  let depth = 0;
  let start = 0;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { out.push(text.slice(start, i)); start = i + 1; }
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

function safeSelector(text) {
  try {
    return parseSelector(text.trim());
  } catch {
    return null;
  }
}

// @supports: what the native engine draws. Properties it doesn't know don't count as supported.
const SUPPORTED = new Set(['display', 'gap', 'color', 'background-color', 'border-radius', 'aspect-ratio', 'inset', 'flex', 'flex-wrap', 'opacity', 'transform']);
function supports(condition) {
  const c = condition.trim();
  if (c.startsWith('not ')) return !supports(c.slice(4));
  if (/\)\s+and\s+\(/.test(c)) return c.split(/\)\s+and\s+\(/).every((part) => supports(`(${part.replace(/^\(|\)$/g, '')})`));
  if (/\)\s+or\s+\(/.test(c)) return c.split(/\)\s+or\s+\(/).some((part) => supports(`(${part.replace(/^\(|\)$/g, '')})`));
  const m = /^\(\s*([\w-]+)\s*:\s*(.+)\)$/.exec(c);
  if (!m) return false; // selector(), font-tech() …
  const [, property, value] = m;
  if (/color-mix|oklch|oklab|lab\(|lch\(/.test(value)) return true;
  if (property === 'display') return /^(flex|block|none|grid|inline-flex|inline-block)$/.test(value.trim());
  return SUPPORTED.has(property);
}
