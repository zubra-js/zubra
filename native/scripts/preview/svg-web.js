// react-native-svg's components as the DOM's own SVG elements, for previews rendered by react-dom.
import React from 'react';

const tags = {
  Svg: 'svg', Path: 'path', Circle: 'circle', Rect: 'rect', Line: 'line', Polyline: 'polyline', Polygon: 'polygon',
  Ellipse: 'ellipse', G: 'g', Text: 'text', TSpan: 'tspan', Defs: 'defs', Use: 'use', Symbol: 'symbol',
  LinearGradient: 'linearGradient', RadialGradient: 'radialGradient', Stop: 'stop', ClipPath: 'clipPath', Mask: 'mask',
};
const library = {};
for (const [name, tag] of Object.entries(tags)) {
  library[name] = ({ children, style, color, ...props }) => {
    const flat = [].concat(style ?? []).flat(Infinity).filter(Boolean).reduce((a, s) => ({ ...a, ...s }), {});
    return React.createElement(tag, { ...props, style: color ? { ...flat, color } : flat }, children);
  };
}
export default library;
