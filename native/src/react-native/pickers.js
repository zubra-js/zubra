// The pickers behind <input type="date|time|datetime-local|month|file|color|range">: the phone's
// own date and time dialogs (@react-native-community/datetimepicker), its document and photo
// pickers (expo-document-picker, expo-image-picker), a palette for colors and a stepper for
// ranges. The libraries are optional: without them a date is typed and a file can't be chosen.
// Each picker sets the input's value (or files) and fires `input` and `change`, as a browser does.

import React from 'react';
import { View, Text, TextInput, Pressable, Modal, Platform, StyleSheet } from 'react-native';
import { InputEvent, Event } from '../dom/events.js';

const h = React.createElement;

// Metro bundles these when the app has them; elsewhere the require fails quietly. Each is in a try
// of its own, right here: Metro counts a require as optional only when it's written inside one.
let dateLibrary = null;
let documentLibrary = null;
let imageLibrary = null;
try {
  dateLibrary = require('@react-native-community/datetimepicker');
} catch { /* not installed */ }
try {
  documentLibrary = require('expo-document-picker');
} catch { /* not installed */ }
try {
  imageLibrary = require('expo-image-picker');
} catch { /* not installed */ }

/** Use these libraries (tests, or an app that loads them its own way). */
export function usePickerLibraries({ date, documents, images } = {}) {
  if (date !== undefined) dateLibrary = date;
  if (documents !== undefined) documentLibrary = documents;
  if (images !== undefined) imageLibrary = images;
}

function commit(node, apply) {
  apply();
  node.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
  node.dispatchEvent(new Event('change', { bubbles: true }));
}

// ---- dates and times ------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
/** A Date as the input's value for its type, in local time. */
export function formatDateValue(type, date) {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (type === 'time') return time;
  if (type === 'month') return day.slice(0, 7);
  if (type === 'datetime-local') return `${day}T${time}`;
  return day;
}
/** The input's value as a Date (now when it's empty or unreadable). */
export function parseDateValue(type, value) {
  const now = new Date();
  if (!value) return now;
  if (type === 'time') {
    const [hh, mm] = value.split(':').map(Number);
    const d = new Date(now);
    d.setHours(hh || 0, mm || 0, 0, 0);
    return d;
  }
  const [datePart, timePart = '00:00'] = value.split('T');
  const [y, m = 1, d = 1] = datePart.split('-').map(Number);
  const [hh, mm] = timePart.split(':').map(Number);
  const result = new Date(y, m - 1, d, hh || 0, mm || 0);
  return Number.isNaN(result.getTime()) ? now : result;
}

const DATE_TYPES = new Set(['date', 'time', 'datetime-local', 'month']);
export const isPickerType = (type) => DATE_TYPES.has(type) || type === 'file' || type === 'color' || type === 'range';

