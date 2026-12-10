// node --import ./test/support/register.js: resolve 'react-native' to the stand-in.
import { register } from 'node:module';
register(new URL('./hooks.js', import.meta.url));
