import { test } from 'node:test';
import assert from 'node:assert/strict';
import './support/setup.js';
import { formEntries } from '../src/dom/nodes.js';

test('a form submits what a browser would: named, enabled, checked controls and the submitter', () => {
  document.body.innerHTML = `
    <form>
      <input name="title" value="Call Dale">
      <input name="note" value="off" disabled>
      <input value="nameless">
      <input type="checkbox" name="urgent" value="yes">
      <input type="checkbox" name="billable" checked>
      <input type="radio" name="when" value="today"><input type="radio" name="when" value="later" checked>
      <select name="priority"><option>low</option><option selected>high</option></select>
      <textarea name="body">Hi</textarea>
      <button name="go" value="save">Save</button><button name="other" value="x">Other</button>
    </form>`;
  const form = document.querySelector('form');
  form.querySelector('[name=title]').value = 'Call Dale today';
  const entries = formEntries(form, form.querySelector('[name=go]'));
  assert.deepEqual(entries, [['title', 'Call Dale today'], ['billable', 'on'], ['when', 'later'], ['priority', 'high'], ['body', 'Hi'], ['go', 'save']]);
});

test('clicks: a checkbox toggles and fires input and change; a submit button submits its form unless the submit is cancelled', () => {
  document.body.innerHTML = '<form><input type="checkbox" name="a"><input name="t" required><button>Go</button></form>';
  const form = document.querySelector('form');
  const box = form.querySelector('[type=checkbox]');
  const seen = [];
  box.addEventListener('input', () => seen.push('input'));
  box.addEventListener('change', () => seen.push('change'));
  box.click();
  assert.equal(box.checked, true);
  assert.deepEqual(seen, ['input', 'change']);
  const submitted = [];
  document._submit = (f, submitter) => submitted.push(submitter.textContent);
  form.querySelector('button').click();
  assert.deepEqual(submitted, [], 'a required field is empty: no submit');
  form.querySelector('[name=t]').value = 'x';
  form.addEventListener('submit', (event) => event.preventDefault(), { once: true });
  form.querySelector('button').click();
  assert.deepEqual(submitted, [], 'cancelled');
  form.querySelector('button').click();
  assert.deepEqual(submitted, ['Go']);
});

test('custom elements upgrade when defined, run their reactions, and parse templates inertly', () => {
  const log = [];
  class Late extends HTMLElement {
    static observedAttributes = ['mode'];
    connectedCallback() { log.push(`connected ${this.getAttribute('mode')}`); }
    attributeChangedCallback(name, old, value) { log.push(`${name}: ${old} → ${value}`); }
  }
  document.body.innerHTML = '<late-one mode="a"></late-one><template><late-one mode="t"></late-one></template>';
  customElements.define('late-one', Late);
  assert.ok(document.querySelector('late-one') instanceof Late);
  assert.ok(!(document.querySelector('template').content.firstChild instanceof Late), 'a template’s content stays inert');
  document.querySelector('late-one').setAttribute('mode', 'b');
  assert.deepEqual(log, ['mode: null → a', 'connected a', 'mode: a → b']);
  const copy = document.importNode(document.querySelector('template').content, true);
  assert.ok(copy.firstChild instanceof Late, 'importing it upgrades');
});

test('events bubble and capture through the tree, and leave a shadow root only when composed', () => {
  document.body.innerHTML = '<div id="outer"><span id="inner"></span></div>';
  const order = [];
  const outer = document.getElementById('outer');
  const inner = document.getElementById('inner');
  outer.addEventListener('ping', () => order.push('outer capture'), true);
  outer.addEventListener('ping', () => order.push('outer bubble'));
  inner.addEventListener('ping', () => order.push('inner'));
  inner.dispatchEvent(new Event('ping', { bubbles: true }));
  assert.deepEqual(order, ['outer capture', 'inner', 'outer bubble']);
  order.length = 0;
  inner.dispatchEvent(new Event('ping'));
  assert.deepEqual(order, ['outer capture', 'inner'], 'no bubbling unless asked');
  const root = inner.attachShadow({ mode: 'open' });
  root.innerHTML = '<b></b>';
  const heard = [];
  outer.addEventListener('deep', (event) => heard.push(event.target.id));
  root.firstChild.dispatchEvent(new Event('deep', { bubbles: true }));
  root.firstChild.dispatchEvent(new Event('deep', { bubbles: true, composed: true }));
  assert.deepEqual(heard, ['inner'], 'only the composed one, retargeted to the host');
});

test('install works where the platform made window and self read-only (React Native 0.88)', async () => {
  const { install } = await import('../src/dom/window.js');
  const target = {};
  for (const name of ['window', 'self']) Object.defineProperty(target, name, { value: target, writable: false, configurable: false, enumerable: true });
  Object.defineProperty(target, 'fixedByPlatform', { value: 1, writable: false, configurable: false });
  const window = install({ url: 'https://ro.example/', target });
  assert.equal(window, target);
  assert.equal(target.window, target);
  assert.equal(target.document.location.href, 'https://ro.example/');
  assert.equal(typeof target.customElements.define, 'function');
});