function label(type, value, files) {
  if (type === 'file') return files.length ? files.map((f) => f.name).join(', ') : 'No file chosen';
  if (!value) return { date: 'Choose a date', time: 'Choose a time', 'datetime-local': 'Choose a date and time', month: 'Choose a month', color: '#000000' }[type] ?? '';
  if (type === 'date' || type === 'month' || type === 'datetime-local') {
    const date = parseDateValue(type, value);
    const day = date.toLocaleDateString(undefined, type === 'month' ? { year: 'numeric', month: 'long' } : { year: 'numeric', month: 'short', day: 'numeric' });
    return type === 'datetime-local' ? `${day}, ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : day;
  }
  if (type === 'time') return parseDateValue(type, value).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return value;
}

/** The control for a picker input: a button showing its value, opening the phone's picker. */
export function PickerInput({ node, style, text, disabled, testID }) {
  const type = node.type;
  const [open, setOpen] = React.useState(null); // null, or the mode open ('date', 'time', 'color')
  const value = node.value;
  const files = node.files ?? [];
  if (type === 'range') return h(RangeInput, { node, style, text, disabled, testID });
  if (DATE_TYPES.has(type) && !dateLibrary) {
    // No date picker in the app: type it, in the value's own format.
    return h(TextInput, {
      value, style: [style, text], editable: !disabled, testID,
      placeholder: { date: 'YYYY-MM-DD', time: 'HH:MM', 'datetime-local': 'YYYY-MM-DDTHH:MM', month: 'YYYY-MM' }[type],
      placeholderTextColor: 'rgba(113, 113, 122, 0.9)',
      keyboardType: Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default',
      onChangeText: (next) => { node.value = next; node.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true })); },
      onEndEditing: () => node.dispatchEvent(new Event('change', { bubbles: true })),
    });
  }
  const press = async () => {
    if (disabled) return;
    if (type === 'file') return chooseFiles(node);
    if (type === 'color') return setOpen('color');
    // A date and time is chosen in two steps on Android: the date, then the time.
    setOpen(type === 'time' ? 'time' : 'date');
  };
  const shown = label(type, value, files);
  return h(React.Fragment, null,
    h(Pressable, { onPress: press, disabled, testID, accessibilityRole: 'button', accessibilityLabel: node.labels?.[0]?.textContent?.trim(), style: ({ pressed }) => [style, styles.row, pressed ? { opacity: 0.7 } : null, disabled ? { opacity: 0.5 } : null] },
      type === 'color' ? h(View, { style: [styles.swatch, { backgroundColor: value || '#000000' }] }) : null,
      h(Text, { style: [text, { flexShrink: 1 }, !value && type !== 'file' ? { opacity: 0.6 } : null], numberOfLines: 1 }, type === 'file' ? `${files.length ? '' : 'Choose a file · '}${shown}` : shown)),
    open === 'color' ? h(ColorSheet, { value: value || '#000000', close: () => setOpen(null), pick: (color) => { setOpen(null); commit(node, () => { node.value = color; }); } }) : null,
    open && open !== 'color' ? h(DatePicker, { node, mode: open, close: () => setOpen(null), next: (mode) => setOpen(mode) }) : null);
}

function DatePicker({ node, mode, close, next }) {
  const Picker = dateLibrary.default ?? dateLibrary.DateTimePicker ?? dateLibrary;
  const type = node.type;
  const current = parseDateValue(type, node.value);
  const bounds = {};
  if (node.getAttribute('min')) bounds.minimumDate = parseDateValue(type, node.getAttribute('min'));
  if (node.getAttribute('max')) bounds.maximumDate = parseDateValue(type, node.getAttribute('max'));
  const onChange = (event, picked) => {
    if (event?.type === 'dismissed' || !picked) { close(); return; }
    if (type === 'datetime-local' && mode === 'date' && Platform.OS === 'android') {
      // Keep the day; the time comes next.
      node._pendingDate = picked;
      next('time');
      return;
    }
    let date = picked;
    if (type === 'datetime-local' && mode === 'time' && node._pendingDate) {
      date = new Date(node._pendingDate);
      date.setHours(picked.getHours(), picked.getMinutes(), 0, 0);
      node._pendingDate = null;
    }
    close();
    commit(node, () => { node.value = formatDateValue(type, date); });
  };
  const pickerMode = type === 'datetime-local' && Platform.OS === 'ios' ? 'datetime' : mode;
  return h(Picker, { value: current, mode: pickerMode, display: 'default', onChange, ...bounds });
}

const PALETTE = ['#000000', '#52525b', '#a1a1aa', '#ffffff', '#dc2626', '#ea580c', '#d97706', '#65a30d', '#16a34a', '#0d9488', '#0284c7', '#2563eb', '#4f46e5', '#7c3aed', '#c026d3', '#db2777'];

function ColorSheet({ value, close, pick }) {
  const [typed, setTyped] = React.useState(value);
  return h(Modal, { visible: true, transparent: true, animationType: 'fade', onRequestClose: close },
    h(Pressable, { style: styles.backdrop, onPress: close },
      h(Pressable, { style: styles.sheet, onPress: () => {} },
        h(View, { style: styles.palette }, ...PALETTE.map((color) => h(Pressable, {
          key: color, onPress: () => pick(color), accessibilityRole: 'button', accessibilityLabel: color,
          style: [styles.chip, { backgroundColor: color }, color === value ? styles.chosen : null],
        }))),
        h(View, { style: styles.row },
          h(TextInput, { value: typed, onChangeText: setTyped, autoCapitalize: 'none', autoCorrect: false, style: styles.hex }),
          h(Pressable, { style: styles.done, onPress: () => /^#[0-9a-f]{6}$/i.test(typed) && pick(typed.toLowerCase()) }, h(Text, { style: { color: '#fff', fontWeight: '600' } }, 'Use'))))));
}

function RangeInput({ node, style, text, disabled, testID }) {
  const min = Number(node.getAttribute('min') ?? 0);
  const max = Number(node.getAttribute('max') ?? 100);
  const step = Number(node.getAttribute('step')) || 1;
  const value = Number(node.value || (min + max) / 2);
  const move = (by) => {
    const next = Math.min(max, Math.max(min, Math.round((value + by) / step) * step));
    if (next !== value) commit(node, () => { node.value = String(next); });
  };
  const button = (sign) => h(Pressable, { onPress: () => move(sign * step), disabled, hitSlop: 8, accessibilityRole: 'button', accessibilityLabel: sign < 0 ? 'Less' : 'More', style: styles.step }, h(Text, { style: [text, styles.stepText] }, sign < 0 ? '−' : '+'));
  return h(View, { style: [style, styles.row, { gap: 12 }], testID, accessibilityRole: 'adjustable', accessibilityValue: { min, max, now: value } },
    button(-1),
    h(View, { style: styles.track }, h(View, { style: [styles.fill, { width: `${((value - min) / (max - min || 1)) * 100}%` }] })),
    h(Text, { style: [text, { minWidth: 32, textAlign: 'right' }] }, String(value)),
    button(1));
}

// ---- files ----------------------------------------------------------------------------------

/** Choose files with the phone's picker: photos for an image-only input, documents otherwise. */
export async function chooseFiles(node) {
  const accept = (node.getAttribute('accept') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const multiple = node.hasAttribute('multiple');
  let assets = [];
  const imagesOnly = accept.length > 0 && accept.every((a) => a.startsWith('image/'));
  if (imagesOnly && imageLibrary?.launchImageLibraryAsync) {
    const result = await imageLibrary.launchImageLibraryAsync({ allowsMultipleSelection: multiple, mediaTypes: ['images'] });
    if (result.canceled) return;
    assets = result.assets.map((a) => ({ uri: a.uri, name: a.fileName ?? a.uri.split('/').pop(), type: a.mimeType ?? 'image/jpeg', size: a.fileSize ?? 0 }));
  } else if (documentLibrary?.getDocumentAsync) {
    const types = accept.map((a) => (a.startsWith('.') ? '*/*' : a));
    const result = await documentLibrary.getDocumentAsync({ type: types.length ? types : '*/*', multiple, copyToCacheDirectory: true });
    if (result.canceled) return;
    assets = result.assets.map((a) => ({ uri: a.uri, name: a.name, type: a.mimeType ?? 'application/octet-stream', size: a.size ?? 0 }));
  } else {
    console.warn('@zubra/native: install expo-document-picker (or expo-image-picker) to choose files');
    return;
  }
  commit(node, () => { node._setFiles(assets); });
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  swatch: { width: 20, height: 20, borderRadius: 4, marginRight: 8, borderWidth: 1, borderColor: 'rgba(0,0,0,0.2)' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.45)', justifyContent: 'center', padding: 24 },
  sheet: { backgroundColor: '#fff', borderRadius: 14, padding: 16, gap: 16 },
  palette: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  chip: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, borderColor: 'rgba(0,0,0,0.15)' },
  chosen: { borderWidth: 3, borderColor: '#18181b' },
  hex: { flex: 1, borderWidth: 1, borderColor: '#d4d4d8', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 16, marginRight: 8 },
  done: { paddingVertical: 10, paddingHorizontal: 16, borderRadius: 999, backgroundColor: '#2563eb' },
  step: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: '#d4d4d8', alignItems: 'center', justifyContent: 'center' },
  stepText: { fontSize: 18, lineHeight: 22 },
  track: { flex: 1, height: 6, borderRadius: 3, backgroundColor: '#e4e4e7', overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: '#2563eb' },
});
