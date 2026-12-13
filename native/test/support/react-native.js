// A stand-in for react-native in Node tests: each component renders a host element of its own
// name, so react-test-renderer's tree shows what the renderer asked React Native to draw.
import React from 'react';

const host = (name) => {
  const Component = React.forwardRef(function Host(props, ref) {
    React.useImperativeHandle(ref, () => ({
      focus() { Component.focused = props; Component.calls.push(['focus', props.testID]); }, blur() { Component.calls.push(['blur', props.testID]); }, isFocused: () => false,
      scrollTo(to) { Component.calls.push(['scrollTo', to.y]); },
      measureInWindow(done) { done(0, 24, 390, 800); },
      // Tests lay views out with View.layoutOf(props) → { y, height }.
      measureLayout(relative, done) { const box = layoutOf(props); done(0, box.y, 390, box.height); },
    }), [props]);
    const { children, ...rest } = props;
    const style = typeof rest.style === 'function' ? rest.style({ pressed: false }) : rest.style;
    return React.createElement(name, { ...rest, style }, children);
  });
  Component.displayName = name;
  Component.calls = []; // what was asked of its views
  return Component;
};

export const layout = { of: () => ({ y: 0, height: 0 }) };
const layoutOf = (props) => layout.of(props);
export const View = host('View');
export const Text = host('Text');
export const TextInput = host('TextInput');
export const Pressable = host('Pressable');
export const Image = host('Image');
export const ScrollView = host('ScrollView');
export const SafeAreaView = host('SafeAreaView');
export const Modal = ({ visible, children }) => (visible ? React.createElement('Modal', null, children) : null);
export const StatusBar = Object.assign(() => null, { currentHeight: 24 });
export const StyleSheet = { absoluteFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }, create: (styles) => styles, flatten: (style) => [].concat(style).flat(Infinity).filter(Boolean).reduce((a, s) => ({ ...a, ...s }), {}), hairlineWidth: 1 };
export const Platform = { OS: 'android', select: (choices) => choices.android ?? choices.default };
export const Dimensions = { get: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }), addEventListener: () => ({ remove() {} }) };
export const useWindowDimensions = () => ({ width: 390, height: 844, scale: 2, fontScale: 1 });
export const useColorScheme = () => 'light';
export const BackHandler = { addEventListener: () => ({ remove() {} }) };
export const Keyboard = {
  listeners: {},
  addListener(name, fn) { (Keyboard.listeners[name] ??= new Set()).add(fn); return { remove: () => Keyboard.listeners[name].delete(fn) }; },
  emit(name, event) { for (const fn of Keyboard.listeners[name] ?? []) fn(event); },
};
export const Linking = { opened: [], openURL(url) { this.opened.push(url); return Promise.resolve(); } };
export const Appearance = { getColorScheme: () => 'light' };
export const I18nManager = { isRTL: false };
export default { View, Text, TextInput, Pressable, Image, ScrollView, Modal, StyleSheet, Platform, Dimensions };

export const AccessibilityInfo = {
  isReduceMotionEnabled: () => Promise.resolve(globalThis.__reduceMotion ?? false),
  addEventListener: () => ({ remove() {} }),
};

class AnimatedValue {
  constructor(value) { this.value = value; }
  setValue(value) { this.value = value; }
  interpolate(config) { return { interpolation: config, of: this }; }
}
export const Animated = {
  Value: AnimatedValue,
  View: host('Animated.View'),
  ScrollView: host('Animated.ScrollView'),
  event: (mapping, config) => Object.assign((event) => config?.listener?.(event), { mapping, config }),
};

const appStateListeners = new Set();
export const AppState = {
  currentState: 'active',
  addEventListener: (type, listener) => { appStateListeners.add(listener); return { remove: () => appStateListeners.delete(listener) }; },
  _set(next) { this.currentState = next; for (const listener of appStateListeners) listener(next); },
};
