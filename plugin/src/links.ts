// The link written on a note page: Supernote hands only http(s) URLs to Android, through the browser,
// so the link points at KOLink's own little server on the tablet (see native/KOLinkModule.java). A tap
// reaches that server, which leaves a jump request for KOReader and opens the book at the passage.
import { Dimensions } from 'react-native';
import { NativeModules } from 'react-native';
import { PluginCommAPI, PluginManager } from 'sn-plugin-lib';
import type { Highlight } from './koreader';

const log = (...a: any[]) => console.log('KOLink link:', ...a);

const mod: any = NativeModules.KOLink;
let koreader: boolean | null = null;

// The note engine renders link text on a single line (no wrap support anywhere in
// sn-plugin-lib or the trail keys), so long quotes are wrapped here into one
// TYPE_LINK element per line, stacked vertically.
const FONT_SIZE = 28;
// Measured on the Nomad: ~13.3px average glyph advance at fontSize 28 (~0.475 x fontSize).
// Deliberately overestimated so wrapped lines never overflow their element's underline.
const CHAR_W_RATIO = 0.5;
const LINE_H_RATIO = 1.5;

/** Greedy word wrap by estimated character count; hard-splits words longer than a line. */
function wrapText(text: string, maxChars: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const candidate = line ? `${line} ${word}` : word;
      if (candidate.length <= maxChars) {
        line = candidate;
      } else {
        if (line) out.push(line);
        let rest = word;
        while (rest.length > maxChars) {
          out.push(rest.slice(0, maxChars));
          rest = rest.slice(maxChars);
        }
        line = rest;
      }
    }
    if (line) out.push(line);
  }
  return out.length ? out : [text];
}

/** Whether links can open in KOReader (the native module loaded and KOReader is installed). */
export async function hasKOReader(): Promise<boolean> {
  if (koreader !== true) {
    try {
      if (!!mod && !!(await mod.hasKOReader())) {
        koreader = true; // cache successes only; a failed check may recover later
      }
    } catch {
      // stay false and re-check next time
    }
    log('KOReader available:', koreader, 'module:', !!mod);
  }
  return koreader === true;
}

/**
 * Makes sure the host's file permissions are granted (its dialog: don't allow / this time / always).
 * The plugin declares FILE:READ in PluginConfig.json, but the host still asks per session.
 * (FILE:WRITE isn't needed: goto.lua is written by Java in the host process.)
 */
export async function ensureFilePermissions(): Promise<void> {
  const wants: [string, string][] = [
    ['plugin.permission.FILE:READ', "KOLink reads KOReader's reading history and highlights."],
    // insertPageElements (writing the link element onto the note page) needs FILE:WRITE
    ['plugin.permission.FILE:WRITE', 'KOLink writes the link onto your note page.'],
  ];
  for (const [p, desc] of wants) {
    try {
      const status = await PluginManager.hasPermission(p);
      if (status !== 0) {
        continue; // already granted (1 = this time, 2 = always)
      }
      const choice = await PluginManager.requestPermission(p, desc);
      log('permission', p, '->', choice);
    } catch (e: any) {
      log('permission request failed:', e?.message || e);
    }
  }
}

/** Where a link should point: KOLink's link server, at the highlight's passage. null if unavailable. */
export async function linkUrl(book: string, h: Highlight): Promise<string | null> {
  try {
    if (!(await hasKOReader()) || !mod?.linkServer) {
      return null;
    }
    const port = await mod.linkServer();
    if (!port) {
      return null;
    }
    const q = [`path=${encodeURIComponent(book)}`];
    if (h.xp) {
      q.push(`xp=${encodeURIComponent(h.xp)}`);
    } else if (h.page != null && h.page >= 0) {
      q.push(`page=${h.page}`);
    }
    return `http://127.0.0.1:${port}/open?${q.join('&')}`;
  } catch (e: any) {
    log('no link server:', e?.message || e);
    return null;
  }
}

