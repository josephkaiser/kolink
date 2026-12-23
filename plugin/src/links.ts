// The quote written on a note page (Option B): the highlight text as a left-aligned TYPE_TEXT box
// (no underline, wraps inside its rect) plus the source line ("— Title") as a tappable,
// right-aligned TYPE_LINK on the line under it. Supernote hands only http(s) URLs to Android, through the browser, so the
// link points at KOLink's own little server on the tablet (see native/KOLinkModule.java). A tap
// reaches that server, which leaves a jump request for KOReader and opens the book at the passage.
import { NativeModules } from 'react-native';
import { PluginCommAPI, PluginFileAPI, PluginManager } from 'sn-plugin-lib';
import type { Highlight } from './koreader';

const log = (...a: any[]) => console.log('KOLink link:', ...a);

const mod: any = NativeModules.KOLink;
let koreader: boolean | null = null;

const FONT_SIZE = 28; // the quote
// A link's text renders ~10% larger and heavier than a text box's at the same size (measured on the
// Nomad: capitals 22px against 20px at 28), so the source is set a step smaller to look the same.
const SRC_FONT = 25;
const SRC_LINE_H = Math.round(SRC_FONT * 1.25);
// Measured on the Nomad: ~13.3px average glyph advance at fontSize 28 (~0.475 x fontSize).
// Deliberately overestimated so the estimated block is never too narrow.
const CHAR_W_RATIO = 0.5;
const TEXT_LINE_H = 33; // measured on the Nomad: 33px line pitch at fontSize 28
// How the engine actually wraps the quote: measured on the Nomad at fontSize 28, ~12.9px a character.
// The line count is worked out at a little either side of that; when they disagree the box gets a
// spare line, so the engine's own wrap can't clip the last words.
const WRAP_W_LOW = 0.45, WRAP_W_HIGH = 0.48;
const PAD_Y = 12; // breathing room inside the text box rect
const GAP = 24; // vertical gap between blocks
const SRC_GAP = 6; // the source on the next line under the quote; its link icon rises a little above the text
// The toolbar runs down the left edge (~105px on the Nomad): the block starts clear of it.
const LEFT_MARGIN = 150;
const RIGHT_MARGIN = 90;
// A link draws its chain icon over the right end of its own box (~40px, measured on the Nomad):
// the box is widened by this much so the icon sits past the text, not over it.
const LINK_ICON_W = 76; // the icon plus a clear gap before it (56 left only ~20px)
// A text box sets its text ~18px in from its rect (measured on the Nomad); the source lines up with the text, not the rect.
const TEXT_INSET = 18;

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
    // insertPageElements (writing the elements onto the note page) needs FILE:WRITE
    ['plugin.permission.FILE:WRITE', 'KOLink writes the quote onto your note page.'],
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

/** Page context: current file/page, its elements, and the page size in pixels. */
async function getPageContext(): Promise<{ path: string; page: number; els: any[]; sw: number; sh: number }> {
  const pathRes: any = await PluginCommAPI.getCurrentFilePath();
  const pageRes: any = await PluginCommAPI.getCurrentPageNum();
  const path = typeof pathRes?.result === 'string' ? pathRes.result : '';
  const page = typeof pageRes?.result === 'number' ? pageRes.result : 0;
  const [res, sizeRes]: any[] = await Promise.all([
    PluginFileAPI.getElements(page, path),
    PluginFileAPI.getPageSize(path, page),
  ]);
  const els: any[] = Array.isArray(res?.result) ? res.result : [];
  // React Native's Dimensions inside the plugin reports the panel window, not the canvas
  // (observed ~669x1009 on the Nomad while the canvas is 1440x1920), so ask the file API.
  const size = sizeRes?.result ?? {};
  const sw = typeof size.width === 'number' && size.width > 0 ? size.width : 1440;
  const sh = typeof size.height === 'number' && size.height > 0 ? size.height : 1920;
  log('page', page, 'size', sw, 'x', sh, 'elements', els.length);
  return { path, page, els, sw, sh };
}

/**
 * Bottom edge of the lowest element of any kind on the page: handwriting (strokes), text boxes,
 * pictures, titles and links. So a new block never lands on top of what is already there.
 */
