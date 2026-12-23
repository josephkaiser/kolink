// The quote written on a note page (Option B): the highlight text as a centred TYPE_TEXT box
// (no underline, wraps inside its rect) plus the source line ("— Title") as a tappable
// TYPE_LINK below it. Supernote hands only http(s) URLs to Android, through the browser, so the
// link points at KOLink's own little server on the tablet (see native/KOLinkModule.java). A tap
// reaches that server, which leaves a jump request for KOReader and opens the book at the passage.
import { NativeModules } from 'react-native';
import { PluginCommAPI, PluginFileAPI, PluginManager } from 'sn-plugin-lib';
import type { Highlight } from './koreader';

const log = (...a: any[]) => console.log('KOLink link:', ...a);

const mod: any = NativeModules.KOLink;
let koreader: boolean | null = null;

const FONT_SIZE = 28;
// Measured on the Nomad: ~13.3px average glyph advance at fontSize 28 (~0.475 x fontSize).
// Deliberately overestimated so the estimated block is never too narrow.
const CHAR_W_RATIO = 0.5;
// Line pitch measured from a wrapped TYPE_TEXT box on the Nomad (~34px at fontSize 28).
const TEXT_LINE_H = Math.round(FONT_SIZE * 1.25); // 35
const PAD_Y = 12; // breathing room inside the text box rect
const GAP = 24; // vertical gap between blocks
const SIDE_MARGIN = 80; // left/right margin of the epigraph block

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

/** Insert one centred TYPE_LINK line (used for the source line under the quote). */
async function insertLinkLine(url: string, page: number, line: string, y: number, sw: number): Promise<void> {
  const created: any = await PluginCommAPI.createElement(600); // ElementType.TYPE_LINK
  if (!created?.success || !created.result?.uuid) {
    throw new Error(created?.error?.message || 'createElement failed.');
  }
  const estW = Math.round(line.length * FONT_SIZE * CHAR_W_RATIO);
  const x = Math.max(0, Math.round((sw - estW) / 2)); // centre by computed width
  const el = {
    ...created.result,
    pageNum: page,
    layerNum: 0, // links are main-layer only
    link: {
      category: 0, // text link
      X: x,
      Y: y,
      width: estW,
      height: TEXT_LINE_H,
      page,
      num: 0,
      index: 0,
      style: 0, // solid underline (the only styles the engine accepts are 0/1/2)
      linkType: 4, // URL
      destPath: url,
      destPage: 0,
      fontSize: FONT_SIZE, // without this the link renders with no visible text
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
 * Writes the highlight onto the open page as an epigraph: the quote as a centred TYPE_TEXT box
 * (no underline; the engine wraps it inside the rect), the source line ("— Title") as a
 * tappable TYPE_LINK below it. Everything goes below the lowest element of any kind on the page.
 */
export async function writeLink(book: string, title: string, h: Highlight): Promise<void> {
  const url = await linkUrl(book, h);
  if (!url) {
    throw new Error('KOReader or the link server is not available.');
  }
  // Sizes differ between models (Nomad 1440x1920, Manta 1920x2560, ...), so everything is clamped
  // to the page. If there is no room left it refuses instead of overlapping.
  const { page, els, sw, sh } = await getPageContext();
  const quote = h.text; // full highlight text: no truncation, no quotes, no citation
  // Strip a trailing file extension from the title (history.txt titles include ".epub").
  const cleanTitle = (title || book.slice(book.lastIndexOf('/') + 1)).replace(/\.[A-Za-z0-9]{2,5}$/, '');
  const source = `— ${cleanTitle}`;

  const left = SIDE_MARGIN;
  const right = sw - SIDE_MARGIN;
  const maxChars = Math.max(10, Math.floor((right - left) / (FONT_SIZE * CHAR_W_RATIO)));
  // The engine wraps the text box itself; we only estimate the line count to size the rect
  // (and add one line of slack, so a slightly different engine wrap can't clip the text).
  const qLines = wrapText(quote, maxChars);
  const sLines = wrapText(source, maxChars);
  const quoteH = qLines.length * TEXT_LINE_H + PAD_Y * 2 + TEXT_LINE_H; // +1 line slack
  const srcH = sLines.length * TEXT_LINE_H;
  const top = els.length ? (await lowestBottom(els, sh)) + GAP : 200;
  if (top + quoteH + GAP + srcH > sh - 40) {
    throw new Error(
      'This page is full: there is no room left below your notes for another quote. Add a new page, or remove something first.',
    );
  }

  // 1. the quote: a centred TYPE_TEXT box, no underline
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
      textRect: { left, top, right, bottom: top + quoteH },
      textAlign: 1, // 0=left, 1=center, 2=right
      textBold: 0,
      textItalics: 0,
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

  // 2. the source line(s): centred TYPE_LINK, tappable
  const srcTop = top + quoteH + GAP;
  for (let i = 0; i < sLines.length; i++) {
    await insertLinkLine(url, page, sLines[i], srcTop + i * TEXT_LINE_H, sw);
  }

  // leave the block selected (like a freshly drawn sticker): lasso the area it was inserted into
  const selRect = { left, top, right, bottom: Math.min(srcTop + srcH, sh - 40) };
  try {
    await PluginCommAPI.lassoElements(selRect);
  } catch {
    // selection is a convenience; failing to select must not fail the insert
  }
}