// A small reader for the subset of Lua tables KOReader writes into Document/KOLink/*.lua:
// `return { book = "...", updated = <number>, annotations = { {page=nil, xp="...", ...}, ... } }`.
// Supports nested tables, identifier or ["quoted"] keys, strings (with escapes), numbers, true/false/nil.
// Kept free of React Native imports so it can be tested off-device (node scripts/test-lua-parser.mjs).

export interface LuaValue {
  [key: string]: any;
}

/** Parse a Lua table literal (optionally prefixed with `return`). Throws on anything unexpected. */
export function parseLuaTable(src: string): LuaValue {
  let i = skipWs(src, 0);
  if (src.startsWith('return', i)) {
    i = skipWs(src, i + 6);
  }
  const v = value(src, i);
  if (!(v.v && typeof v.v === 'object')) {
    throw new Error(`Unexpected ${JSON.stringify(src.slice(i, i + 20))}`);
  }
  return v.v as LuaValue;
}

function skipWs(s: string, i: number): number {
  while (i < s.length) {
    if (/\s/.test(s[i])) i++;
    else if (s.startsWith('--', i)) {
      if (s.startsWith('--[[', i)) {
        // long comment: --[[ … ]]
        const j = s.indexOf(']]', i + 4);
        i = j < 0 ? s.length : j + 2;
      } else {
        const j = s.indexOf('\n', i);
        i = j < 0 ? s.length : j + 1;
      }
    } else break;
  }
  return i;
}

const isIdStart = (c: string | undefined) => c !== undefined && /[A-Za-z_]/.test(c);
const isIdPart = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_]/.test(c);

// Anchored scalar matcher: matches only at position 0 of its input.
const SCALAR = /(?:-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|nil)/y;

function value(s: string, i: number): { v: any; i: number } {
  i = skipWs(s, i);
  const c = s[i];
  if (c === '{') {
    const out: LuaValue = {};
    let n = 1;
    i = skipWs(s, i + 1);
    for (;;) {
      if (s[i] === '}') {
        return { v: out, i: i + 1 };
      }
      if (s[i] === '[') {
        // [key] = value or [1] = value, with optional whitespace around ] and =
        const k = value(s, i + 1);
        i = skipWs(s, k.i);
        if (s[i] !== ']') throw new Error(`Unexpected ${JSON.stringify(s.slice(i, i + 20))} (expected "]")`);
        i = skipWs(s, i + 1);
        if (s[i] !== '=') throw new Error(`Unexpected ${JSON.stringify(s.slice(i, i + 20))} (expected "=" after key)`);
        const v = value(s, i + 1);
        out[String(k.v)] = v.v;
        i = skipWs(s, v.i);
      } else if (isIdStart(s[i])) {
        // key = value, e.g. book = "..." or page = nil
        let j = i;
        while (isIdPart(s[j])) j++;
        const key = s.slice(i, j);
        i = skipWs(s, j);
        if (s[i] !== '=') {
          throw new Error(`Unexpected ${JSON.stringify(s.slice(i, i + 20))} (expected "=" after ${key})`);
        }
        const v = value(s, i + 1);
        out[key] = v.v;
        i = skipWs(s, v.i);
      } else {
        const v = value(s, i);
        out[n++] = v.v;
        i = skipWs(s, v.i);
      }
      if (s[i] === ',' || s[i] === ';') {
        i = skipWs(s, i + 1);
      }
    }
  }
  if (c === '"' || c === "'") {
    const str = quoted(s, i);
    return { v: str.text, i: str.end };
  }
  SCALAR.lastIndex = i;
  const m = SCALAR.exec(s);
  if (!m || m.index !== i) {
    throw new Error(`Unexpected ${JSON.stringify(s.slice(i, i + 20))}`);
  }
  // don't read "truex" or "nilx" as keywords
  if (/^[A-Za-z_]/.test(s[i + m[0].length] ?? '')) {
    throw new Error(`Unexpected ${JSON.stringify(s.slice(i, i + 20))}`);
  }
  const t = m[0];
  let v: any;
  if (t === 'nil') v = null;
  else if (t === 'true' || t === 'false') v = t === 'true';
  else v = /[.eE]/.test(t) ? parseFloat(t) : parseInt(t, 10);
  return { v, i: i + t.length };
}