async function lowestBottom(els: any[], sh: number): Promise<number> {
  let bottom = 0;
  for (const e of els) {
    if (e.type === 600 && e.link) {
      bottom = Math.max(bottom, (e.link.Y ?? 0) + (e.link.height ?? 0));
    } else if (e.type === 200 && e.rect) {
      bottom = Math.max(bottom, e.rect.bottom ?? 0);
    } else if ((e.type === 500 || e.type === 501 || e.type === 502) && e.textRect) {
      bottom = Math.max(bottom, e.textRect.bottom ?? 0);
    } else if (e.type === 0 && e.stroke?.points) {
      // Handwriting: measure the stored points. They are in screen pixel space — the same
      // space as link Y values (verified on the Nomad: a stroke saved at y 334-364 renders
      // there). The element's own maxX/maxY fields are deprecated EMR-scale values that
      // report the digitizer axis maximum (15819 x 11864), so they must not be used.
      const pts = e.stroke.points;
      let b = 0;
      try {
        const n = await pts.size();
        for (let i = 0; i < n; i++) {
          const p = await pts.get(i);
          if (!p) continue;
          b = Math.max(b, p.y);
        }
      } catch {
        // unreadable points: fall through to maxY below
      }
      if (b > 0) {
        bottom = Math.max(bottom, Math.min(b, sh));
      } else if (typeof e.maxY === 'number' && e.maxY > 0 && e.maxY <= sh) {
        bottom = Math.max(bottom, e.maxY);
      }
    } else if (typeof e.maxY === 'number' && e.maxY > 0 && e.maxY <= sh) {
      bottom = Math.max(bottom, e.maxY);
    }
  }
  return bottom;
}

/** Insert one right-aligned TYPE_LINK line (the source line under the quote), ending at `right`. */
/**
 * The highlight as it's quoted on the page: in curly quotes, with an ellipsis where it cuts into a
 * sentence. Starting in lower case means it began mid-sentence (…whensoever); ending on a comma,
 * semicolon, colon or no stop at all means the sentence goes on (myself… / slow…). A highlight that
 * starts with a capital and ends on . ! or ? is a whole sentence and is left as it is.
 */
export function quoteText(raw: string): string {
  let t = raw.trim().replace(/^["\u201C\u201D'\u2018\u2019]+|["\u201C\u201D'\u2018\u2019]+$/g, '').trim();
  const startsMid = /^\p{Ll}/u.test(t);
  const endsMid = !/[.!?\u2026)\]]$/.test(t);
  if (endsMid) t = t.replace(/[\s,;:\u2014\u2013-]+$/, '') + '\u2026';
  if (startsMid) t = '\u2026' + t;
  return `\u201C${t}\u201D`;
}

/**
 * The source line under the quote, in one style: "— Author, Title". Book files are usually named
 * "Author - Title - Subtitle (Year).epub": the extension, the year in brackets and the subtitle are
 * dropped, and the hyphen between author and title becomes a comma. A name without " - " is a title.
 */
export function sourceText(name: string): string {
  const base = name.replace(/\.[A-Za-z0-9]{2,5}$/, '').replace(/\s*[([]\d{4}[)\]]\s*$/, '').trim();
  const parts = base.split(/\s+[-\u2013\u2014]\s+/);
  const text = parts.length > 1 ? `${parts[0]}, ${parts[1]}` : base;
  return `\u2014 ${text}`;
}

function linkWidth(line: string): number {
  return Math.round(line.length * SRC_FONT * CHAR_W_RATIO) + LINK_ICON_W;
}

async function insertLinkLine(url: string, page: number, line: string, y: number, right: number): Promise<void> {
  const created: any = await PluginCommAPI.createElement(600); // ElementType.TYPE_LINK
  if (!created?.success || !created.result?.uuid) {
    throw new Error(created?.error?.message || 'createElement failed.');
  }
  const estW = linkWidth(line);
  const x = Math.max(LEFT_MARGIN + TEXT_INSET, Math.round(right - estW)); // right-aligned by computed width
  const el = {
    ...created.result,
    pageNum: page,
    layerNum: 0, // links are main-layer only
    link: {
      category: 0, // text link
      X: x,
      Y: y,
      width: estW,
      height: SRC_LINE_H,
      page,
      num: 0,
      index: 0,
      style: 0, // solid underline (the only styles the engine accepts are 0/1/2)
      linkType: 4, // URL
      destPath: url,
      destPage: 0,
      fontSize: SRC_FONT, // without this the link renders with no visible text
      fullText: line,
      showText: line,
      italic: 0,
    },
  };
  const ins: any = await PluginCommAPI.insertPageElements([el], page);
  log('insert link ->', JSON.stringify(ins));
  if (ins && ins.success === false) {
    throw new Error(ins.error?.message || 'Supernote refused the link.');
  }
}

/**
 * Writes the highlight onto the open page as an epigraph: the quote as a left-aligned TYPE_TEXT box
 * (no underline; the engine wraps it inside the rect), the source line ("— Title") as a
 * tappable, right-aligned TYPE_LINK on the line under it. Everything goes below the lowest element of any kind on the page.
 */
