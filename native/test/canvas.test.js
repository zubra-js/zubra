// <canvas> on real Skia (react-native-skia's API over CanvasKit): what's drawn is checked pixel by pixel.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settle } from './support/setup.js';
import { loadSkia } from './support/skia.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { DocumentView } from '../src/react-native/render.js';
import { useMediaLibraries } from '../src/react-native/media.js';
import { setCanvasBackend } from '../src/dom/canvas.js';
import { StyleEngine } from '../src/style/index.js';

let Skia;
const disk = mkdtempSync(join(tmpdir(), 'canvas-'));
let written = 0;
before(async () => {
  const loaded = await loadSkia();
  Skia = loaded.Skia;
  document._canvasTypeface = loaded.typeface;
  useMediaLibraries({ skia: { Skia, Canvas: 'SkCanvas', Image: 'SkImage' } });
  // Files as the phone keeps them (expo-file-system's part): on this disk.
  setCanvasBackend(Skia, {
    read: async (uri) => new Uint8Array(readFileSync(new URL(uri))),
    write: (bytes, type, name) => { const path = join(disk, `${written++}-${name ?? 'blob'}`); writeFileSync(path, bytes); return `file://${path}`; },
  });
});

function canvas(width = 100, height = 100) {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  return [element, element.getContext('2d')];
}
const pixel = (ctx, x, y) => [...ctx.getImageData(x, y, 1, 1).data];
const near = (actual, expected, tolerance = 3) => assert.ok(actual.every((v, i) => Math.abs(v - expected[i]) <= tolerance), `${actual} ≈ ${expected}`);

test('rectangles, colours and clearing', () => {
  const [element, ctx] = canvas();
  assert.equal(element.width, 100);
  assert.equal(ctx.canvas, element);
  ctx.fillStyle = 'rgb(255, 0, 0)';
  assert.equal(ctx.fillStyle, '#ff0000', 'read back as a browser gives it');
  ctx.fillRect(0, 0, 50, 100);
  ctx.fillStyle = 'oklch(0.452 0.313 264.05)'; // blue
  ctx.fillRect(50, 0, 50, 100);
  near(pixel(ctx, 10, 10), [255, 0, 0, 255]);
  near(pixel(ctx, 75, 50), [0, 0, 255, 255], 6);
  ctx.clearRect(0, 0, 10, 10);
  near(pixel(ctx, 5, 5), [0, 0, 0, 0]);
  ctx.strokeStyle = 'black';
  ctx.lineWidth = 4;
  ctx.strokeRect(20, 20, 40, 40);
  near(pixel(ctx, 20, 40), [0, 0, 0, 255]);
  near(pixel(ctx, 40, 40), [255, 0, 0, 255], 0);
});

test('transforms, save and restore', () => {
  const [, ctx] = canvas();
  ctx.save();
  ctx.translate(50, 50);
  ctx.scale(2, 2);
  ctx.fillStyle = 'lime';
  ctx.fillRect(0, 0, 10, 10); // 50..70
  ctx.restore();
  ctx.fillStyle = 'black';
  ctx.fillRect(0, 0, 10, 10);
  near(pixel(ctx, 65, 65), [0, 255, 0, 255]);
  near(pixel(ctx, 75, 75), [0, 0, 0, 0]);
  near(pixel(ctx, 5, 5), [0, 0, 0, 255], 0);
  ctx.setTransform(1, 0, 0, 1, 80, 0);
  const m = ctx.getTransform();
  assert.equal(m.e, 80);
  ctx.fillRect(0, 0, 5, 5);
  near(pixel(ctx, 82, 2), [0, 0, 0, 255]);
  ctx.resetTransform();
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = 'blue';
  ctx.fillRect(10, -30, 10, 10); // rotated a quarter turn: x 20..30, y 10..20
  near(pixel(ctx, 25, 15), [0, 0, 255, 255]);
});