/**
 * A Lua string literal. Handles \n \t \\ \" \' \a \b \f \v, line continuation (\ followed by newline,
 * which inserts a literal newline but skips following whitespace) and \z (skip following whitespace),
 * plus the byte escapes %q writes on Lua 5.3+: \ddd and \xHH. Byte escapes are collected and decoded
 * as UTF-8, since %q escapes each byte of a multi-byte character separately. Raw high bytes
 * (LuaJIT leaves them unescaped) pass through untouched.
 */
function quoted(s: string, i: number): { text: string; end: number } {
  const q = s[i];
  let j = i + 1;
  const chars: string[] = [];
  let bytes: number[] = [];
  const flush = () => {
    if (bytes.length) {
      chars.push(decodeUtf8(bytes));
      bytes = [];
    }
  };
  while (j < s.length && s[j] !== q) {
    if (s[j] === '\\') {
      const nxt = s[j + 1];
      if (nxt === undefined) break;
      if (nxt >= '0' && nxt <= '9') {
        let k = j + 1;
        let num = '';
        while (k < s.length && s[k] >= '0' && s[k] <= '9' && num.length < 3) {
          num += s[k];
          k++;
        }
        bytes.push(parseInt(num, 10));
        j = k;
        continue;
      }
      if (nxt === 'x' && /^[0-9a-fA-F]{2}/.test(s.slice(j + 2, j + 4))) {
        bytes.push(parseInt(s.slice(j + 2, j + 4), 16));
        j += 4;
        continue;
      }
      if (nxt === '\n') {
        // line continuation: a literal newline, then skip following whitespace
        chars.push('\n');
        j += 2;
        while (j < s.length && /\s/.test(s[j])) j++;
        continue;
      }
      if (nxt === 'z') {
        j += 2;
        while (j < s.length && /\s/.test(s[j])) j++;
        continue;
      }
      flush();
      chars.push(
        ({ a: '\x07', b: '\x08', f: '\x0C', n: '\n', r: '\r', t: '\t', v: '\x0B' } as Record<string, string>)[nxt] ?? nxt,
      );
      j += 2;
      continue;
    }
    flush();
    chars.push(s[j]);
    j++;
  }
  flush();
  return { text: chars.join(''), end: j + 1 };
}

/** Decodes UTF-8 bytes; invalid or truncated sequences become U+FFFD instead of garbage. */
function decodeUtf8(bytes: number[]): string {
  let out = '';
  let i = 0;
  const bad = () => {
    out += '\uFFFD';
    i = bytes.length; // give up on the rest of this run
  };
  while (i < bytes.length) {
    const b = bytes[i++];
    if (b < 0x80) out += String.fromCharCode(b);
    else if (b < 0xc2 || b > 0xf4 || (b === 0xf0 && bytes[i] !== undefined && bytes[i] < 0x90) || (b > 0xf0 && b < 0xf5)) bad();
    else {
      const n = b < 0xe0 ? 1 : b < 0xf0 ? 2 : 3;
      if (i + n > bytes.length) bad();
      else {
        let cp: number;
        if (n === 1) cp = ((b & 0x1f) << 6) | cont(bytes[i++]);
        else if (n === 2) cp = ((b & 0x0f) << 12) | (cont(bytes[i++]) << 6) | cont(bytes[i++]);
        else cp = ((b & 0x07) << 18) | (cont(bytes[i++]) << 12) | (cont(bytes[i++]) << 6) | cont(bytes[i++]);
        if (Number.isNaN(cp) || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) bad();
        else if (cp < 0x10000) out += String.fromCharCode(cp);
        else {
          const v = cp - 0x10000;
          out += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
        }
      }
    }
  }
  return out;
}

function cont(b: number): number {
  if (b === undefined || b < 0x80 || b > 0xbf) return NaN;
  return b & 0x3f;
}