export async function writeLink(book: string, title: string, h: Highlight): Promise<void> {
  const url = await linkUrl(book, h);
  if (!url) {
    throw new Error('KOReader or the link server is not available.');
  }
  // Sizes differ between models (Nomad 1440x1920, Manta 1920x2560, ...), so everything is clamped
  // to the page. If there is no room left it refuses instead of overlapping.
  const { page, els, sw, sh } = await getPageContext();
  const quote = quoteText(h.text);
  const source = sourceText(title || book.slice(book.lastIndexOf('/') + 1));

  // One block, like an epigraph: the quote left-aligned, the source on the line under it, ending
  // where the quote's longest line ends. The block is only as wide as that (up to the page width).
  const left = LEFT_MARGIN;
  const maxW = sw - RIGHT_MARGIN - left;
  const longest = (text: string, w: number, ratio: number) =>
    Math.max(...wrapText(text, Math.max(10, Math.floor(w / (FONT_SIZE * ratio)))).map(l => l.length)) * FONT_SIZE * ratio;
  const sLines = wrapText(source, Math.max(10, Math.floor((maxW - LINK_ICON_W) / (SRC_FONT * CHAR_W_RATIO))));
  const srcW = Math.max(...sLines.map(linkWidth));
  // where the quote's text ends, estimated a little generously (measured ~0.43 x size a character)
  const textW = Math.min(maxW, Math.round(longest(quote, maxW, WRAP_W_LOW)));
  const blockW = Math.max(textW, Math.min(maxW, srcW));
  const right = left + TEXT_INSET + blockW; // where the quote's text ends, and the source with it
  // the box gets some room past the text, so the engine's own wrap keeps the lines we expect
  const boxRight = Math.min(left + maxW + TEXT_INSET, right + Math.round(blockW * 0.06) + 12);
  const boxW = boxRight - left - 2 * TEXT_INSET; // the width the engine wraps the text in
  // The engine wraps the text box itself; we estimate its line count to size the rect and to put
  // the source right under the last line. A spare line only when the estimate is borderline.
  const linesAt = (ratio: number) => wrapText(quote, Math.max(10, Math.floor(boxW / (FONT_SIZE * ratio)))).length;
  const lo = linesAt(WRAP_W_LOW), hi = linesAt(WRAP_W_HIGH);
  const qLineCount = hi;
  const quoteH = qLineCount * TEXT_LINE_H + PAD_Y * 2 + (hi !== lo ? TEXT_LINE_H : 0);
  const srcH = sLines.length * SRC_LINE_H;
  const top = els.length ? (await lowestBottom(els, sh)) + GAP : 200;
  const srcTop = top + PAD_Y + qLineCount * TEXT_LINE_H + SRC_GAP;
  if (Math.max(top + quoteH, srcTop + srcH) > sh - 40) {
    throw new Error(
      'This page is full: there is no room left below your notes for another quote. Add a new page, or remove something first.',
    );
  }

  // 1. the quote: a left-aligned TYPE_TEXT box, no underline
  const createdT: any = await PluginCommAPI.createElement(500); // ElementType.TYPE_TEXT
  if (!createdT?.success || !createdT.result?.uuid) {
    throw new Error(createdT?.error?.message || 'createElement failed.');
  }
  const textEl = {
    ...createdT.result,
    pageNum: page,
    layerNum: 0,
    textBox: {
      fontSize: FONT_SIZE,
      fontPath: null,
      textContentFull: quote,
      textRect: { left, top, right: boxRight, bottom: top + quoteH },
      textAlign: 0, // 0=left, 1=center, 2=right
      textBold: 0,
      textItalics: 1,
      textFrameWidthType: 0,
      textFrameStyle: 0,
      textEditable: 0,
    },
  };
  const insT: any = await PluginCommAPI.insertPageElements([textEl], page);
  log('insert textbox ->', JSON.stringify(insT));
  if (insT && insT.success === false) {
    throw new Error(insT.error?.message || 'Supernote refused the text box.');
  }

  // 2. the source line(s): right-aligned TYPE_LINK on the line under the quote, tappable
  for (let i = 0; i < sLines.length; i++) {
    await insertLinkLine(url, page, sLines[i], srcTop + i * SRC_LINE_H, right);
  }

  // leave the block selected (like a freshly drawn sticker): lasso the area it was inserted into
  const selRect = { left, top, right: boxRight, bottom: Math.min(Math.max(top + quoteH, srcTop + srcH), sh - 40) };
  try {
    await PluginCommAPI.lassoElements(selRect);
  } catch {
    // selection is a convenience; failing to select must not fail the insert
  }
}