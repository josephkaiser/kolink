// Test the Lua-table parser: against committed fixtures (always), and, when present, the real
// export files pulled from the tablet (/tmp/kolink-dbg/KOLink — optional; skip when missing).
import { parseLuaTable } from '../src/lua.ts';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

let failures = 0;
const check = (name, cond) => {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name);
  if (!cond) failures++;
};

// --- committed fixtures
const fixDir = new URL('./fixtures/', import.meta.url).pathname;
for (const f of readdirSync(fixDir).filter(f => f.endsWith('.lua'))) {
  const src = readFileSync(fixDir + f, 'utf8');
  let meta;
  try {
    meta = parseLuaTable(src);
  } catch (e) {
    check('fixture ' + f + ' parses', false);
    console.log('   error:', e.message);
    continue;
  }
  const anns = Object.values(meta.annotations ?? {});
  check('fixture ' + f + ' parses', typeof meta.book === 'string' && typeof meta.updated === 'number' && anns.length > 0);
  for (const a of anns) {
    check('  annotation text non-empty', typeof a.text === 'string' && a.text.length > 0);
    check('  page is number or null', a.page === null || a.page === undefined || typeof a.page === 'number');
    check('  xp is string or null', a.xp === null || a.xp === undefined || typeof a.xp === 'string');
    check('  when is number', typeof a.when === 'number');
  }
}
{
  const m = parseLuaTable(readFileSync(fixDir + 'pdf.lua', 'utf8'));
  const anns = Object.values(m.annotations);
  check('pdf pages are numbers', anns[0].page === 12 && anns[1].page === 48 && anns[0].xp === null);
}
{
  const m = parseLuaTable(readFileSync(fixDir + 'unicode.lua', 'utf8'));
  const anns = Object.values(m.annotations);
  check('cyrillic preserved', anns[0].text.includes('Соня Мармеладова'));
  check('em dash preserved', anns[1].text.includes('model’s'));
}

// --- real exports from /sdcard/Document/KOLink/ (optional)
const dir = '/tmp/kolink-dbg/KOLink';
if (existsSync(dir)) {
  for (const f of readdirSync(dir).filter(f => f.endsWith('.lua'))) {
    const src = readFileSync(`${dir}/${f}`, 'utf8');
    let meta;
    try {
      meta = parseLuaTable(src);
    } catch (e) {
      check(f + ' parses', false);
      console.log('   error:', e.message);
      continue;
    }
    const anns = Object.values(meta.annotations ?? {});
    check(f + ' parses', typeof meta.book === 'string' && typeof meta.updated === 'number' && anns.length > 0);
    for (const a of anns) {
      if (typeof a.text !== 'string' || !a.text.length) { check('  annotation text non-empty', false); }
      if (a.page !== null && a.page !== undefined) { check('  page is number or null', typeof a.page === 'number'); }
      if (a.xp !== null && a.xp !== undefined) { check('  xp is string or null', typeof a.xp === 'string'); }
    }
  }
} else {
  console.log('SKIP  real exports (' + dir + ' not found; pull them with adb to test against those too)');
}

// --- edge cases
const t = (name, src, fn) => {
  try {
    fn(parseLuaTable(src));
    check(name, true);
  } catch (e) {
    check(name + ' (' + e.message + ')', false);
  }
};

t('identifier keys', 'return { book = "x", updated = 1797284003 }', m => {
  if (m.book !== 'x' || m.updated !== 1797284003) throw new Error('values wrong');
});
t('nil values', '{ page = nil, xp = "abc" }', m => {
  if (m.page !== null || m.xp !== 'abc') throw new Error('nil handling wrong');
});
t('nested arrays', '{ {page=nil, xp="p1"}, {page=3, xp="p2"} }', m => {
  if (m[1].xp !== 'p1' || m[2].page !== 3) throw new Error('array items wrong');
});
t('quoted keys', '{ ["book"] = "y" }', m => {
  if (m.book !== 'y') throw new Error('quoted key wrong');
});
t('bracket keys with whitespace', '{ [ "book" ] = "y" , [ 1 ] = "z" }', m => {
  if (m.book !== 'y' || m[1] !== 'z') throw new Error('bracket key handling wrong');
});
t('escapes', '{ s = "a\\nb\\tc\\"d\\\\e\'f\\x27g\\104i" }', m => {
  if (m.s !== 'a\nb\tc"d\\e\'f\'ghi') throw new Error(JSON.stringify(m.s));
});
t('decimal byte escapes utf-8', '{ s = "\\226\\128\\148" }', m => {
  if (m.s !== '—') throw new Error('got ' + JSON.stringify(m.s));
});
t('invalid utf-8 becomes replacement char', '{ s = "\\255\\255" }', m => {
  if (m.s !== '\uFFFD') throw new Error('got ' + JSON.stringify(m.s));
});
t('line continuation keeps newline', '{ s = "a\\\n   b" }', m => {
  if (m.s !== 'a\nb') throw new Error('got ' + JSON.stringify(m.s));
});
t('comments skipped', '--[[ not really ]]\n{ x = 1 } -- trailing', m => {
  if (m.x !== 1) throw new Error('comment handling wrong');
});
t('block comment spans lines', '{ x = 1 --[[ multi\nline ]] , y = 2 }', m => {
  if (m.x !== 1 || m.y !== 2) throw new Error('block comment handling wrong');
});
t('empty table', 'return {}', m => {
  if (Object.keys(m).length !== 0) throw new Error('expected empty');
});
t('trailing comma', '{ a = 1, b = 2, }', m => {
  if (m.a !== 1 || m.b !== 2) throw new Error('trailing comma wrong');
});
t('negative and float numbers', '{ n = -3.5, m = 1e3 }', m => {
  if (m.n !== -3.5 || m.m !== 1000) throw new Error('numbers wrong');
});
t('true/false', '{ a = true, b = false }', m => {
  if (m.a !== true || m.b !== false) throw new Error('bools wrong');
});
try {
  parseLuaTable('{ a = truex }');
  check('keyword followed by identifier rejected', false);
} catch {
  check('keyword followed by identifier rejected', true);
}
try {
  parseLuaTable('{ a = @ }');
  check('garbage rejected', false);
} catch {
  check('garbage rejected', true);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);