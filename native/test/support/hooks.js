export async function resolve(specifier, context, next) {
  if (specifier === 'react-native') return { url: new URL('./react-native.js', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
}
