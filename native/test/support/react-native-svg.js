// A stand-in for react-native-svg in Node tests: each component renders a host element of its name.
import React from 'react';

const host = (name) => Object.assign((props) => React.createElement(name, props), { displayName: name });
const names = ['Svg', 'Path', 'Circle', 'Rect', 'Line', 'Polyline', 'Polygon', 'Ellipse', 'G', 'Text', 'TSpan', 'Defs', 'Use', 'Symbol', 'LinearGradient', 'RadialGradient', 'Stop', 'ClipPath', 'Mask'];
const library = Object.fromEntries(names.map((name) => [name, host(name)]));
export default library;
