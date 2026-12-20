// KOReader's data on the tablet, read through the native module (no server involved). The firmware only
// lets plugins into a few folders, so KOReader's export patch (koreader-patches/2-kolink-export.lua) copies
// what we need out to Document/KOLink/:
//  - history.txt: one line per book, "time<TAB>path<TAB>title", newest first;
//  - index.txt:   one line per exported book, "path<TAB>exportfile" — the plugin looks the export
//                 file up here, it never works the name out itself (Lua and TS would disagree on
//                 non-ASCII titles);
//  - <name>.lua:  return { book = "...", updated = ..., annotations = { {page=, xp=, text=, note=, chapter=, when=}, ... } }.
// The three hardcoded /storage/emulated/0 paths (here, in the Lua patch and in KOLinkModule.java) must match.
import { NativeModules } from 'react-native';
import { parseLuaTable } from './lua';

const log = (...a: any[]) => console.log('KOLink:', ...a);

// KOLink's native module (native/), loaded by the host from app.npk
const mod: any = NativeModules.KOLink;

/** Reads a file on the tablet as text. Throws when it can't be read. */
async function readFile(path: string): Promise<string> {
  if (!mod?.readFile) {
    throw new Error("This KOLink can't read files (the native module didn't load).");
  }
  return String(await mod.readFile(path));
}

export interface HistoryEntry {
  file: string;
  time: number;
  title: string;
}

/** Where KOReader's export patch writes its files (must match OUT_DIR in the Lua patch). */
export const KOLINK_DIR = '/storage/emulated/0/Document/KOLink';

/** Books that have highlights (from KOReader's reading history, newest first). Books without
 *  an export file — i.e. without highlights — are excluded. Empty list when there's no history yet. */
export async function recentBooks(): Promise<HistoryEntry[]> {
  const [hist, idx] = await Promise.all([
    readOptional(`${KOLINK_DIR}/history.txt`),
    readOptional(`${KOLINK_DIR}/index.txt`),
  ]);
  const exported = new Set<string>();
  for (const line of idx.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab > 0) exported.add(line.slice(0, tab));
  }
  const out: HistoryEntry[] = [];
  for (const line of hist.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const time = parseInt(parts[0], 10);
    if (parts.length >= 2 && parts[1] && !Number.isNaN(time) && exported.has(parts[1])) {
      out.push({ time, file: parts[1], title: parts[2] ?? '' });
    }
  }
  out.sort((a, b) => b.time - a.time);
  log('history:', out.length, 'books with highlights');
  return out;
}

/** Reads a file, returning '' when it can't be read (e.g. the patch isn't installed yet). */
async function readOptional(path: string): Promise<string> {
  try {
    return await readFile(path);
  } catch (e: any) {
    log('could not read', path, ':', e?.message || e);
    return '';
  }
}

export interface Highlight {
  text: string;
  note: string;
  chapter: string;
  when: number; // epoch seconds, 0 when unknown
  xp: string | null;
  page: number | null; // 0-based
}

/** The export file for a book, via the patch's index.txt. Throws when there is no export. */
async function exportFile(book: string): Promise<string> {
  const text = await readFile(`${KOLINK_DIR}/index.txt`);
  for (const line of text.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab > 0 && line.slice(0, tab) === book) {
      return `${KOLINK_DIR}/${line.slice(tab + 1)}`;
    }
  }
  throw new Error(`No export for ${book}`);
}

/** Highlights in a book (from KOReader's export), newest first. Empty list when there are none. */
export async function highlights(book: string): Promise<Highlight[]> {
  const file = await exportFile(book);
  let text = '';
  try {
    text = await readFile(file);
  } catch (e: any) {
    log('no export for', book, ':', e?.message || e);
    return [];
  }
  const meta = parseLuaTable(text);
  if (meta.book !== book) {
    // stale or wrong export (e.g. a name collision before the patch added hashes): ignore it
    log('export', file, 'is for', meta.book, ', expected', book);
    return [];
  }
  const items: Highlight[] = [];
  const ann = meta.annotations;
  if (ann && typeof ann === 'object') {
    for (const a of Object.values(ann as Record<string, any>)) {
      if (!a || typeof a !== 'object' || typeof a.text !== 'string' || !a.text) continue;
      items.push({
        text: a.text.split(/\s+/).join(' ').trim(),
        note: typeof a.note === 'string' ? a.note : '',
        chapter: typeof a.chapter === 'string' ? a.chapter : '',
        when: typeof a.when === 'number' ? a.when : 0,
        // page is a number for PDFs (1-based); xp is an xpointer string for EPUBs
        xp: typeof a.xp === 'string' ? a.xp : null,
        page: typeof a.page === 'number' ? a.page - 1 : null,
      });
    }
  }
  items.sort((a, b) => b.when - a.when);
  log('export', file, ':', items.length, 'highlights');
  return items;
}