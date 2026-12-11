import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './support/setup.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { DocumentView } from '../src/react-native/render.js';
import { usePickerLibraries, formatDateValue, parseDateValue } from '../src/react-native/pickers.js';
import { StyleEngine } from '../src/style/index.js';
import { formEntries } from '../src/dom/nodes.js';

const textOf = (instance) => (typeof instance === 'string' ? instance.replace('\u200a', '') : (instance.children ?? []).map(textOf).join(''));

// Stand-ins for the phone's pickers.
const DatePicker = (props) => React.createElement('DateTimePicker', props);
const chosen = [{ uri: 'file:///cache/plan.pdf', name: 'plan.pdf', mimeType: 'application/pdf', size: 1234 }];
const documents = { calls: [], async getDocumentAsync(options) { this.calls.push(options); return { canceled: false, assets: chosen }; } };
usePickerLibraries({ date: { default: DatePicker }, documents, images: null });

async function draw(html) {
  document.body.innerHTML = html;
  const events = [];
  for (const input of document.querySelectorAll('input')) {
    input.addEventListener('input', () => events.push(`input ${input.name}`));
    input.addEventListener('change', () => events.push(`change ${input.name}`));
  }
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine: new StyleEngine(document) })); });
  return { renderer, events };
}

test('dates and times round-trip through the input’s value formats', () => {
  const date = new Date(2026, 0, 15, 9, 5);
  assert.equal(formatDateValue('date', date), '2026-01-15');
  assert.equal(formatDateValue('time', date), '09:05');
  assert.equal(formatDateValue('datetime-local', date), '2026-01-15T09:05');
  assert.equal(formatDateValue('month', date), '2026-01');
  assert.equal(parseDateValue('datetime-local', '2026-01-15T09:05').getTime(), date.getTime());
});

test('a date input opens the phone’s date picker; picking sets the value and fires input and change', async () => {
  const { renderer, events } = await draw('<form><input type="date" name="due" value="2026-01-10" min="2026-01-01"></form>');
  const button = renderer.root.findAll((n) => n.type === 'Pressable' && n.props.testID === 'due')[0];
  assert.match(textOf(button), /2026/);
  await act(async () => { button.props.onPress(); });
  const picker = renderer.root.findByType('DateTimePicker');
  assert.equal(picker.props.mode, 'date');
  assert.equal(picker.props.minimumDate.getDate(), 1);
  await act(async () => { picker.props.onChange({ type: 'set' }, new Date(2026, 1, 3)); await settle(); });
  assert.equal(document.querySelector('input').value, '2026-02-03');
  assert.deepEqual(events, ['input due', 'change due']);
  assert.equal(renderer.root.findAll((n) => n.type === 'DateTimePicker').length, 0, 'closed');
  renderer.unmount();
});

test('a date and time is picked in two steps on Android', async () => {
  const { renderer } = await draw('<input type="datetime-local" name="at">');
  await act(async () => { renderer.root.findAll((n) => n.type === 'Pressable' && n.props.testID === 'at')[0].props.onPress(); });
  await act(async () => { renderer.root.findByType('DateTimePicker').props.onChange({ type: 'set' }, new Date(2026, 4, 2)); });
  const timePicker = renderer.root.findByType('DateTimePicker');
  assert.equal(timePicker.props.mode, 'time');
  await act(async () => { timePicker.props.onChange({ type: 'set' }, new Date(2000, 0, 1, 14, 30)); });
  assert.equal(document.querySelector('input').value, '2026-05-02T14:30');
  renderer.unmount();
});

test('a file input opens the document picker; the file goes into the form', async () => {
  const { renderer, events } = await draw('<form enctype="multipart/form-data"><input type="file" name="attachment" accept="application/pdf"><input name="note" value="hi"></form>');
  const button = renderer.root.findAll((n) => n.type === 'Pressable' && n.props.testID === 'attachment')[0];
  assert.match(textOf(button), /No file chosen/);
  await act(async () => { await button.props.onPress(); await settle(); });
  assert.deepEqual(documents.calls[0].type, ['application/pdf']);
  const input = document.querySelector('input[type=file]');
  assert.equal(input.files.length, 1);
  assert.equal(input.files[0].name, 'plan.pdf');
  assert.equal(input.value, 'C:\\fakepath\\plan.pdf');
  assert.ok(events.includes('change attachment'));
  const entries = formEntries(document.querySelector('form'));
  assert.equal(entries[0][0], 'attachment');
  assert.equal(entries[0][1].uri, 'file:///cache/plan.pdf');
  assert.match(textOf(renderer.root.findAll((n) => n.type === 'Pressable' && n.props.testID === 'attachment')[0]), /plan\.pdf/);
  renderer.unmount();
});

test('a color input picks from a palette; a range steps within its bounds', async () => {
  const { renderer } = await draw('<input type="color" name="c" value="#ffffff"><input type="range" name="r" min="0" max="10" step="5" value="5">');
  await act(async () => { renderer.root.findAll((n) => n.type === 'Pressable' && n.props.testID === 'c')[0].props.onPress(); });
  const red = renderer.root.findAll((n) => n.type === 'Pressable' && n.props.accessibilityLabel === '#dc2626')[0];
  await act(async () => { red.props.onPress(); });
  assert.equal(document.querySelector('[name=c]').value, '#dc2626');
  const more = renderer.root.findAll((n) => n.type === 'Pressable' && n.props.accessibilityLabel === 'More')[0];
  await act(async () => { more.props.onPress(); });
  await act(async () => { renderer.root.findAll((n) => n.type === 'Pressable' && n.props.accessibilityLabel === 'More')[0].props.onPress(); });
  assert.equal(document.querySelector('[name=r]').value, '10', 'no further than max');
  renderer.unmount();
});

test('without a date picker in the app, a date is typed', async () => {
  usePickerLibraries({ date: null });
  const { renderer } = await draw('<input type="date" name="d">');
  const field = renderer.root.findAll((n) => n.type === 'TextInput')[0];
  assert.equal(field.props.placeholder, 'YYYY-MM-DD');
  usePickerLibraries({ date: { default: DatePicker } });
  renderer.unmount();
});
