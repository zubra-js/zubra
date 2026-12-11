// An HTML fragment parser for the native DOM. It reads what the compiler writes into templates
// and what scripts assign to innerHTML: elements, attributes, text with character references,
// comments (the runtime's `<!--[-->` markers) and processing instructions (`<?zb ?>`). It keeps
// HTML's void and raw-text elements and closes the elements HTML closes implicitly (a `<p>`
// before a block, an `<li>` before the next `<li>`), but it is not a full HTML5 tree builder.

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp']);
const CLOSES_P = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);
const IMPLIED = {
  li: ['li'], dt: ['dt', 'dd'], dd: ['dt', 'dd'], option: ['option'], optgroup: ['optgroup', 'option'],
  tr: ['tr', 'td', 'th'], td: ['td', 'th'], th: ['td', 'th'], thead: ['tbody', 'tfoot'], tbody: ['thead', 'tbody', 'tr', 'td', 'th'], tfoot: ['tbody', 'tr', 'td', 'th'],
};
const SVG = 'http://www.w3.org/2000/svg';

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™',
  hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•',
  middot: '·', times: '×', divide: '÷', minus: '−', plusmn: '±', deg: '°', euro: '€', pound: '£',
  yen: '¥', cent: '¢', sect: '§', para: '¶', laquo: '«', raquo: '»', larr: '←', rarr: '→', uarr: '↑',
  darr: '↓', harr: '↔', check: '✓', cross: '✗', star: '☆', hearts: '♥', zwj: '‍', zwnj: '‌',
  thinsp: ' ', ensp: ' ', emsp: ' ', shy: '­', frac12: '½', frac14: '¼', frac34: '¾',
};

/** Decode character references in text. */
export function decode(text) {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);?/gi, (whole, ref) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return NAMED[ref] ?? NAMED[ref.toLowerCase()] ?? whole;
  });
}

