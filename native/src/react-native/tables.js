// A table's columns. React Native has no tables, and rows laid out by themselves don't agree on
// their columns, so each column's narrowest (its longest word) and widest (its longest cell, on
// one line) is worked out from what's in it, and the room shared out as the web's automatic
// table layout does. A table that can't be made narrow enough scrolls sideways.

import { viewStyle, textLayout, displayOf } from '../style/native.js';

const NARROW = /[iljtfrI.,:;'’|!()[\]\s-]/;
const WIDE = /[mwMW@%—…]/;
const CAPITAL = /[A-Z0-9$#&?_+=<>~]/;

/** About how wide a text is: a little over, so that a word isn't broken. */
export function textWidth(text, computed) {
  const size = computed.fontSize;
  const weight = computed.values.get('font-weight');
  const mono = /monospace|menlo|consolas|courier/i.test(computed.values.get('font-family') ?? '');
  let ems = 0;
  for (const char of text) ems += mono ? 0.61 : NARROW.test(char) ? 0.32 : WIDE.test(char) ? 0.9 : CAPITAL.test(char) ? 0.65 : 0.56;
  return ems * size * (weight === 'bold' || Number(weight) >= 600 ? 1.06 : 1) + (parseFloat(computed.values.get('letter-spacing')) || 0) * text.length;
}

const num = (value) => (typeof value === 'number' ? value : 0);

/**
 * The narrowest and widest of each of a table's columns, or null when it isn't laid out as one
 * (its rows made into cards). `kids(node)` are the nodes an element shows; `styleOf(node,
 * parent)` an element's computed style; `pseudoOf(node, computed, which)` its ::before or ::after.
 */
export function measureColumns(table, computed, engine, { kids, styleOf, pseudoOf }) {
  const columns = [];
  const at = (index) => (columns[index] ??= { min: 0, max: 0 });

  /** What's in an element: [narrowest, widest]. */
  const flow = (element, c) => {
    const display = displayOf(c);
    const style = viewStyle(c, engine);
    const isRow = /flex$/.test(display) && !/column/.test(c.values.get('flex-direction') ?? '');
    const gap = isRow ? num(style.columnGap) : 0;
    const whole = textLayout(c)?.numberOfLines === 1;
    let min = 0;
    let max = 0;
    let lineMin = 0;
    let line = 0;
    let count = 0;
    const end = () => { min = Math.max(min, lineMin); max = Math.max(max, line); line = 0; lineMin = 0; count = 0; };
    const add = ([low, high]) => {
      if (!high) return;
      lineMin = isRow && !style.flexWrap ? lineMin + low + (count ? gap : 0) : Math.max(lineMin, low);
      line += high + (count ? gap : 0);
      count++;
    };
    const visit = (nodes, parent) => {
      for (const node of nodes) {
        if (node.nodeType === 3) {
          const text = node.data.replace(/\s+/g, ' ');
          if (!text.trim() && (!line || isRow)) continue;
          add([whole ? textWidth(text.trim(), parent) : Math.max(...text.trim().split(/ |(?<=[-/])/).map((word) => textWidth(word, parent))), textWidth(text, parent)]);
          continue;
        }
        if (node.nodeType !== 1) continue;
        const own = styleOf(node, parent);
        const shown = displayOf(own);
        if (shown === 'none' || /^(absolute|fixed)$/.test(own.values.get('position') ?? '')) continue;
        if (node.localName === 'br') { end(); continue; }
        if (shown === 'contents') { visit(kids(node), own); continue; }
        const block = !isRow && !shown.startsWith('inline');
        if (block) end();
        add(box(node, own));
        if (block) end();
      }
    };
    const generated = (which) => {
      const pseudo = pseudoOf(element, c, which);
      if (!pseudo || pseudo.computed.values.get('position') === 'absolute') return;
      const { width } = viewStyle(pseudo.computed, engine);
      const wide = typeof width === 'number' ? width : textWidth(pseudo.text, pseudo.computed);
      add([wide, wide]);
    };
    generated('before');
    visit(kids(element), c);
    generated('after');
    end();
    return whole ? [max, max] : [min, max];
  };

  /** An element's box, its margins with it: [narrowest, widest]. */
  const box = (element, c) => {
    const style = viewStyle(c, engine);
    const around = num(style.marginLeft) + num(style.marginRight);
    let inner;
    if (typeof style.width === 'number') return [style.width + around, style.width + around];
    switch (element.localName) {
      case 'input': {
        const type = element.getAttribute('type');
        if (type === 'hidden') return [0, 0];
        inner = type === 'checkbox' || type === 'radio' ? [24, 24] : [80, 150];
        break;
      }
      case 'select': {
        const longest = Math.max(0, ...[...element.querySelectorAll('option')].map((option) => textWidth(option.textContent.trim(), c)));
        inner = [72, longest + 48];
        break;
      }
      case 'textarea': inner = [120, 200]; break;
      case 'svg': case 'img': inner = [24, 24]; break;
      default: {
        const inset = num(style.paddingLeft) + num(style.paddingRight) + num(style.borderLeftWidth) + num(style.borderRightWidth);
        inner = flow(element, c).map((width) => width + inset);
      }
    }
    const most = typeof style.maxWidth === 'number' ? style.maxWidth : Infinity;
    return inner.map((width) => Math.max(num(style.minWidth), Math.min(most, width)) + around);
  };

  let rows = 0;
  const row = (nodes, parent, start = 0) => {
    for (const cell of nodes) {
      if (cell.nodeType !== 1) continue;
      const c = styleOf(cell, parent);
      if (displayOf(c) !== 'table-cell') continue;
      const span = Number(cell.getAttribute('colspan')) || 1;
      if (span === 1) {
        const [min, max] = box(cell, c);
        const column = at(start);
        column.min = Math.max(column.min, min);
        column.max = Math.max(column.max, max, min);
      } else at(start + span - 1);
      start += span;
    }
  };
  const walk = (nodes, parent) => {
    for (const node of nodes) {
      if (node.nodeType !== 1) continue;
      const c = styleOf(node, parent);
      const display = displayOf(c);
      if (display === 'table-row') { rows++; row(kids(node), c); }
      else if (/^(table-(row|header|footer)-group|contents)$/.test(display)) walk(kids(node), c);
    }
  };
  walk(kids(table), computed);
  return rows && columns.length ? Array.from(columns, (column) => column ?? { min: 0, max: 0 }) : null;
}

/** How wide each column is in `room`: as wide as the web makes it, and no narrower than its longest word. */
export function shareWidth(columns, room) {
  const min = columns.reduce((sum, c) => sum + c.min, 0);
  const max = columns.reduce((sum, c) => sum + c.max, 0);
  if (min >= room) return columns.map((c) => c.min);
  if (max <= room) return columns.map((c) => c.max + (max ? (room - max) * (c.max / max) : 0));
  return columns.map((c) => c.min + (room - min) * ((c.max - c.min) / (max - min)));
}
