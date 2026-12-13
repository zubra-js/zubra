// Real Skia for the tests: react-native-skia's own JS API over CanvasKit (Skia compiled to
// WebAssembly, the build with every encoder), as react-native-skia runs on the web.
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';

const require = createRequire(import.meta.url);

export async function loadSkia() {
  const CanvasKit = await require('canvaskit-wasm/bin/full/canvaskit.js')();
  globalThis.CanvasKit = CanvasKit;
  const { JsiSkApi } = require('@shopify/react-native-skia/lib/commonjs/skia/web/JsiSkia.js');
  const Skia = JsiSkApi(CanvasKit);
  // A font for text (the web build has none of the system's).
  const font = ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/dejavu/DejaVuSans.ttf'].find(existsSync);
  const typeface = font ? Skia.Typeface.MakeFreeTypeFaceFromData(Skia.Data.fromBytes(new Uint8Array(readFileSync(font)))) : null;
  return { Skia, typeface };
}
