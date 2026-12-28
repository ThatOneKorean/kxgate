// Browser KeyboardEvent.code -> Raritan KVM key number.
//
// The KVM addresses keys by physical position (like a scan code), so we map
// from `code`, not `key`: the target's own layout setting decides which
// character a key produces, exactly as with a physical keyboard.

export const KEYMAP = {
  Backquote: 0,
  Digit1: 1,
  Digit2: 2,
  Digit3: 3,
  Digit4: 4,
  Digit5: 5,
  Digit6: 6,
  Digit7: 7,
  Digit8: 8,
  Digit9: 9,
  Digit0: 10,
  Minus: 11,
  Equal: 12,
  Backspace: 13,
  Tab: 14,
  KeyQ: 15,
  KeyW: 16,
  KeyE: 17,
  KeyR: 18,
  KeyT: 19,
  KeyY: 20,
  KeyU: 21,
  KeyI: 22,
  KeyO: 23,
  KeyP: 24,
  BracketLeft: 25,
  BracketRight: 26,
  Enter: 27,
  CapsLock: 28,
  KeyA: 29,
  KeyS: 30,
  KeyD: 31,
  KeyF: 32,
  KeyG: 33,
  KeyH: 34,
  KeyJ: 35,
  KeyK: 36,
  KeyL: 37,
  Semicolon: 38,
  Quote: 39,
  Backslash: 40,
  ShiftLeft: 41,
  IntlBackslash: 42,
  KeyZ: 43,
  KeyX: 44,
  KeyC: 45,
  KeyV: 46,
  KeyB: 47,
  KeyN: 48,
  KeyM: 49,
  Comma: 50,
  Period: 51,
  Slash: 52,
  ShiftRight: 53,
  ControlLeft: 54,
  AltLeft: 55,
  Space: 56,
  AltRight: 57,
  ControlRight: 58,
  Escape: 59,
  F1: 60,
  F2: 61,
  F3: 62,
  F4: 63,
  F5: 64,
  F6: 65,
  F7: 66,
  F8: 67,
  F9: 68,
  F10: 69,
  F11: 70,
  F12: 71,
  PrintScreen: 72,
  ScrollLock: 73,
  Pause: 74,
  Insert: 75,
  Home: 76,
  PageUp: 77,
  Delete: 78,
  End: 79,
  PageDown: 80,
  ArrowUp: 81,
  ArrowLeft: 82,
  ArrowDown: 83,
  ArrowRight: 84,
  NumLock: 85,
  Numpad7: 86,
  Numpad8: 87,
  Numpad9: 88,
  NumpadAdd: 89,
  NumpadDivide: 90,
  Numpad4: 91,
  Numpad5: 92,
  Numpad6: 93,
  NumpadMultiply: 94,
  Numpad1: 95,
  Numpad2: 96,
  Numpad3: 97,
  NumpadEnter: 98,
  NumpadSubtract: 99,
  Numpad0: 100,
  NumpadDecimal: 101,
  MetaLeft: 105,
  OSLeft: 105,
  ContextMenu: 106,
  MetaRight: 107,
  OSRight: 107,
  NonConvert: 108,
  Convert: 109,
  KanaMode: 110,
  IntlRo: 39,
  IntlYen: 0,
  NumpadEqual: 132,
  F13: 134,
  F14: 135,
  F15: 136,
  F16: 137,
};

export const K = KEYMAP;

/** US-layout characters -> [code, shift] for "type text". */
const US = {};
const rows = [
  [
    '`1234567890-=',
    '~!@#$%^&*()_+',
    ['Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal'],
  ],
  [
    'qwertyuiop[]\\',
    'QWERTYUIOP{}|',
    ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight', 'Backslash'],
  ],
  ["asdfghjkl;'", 'ASDFGHJKL:"', ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote']],
  ['zxcvbnm,./', 'ZXCVBNM<>?', ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash']],
];
for (const [plain, shifted, codes] of rows) {
  codes.forEach((c, i) => {
    US[plain[i]] = [KEYMAP[c], false];
    US[shifted[i]] = [KEYMAP[c], true];
  });
}
US[' '] = [KEYMAP.Space, false];
US['\n'] = [KEYMAP.Enter, false];
US['\t'] = [KEYMAP.Tab, false];

export function charToKey(ch) {
  return US[ch] ?? null;
}

/** Built-in macros, in addition to the hotkeys configured on the device. */
export const BUILTIN_MACROS = [
  { name: 'Ctrl+Alt+Delete', keys: [K.ControlLeft, K.AltLeft, K.Delete] },
  { name: 'Ctrl+Shift+Esc', keys: [K.ControlLeft, K.ShiftLeft, K.Escape] },
  { name: 'Alt+Tab', keys: [K.AltLeft, K.Tab] },
  { name: 'Alt+F4', keys: [K.AltLeft, K.F4] },
  { name: 'Windows', keys: [K.MetaLeft] },
  { name: 'Windows+R', keys: [K.MetaLeft, K.KeyR] },
  { name: 'Windows+L', keys: [K.MetaLeft, K.KeyL] },
  { name: 'Print Screen', keys: [K.PrintScreen] },
  { name: 'Ctrl+Alt+Backspace', keys: [K.ControlLeft, K.AltLeft, K.Backspace] },
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ name: `Ctrl+Alt+F${n}`, keys: [K.ControlLeft, K.AltLeft, K[`F${n}`]] })),
];
