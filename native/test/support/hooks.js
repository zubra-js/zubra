// Resolve 'react-native' to the stand-in, and @zubra/runtime (imported by compiled components
// written to a temporary folder) to this package's copy.
export async function resolve(specifier, context, next) {
  if (specifier === 'react-native-svg') return { url: new URL('./react-native-svg.js', import.meta.url).href, shortCircuit: true };
  if (specifier === 'react-native') return { url: new URL('./react-native.js', import.meta.url).href, shortCircuit: true };
  if (specifier === '@zubra/runtime' || specifier.startsWith('@zubra/runtime/')) {
    return next(specifier, { ...context, parentURL: new URL('../../package.json', import.meta.url).href });
  }
  return next(specifier, context);
}