/** Writes the highlight's words on the open page as a tappable link back to KOReader. */
export async function writeLink(book: string, h: Highlight): Promise<void> {
  const url = await linkUrl(book, h);
  if (!url) {
    throw new Error('KOReader or the link server is not available.');
  }
  // Place the new link below the last existing link on the page (so repeated inserts stack
  // downwards instead of piling up on one spot). Lasso the whole page to read the elements;
  // the post-insert lasso replaces that selection. Sizes differ between models
  // (Nomad 1440x1920, Manta 1920x2560, ...), so everything is clamped to the screen.
  const sw = Math.max(Dimensions.get('window').width, Dimensions.get('screen').width);
  const sh = Math.max(Dimensions.get('window').height, Dimensions.get('screen').height);
  let rect = {
    left: 80,
    top: 200,
    right: Math.round(Math.min(1200, sw - 80)),
    bottom: Math.round(Math.min(260, sh - 80)),
  };
  try {
    const sel: any = await PluginCommAPI.lassoElements({
      left: 0,
      top: 0,
      right: Math.round(sw),
      bottom: Math.round(sh),
    });
    if (sel?.success) {
      const els: any = await PluginCommAPI.getLassoElements();
      const list = Array.isArray(els?.result) ? els.result : [];
      const links = list.filter((e: any) => e.type === 600 && e.link);
      if (links.length) {
        const bottom = Math.max(...links.map((e: any) => (e.link.Y ?? 0) + (e.link.height ?? 0)));
        const top = Math.min(bottom + 16, sh - 120);
        rect = {
          left: 80,
          top,
          right: Math.round(Math.min(1200, sw - 80)),
          bottom: Math.round(Math.min(top + 90, sh - 40)),
        };
      }
    }
  } catch {
    // no lasso support: use the default spot
  }
  const label = h.text; // full highlight text: no truncation, no quotes, no citation
  // Insert as real TYPE_LINK elements (not inline text): elements can be selected and moved,
  // like stickers, instead of being fixed in place. The note engine won't wrap link text, so
  // long quotes become one element per wrapped line, stacked vertically.
  const maxChars = Math.max(10, Math.floor((rect.right - rect.left) / (FONT_SIZE * CHAR_W_RATIO)));
  const lines = wrapText(label, maxChars);
  const lineH = Math.round(FONT_SIZE * LINE_H_RATIO);
  const pageRes: any = await PluginCommAPI.getCurrentPageNum();
  const page = typeof pageRes?.result === 'number' ? pageRes.result : 0;
  // One createElement per line: the host only accepts uuids it has in its cache
  // (a random uuid gets "Invalid API parameters"), and sharing one collapses all
  // lines into a single element.
  const templates: any[] = [];
  for (let i = 0; i < lines.length; i++) {
    const created: any = await PluginCommAPI.createElement(600); // ElementType.TYPE_LINK
    if (!created?.success || !created.result?.uuid) {
      throw new Error(created?.error?.message || 'createElement failed.');
    }
    templates.push(created.result);
  }
  const elements = lines.map((line, i) => ({
    ...templates[i],
    pageNum: page,
    layerNum: 0, // links are main-layer only
    link: {
      category: 0, // text link
      X: rect.left,
      Y: rect.top + i * lineH,
      width: rect.right - rect.left,
      height: lineH,
      page,
      num: 0,
      index: 0,
      style: 0, // 0=solid underline (no border box), 1=solid border, 2=dashed border
      linkType: 4, // URL
      destPath: url,
      destPage: 0,
      fontSize: FONT_SIZE, // without this the link renders with no visible text
      fullText: line,
      showText: line,
      italic: 0,
    },
  }));
  const ins: any = await PluginCommAPI.insertPageElements(elements, page);
  log('insertPageElements ->', JSON.stringify(ins));
  if (ins && ins.success === false) {
    throw new Error(ins.error?.message || 'Supernote refused the link.');
  }
  // leave the link selected (like a freshly drawn sticker): lasso the area it was inserted into
  const selRect = { left: rect.left, top: rect.top, right: rect.right, bottom: Math.min(rect.top + lines.length * lineH, sh - 40) };
  try {
    await PluginCommAPI.lassoElements(selRect);
  } catch {
    // selection is a convenience; failing to select must not fail the insert
  }
}