test('paths: arcs, curves, fill rules and a stroke scaled by the transform', () => {
  const [, ctx] = canvas();
  ctx.beginPath();
  ctx.arc(50, 50, 30, 0, Math.PI * 2);
  ctx.fillStyle = 'red';
  ctx.fill();
  near(pixel(ctx, 50, 50), [255, 0, 0, 255]);
  near(pixel(ctx, 50, 22), [255, 0, 0, 255]);
  near(pixel(ctx, 5, 5), [0, 0, 0, 0]);
  near(pixel(ctx, 25, 25), [0, 0, 0, 0], 0); // outside the circle, inside its square
  // evenodd: a ring
  ctx.clearRect(0, 0, 100, 100);
  ctx.beginPath();
  ctx.arc(50, 50, 40, 0, Math.PI * 2);
  ctx.arc(50, 50, 20, 0, Math.PI * 2);
  ctx.fillStyle = 'black';
  ctx.fill('evenodd');
  near(pixel(ctx, 50, 50), [0, 0, 0, 0]);
  near(pixel(ctx, 50, 18), [0, 0, 0, 255]);
  // A path built under one transform and stroked under another: points keep the first, the width takes the second.
  ctx.clearRect(0, 0, 100, 100);
  ctx.beginPath();
  ctx.moveTo(10, 50);
  ctx.lineTo(90, 50);
  ctx.scale(1, 8);
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'black';
  ctx.stroke();
  ctx.resetTransform();
  near(pixel(ctx, 50, 50), [0, 0, 0, 255]);
  near(pixel(ctx, 50, 53), [0, 0, 0, 255], 2);
  near(pixel(ctx, 50, 60), [0, 0, 0, 0]);
  // rounded rectangles and curves
  ctx.clearRect(0, 0, 100, 100);
  ctx.beginPath();
  ctx.roundRect(10, 10, 80, 80, 20);
  ctx.fill();
  near(pixel(ctx, 12, 12), [0, 0, 0, 0], 2);
  near(pixel(ctx, 50, 12), [0, 0, 0, 255]);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(100, 0, 100, 100);
  ctx.bezierCurveTo(50, 100, 0, 50, 0, 0);
  assert.ok(ctx.isPointInPath(70, 30));
  assert.ok(!ctx.isPointInPath(2, 98));
});

test('gradients, alpha, compositing, clipping and dashes', () => {
  const [, ctx] = canvas();
  const gradient = ctx.createLinearGradient(0, 0, 100, 0);
  gradient.addColorStop(0, 'red');
  gradient.addColorStop(1, 'blue');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 100, 100);
  near(pixel(ctx, 1, 50), [254, 0, 1, 255], 4);
  near(pixel(ctx, 50, 50), [128, 0, 127, 255], 4);
  assert.throws(() => gradient.addColorStop(2, 'red'), { name: 'IndexSizeError' });
  const under = pixel(ctx, 5, 5);
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, 10, 10);
  near(pixel(ctx, 5, 5), under.map((v, i) => (i < 3 ? Math.round((v + 255) / 2) : 255)), 2);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillRect(90, 90, 10, 10);
  near(pixel(ctx, 95, 95), [0, 0, 0, 0]);
  ctx.globalCompositeOperation = 'not-a-mode';
  assert.equal(ctx.globalCompositeOperation, 'destination-out', 'an unknown mode is ignored');
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, 100, 100);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, 50, 100);
  ctx.clip();
  ctx.fillStyle = 'green';
  ctx.fillRect(0, 0, 100, 100);
  ctx.restore();
  near(pixel(ctx, 25, 50), [0, 128, 0, 255]);
  near(pixel(ctx, 75, 50), [0, 0, 0, 0], 0);
  ctx.clearRect(0, 0, 100, 100);
  ctx.setLineDash([10, 10]);
  assert.deepEqual(ctx.getLineDash(), [10, 10]);
  ctx.beginPath();
  ctx.moveTo(0, 50);
  ctx.lineTo(100, 50);
  ctx.lineWidth = 4;
  ctx.stroke();
  near(pixel(ctx, 5, 50), [0, 0, 0, 255]);
  near(pixel(ctx, 15, 50), [0, 0, 0, 0]);
});

test('pixels: getImageData and putImageData', () => {
  const [, ctx] = canvas(4, 4);
  const data = ctx.createImageData(2, 2);
  data.data.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 255]);
  ctx.translate(100, 100); // (put ignores the transform)
  ctx.putImageData(data, 1, 1);
  const read = ctx.getImageData(1, 1, 2, 2);
  assert.deepEqual([...read.data], [...data.data]);
  assert.equal(read.width, 2);
});

test('text: measured and drawn, aligned and on its baseline', (t) => {
  if (!document._canvasTypeface) { t.skip('no font here'); return; }
  const [, ctx] = canvas(200, 60);
  ctx.font = 'bold 20px sans-serif';
  const width = ctx.measureText('Hello').width;
  assert.ok(width > 40 && width < 80, `${width}`);
  ctx.fillStyle = 'black';
  ctx.textBaseline = 'top';
  ctx.fillText('Hello', 0, 0);
  const inked = (x0, x1) => { const d = ctx.getImageData(x0, 0, x1 - x0, 30).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 128) return true; return false; };
  assert.ok(inked(0, Math.ceil(width)), 'drawn from x 0');
  assert.ok(!inked(Math.ceil(width) + 4, 200), 'and only that wide');
  ctx.clearRect(0, 0, 200, 60);
  ctx.textAlign = 'right';
  ctx.fillText('Hello', 200, 0);
  assert.ok(inked(200 - Math.ceil(width), 200) && !inked(0, 200 - Math.ceil(width) - 4), 'right-aligned to x 200');
});

