// For the preview: react-native is react-native-web, and react the copy it renders with.
const native = new URL('../../', import.meta.url);
export async function resolve(specifier, context, next) {
  if (specifier === 'react-native') return next('react-native-web', { ...context, parentURL: new URL('package.json', native).href });
  if (/^(react|react-dom)(\/|$)/.test(specifier) || /^@zubra\/runtime(\/|$)/.test(specifier)) return next(specifier, { ...context, parentURL: new URL('package.json', native).href });
  return next(specifier, context);
}