/** Parse `html` and append what it holds to `parent` (an element or fragment of `doc`). */
export function parseInto(parent, html, doc) {
  const stack = [parent];
  const top = () => stack[stack.length - 1];
  const into = () => {
    const t = top();
    return t.localName === 'template' && t.content ? t.content : t;
  };
  const closeTo = (name) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (stack[i].localName === name) { stack.length = i; return true; }
    }
    return false;
  };
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1 || lt > i) {
      const end = lt === -1 ? n : lt;
      into().appendChild(doc.createTextNode(decode(html.slice(i, end))));
      i = end;
      continue;
    }
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      const stop = end === -1 ? n : end;
      into().appendChild(doc.createComment(html.slice(i + 4, stop)));
      i = stop + 3;
      continue;
    }
    if (html.startsWith('<?', i)) {
      const end = html.indexOf('>', i);
      const body = html.slice(i + 2, end === -1 ? n : end).replace(/\?$/, '');
      const space = body.search(/\s/);
      const target = space === -1 ? body : body.slice(0, space);
      into().appendChild(doc.createProcessingInstruction(target, space === -1 ? '' : body.slice(space + 1).trim()));
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (html.startsWith('<!', i)) {
      const end = html.indexOf('>', i);
      i = end === -1 ? n : end + 1; // doctype, CDATA
      continue;
    }
    if (html[i + 1] === '/') {
      const end = html.indexOf('>', i);
      const name = html.slice(i + 2, end === -1 ? n : end).trim().toLowerCase();
      if (name === 'p' && !stack.some((e, k) => k > 0 && e.localName === 'p')) {
        into().appendChild(doc.createElement('p')); // `</p>` alone makes an empty paragraph
      } else closeTo(name);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (!/[a-zA-Z]/.test(html[i + 1] ?? '')) {
      into().appendChild(doc.createTextNode('<'));
      i++;
      continue;
    }
    // A start tag.
    let j = i + 1;
    while (j < n && !/[\s/>]/.test(html[j])) j++;
    const rawName = html.slice(i + 1, j);
    const name = rawName.toLowerCase();
    const attributes = [];
    let selfClosing = false;
    for (;;) {
      while (j < n && /\s/.test(html[j])) j++;
      if (j >= n) break;
      if (html[j] === '>') { j++; break; }
      if (html[j] === '/' && html[j + 1] === '>') { selfClosing = true; j += 2; break; }
      if (html[j] === '/') { j++; continue; }
      let k = j;
      while (k < n && !/[\s=/>]/.test(html[k])) k++;
      const attr = html.slice(j, k);
      j = k;
      while (j < n && /\s/.test(html[j])) j++;
      let value = '';
      if (html[j] === '=') {
        j++;
        while (j < n && /\s/.test(html[j])) j++;
        const quote = html[j];
        if (quote === '"' || quote === "'") {
          const end = html.indexOf(quote, j + 1);
          value = html.slice(j + 1, end === -1 ? n : end);
          j = end === -1 ? n : end + 1;
        } else {
          let e = j;
          while (e < n && !/[\s>]/.test(html[e])) e++;
          value = html.slice(j, e);
          j = e;
        }
      }
      if (attr) attributes.push([attr, decode(value)]);
    }
    // Close what this start tag closes implicitly.
    const current = top().localName;
    if (current === 'p' && CLOSES_P.has(name)) closeTo('p');
    const implied = IMPLIED[name];
    if (implied) {
      for (let s = stack.length - 1; s > 0; s--) {
        const open = stack[s].localName;
        if (implied.includes(open)) { stack.length = s; break; }
        if (['ul', 'ol', 'table', 'select', 'dl', 'tbody', 'thead', 'tfoot', 'tr', 'datalist'].includes(open)) break;
      }
    }
    const parentNode = into();
    const inSvg = name === 'svg' || (parentNode.namespaceURI === SVG && parentNode.localName !== 'foreignobject');
    const element = inSvg ? doc.createElementNS(SVG, rawName) : doc.createElement(name);
    for (const [attr, value] of attributes) element.setAttribute(attr, value);
    parentNode.appendChild(element);
    i = j;
    if (RAW.has(name) && !selfClosing) {
      const close = html.toLowerCase().indexOf(`</${name}`, i);
      const end = close === -1 ? n : close;
      const text = html.slice(i, end);
      if (text) element.appendChild(doc.createTextNode(name === 'textarea' || name === 'title' ? decode(text) : text));
      const gt = html.indexOf('>', end);
      i = gt === -1 ? n : gt + 1;
      continue;
    }
    if (!(VOID.has(name) && !inSvg) && !(selfClosing && inSvg) && !(selfClosing && name.includes('-') && false)) {
      stack.push(element);
    }
  }
}

const escapeText = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
const escapeAttribute = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/ /g, '&nbsp;');

/** Serialize a node's children (innerHTML) or the node (outerHTML). */
export function serialize(node, outer) {
  if (!outer) return node.childNodes.map((child) => serialize(child, true)).join('');
  switch (node.nodeType) {
    case 3: {
      const parent = node.parentNode?.localName;
      return parent && RAW.has(parent) && parent !== 'textarea' && parent !== 'title' ? node.data : escapeText(node.data);
    }
    case 8: return `<!--${node.data}-->`;
    case 7: return `<?${node.target}${node.data ? ` ${node.data}` : ''}?>`;
    case 11: return serialize(node, false);
    case 1: {
      const name = node.namespaceURI === SVG ? node.tagName : node.localName;
      const attrs = node.attributes.map((a) => (a.value === '' ? ` ${a.name}=""` : ` ${a.name}="${escapeAttribute(a.value)}"`)).join('');
      if (VOID.has(node.localName) && node.namespaceURI !== SVG) return `<${name}${attrs}>`;
      const inner = node.localName === 'template' && node.content ? serialize(node.content, false) : serialize(node, false);
      return `<${name}${attrs}>${inner}</${name}>`;
    }
    default: return '';
  }
}