test('a photo shrunk before upload: createImageBitmap, drawImage, toBlob as JPEG, a File in the input', async () => {
  // A 400 × 200 "photo" (made on a canvas, kept as a PNG file the way a picker leaves one).
  const [source, sctx] = canvas(400, 200);
  sctx.fillStyle = 'red';
  sctx.fillRect(0, 0, 200, 200);
  sctx.fillStyle = 'blue';
  sctx.fillRect(200, 0, 200, 200);
  const png = await new Promise((resolve) => source.toBlob(resolve));
  assert.equal(png.type, 'image/png');
  const path = join(disk, 'picked.png');
  writeFileSync(path, png._bytes);
  const input = document.createElement('input');
  input.type = 'file';
  input._setFiles([{ uri: `file://${path}`, name: 'IMG_0001.png', type: 'image/png', size: png.size }]);

  // As HQ's photo inputs do it:
  const picture = await createImageBitmap(input.files[0], { imageOrientation: 'from-image' });
  assert.deepEqual([picture.width, picture.height], [400, 200]);
  const scale = Math.min(1, 100 / Math.max(picture.width, picture.height));
  const small = document.createElement('canvas');
  small.width = Math.round(picture.width * scale);
  small.height = Math.round(picture.height * scale);
  const pen = small.getContext('2d');
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, small.width, small.height);
  pen.drawImage(picture, 0, 0, small.width, small.height);
  near(pixel(pen, 10, 25), [255, 0, 0, 255], 2);
  near(pixel(pen, 90, 25), [0, 0, 255, 255], 2);
  const jpeg = await new Promise((resolve) => small.toBlob(resolve, 'image/jpeg', 0.85));
  assert.equal(jpeg.type, 'image/jpeg');
  assert.deepEqual([...(await jpeg.bytes()).slice(0, 2)], [0xff, 0xd8], 'a JPEG');
  const files = new DataTransfer();
  files.items.add(new File([jpeg], 'photo.jpg', { type: 'image/jpeg' }));
  input.files = files.files;
  const [file] = input.files;
  assert.equal(file.name, 'photo.jpg');
  assert.equal(file.type, 'image/jpeg');
  assert.match(file.uri, /^file:\/\/.*photo\.jpg$/, 'kept as a file to upload');
  assert.deepEqual([...readFileSync(new URL(file.uri)).slice(0, 2)], [0xff, 0xd8]);
  assert.match(small.toDataURL(), /^data:image\/png;base64,iVBOR/);
});

test('an image drawn once it has loaded, with load fired as a browser does', async () => {
  const [source, sctx] = canvas(8, 8);
  sctx.fillStyle = 'lime';
  sctx.fillRect(0, 0, 8, 8);
  const img = document.createElement('img');
  const loaded = new Promise((resolve) => img.addEventListener('load', resolve));
  img.src = source.toDataURL();
  await loaded;
  assert.equal(img.naturalWidth, 8);
  assert.ok(img.complete);
  const [, ctx] = canvas(8, 8);
  ctx.drawImage(img, 0, 0);
  near(pixel(ctx, 4, 4), [0, 255, 0, 255]);
});

test('a canvas on the page is drawn by Skia, and drawn again when drawn on', async () => {
  document.head.replaceChildren();
  document.body.innerHTML = '<canvas width="40" height="20" style="width: 80px" aria-label="Chart"></canvas>';
  const element = document.querySelector('canvas');
  const ctx = element.getContext('2d');
  ctx.fillRect(0, 0, 10, 10);
  await settle();
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine: new StyleEngine(document) })); });
  const image = () => renderer.root.findAll((n) => n.type === 'SkImage')[0];
  const first = image().props.image;
  assert.equal(image().props.width, 80);
  assert.equal(renderer.root.findAll((n) => n.props.accessibilityLabel === 'Chart').length > 0, true);
  await act(async () => { ctx.fillRect(10, 10, 10, 10); await settle(); });
  assert.notEqual(image().props.image, first, 'a new picture once it changed');
  renderer.unmount();
});
