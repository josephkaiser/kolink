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
  // under the lasso when there is one, otherwise near the top of the page; everything clamped to
  // the screen, since sizes differ between models (Nomad 1440x1920, Manta 1920x2560, ...)
  const sw = Math.max(Dimensions.get('window').width, Dimensions.get('screen').width);
  const sh = Math.max(Dimensions.get('window').height, Dimensions.get('screen').height);
  let rect = {
    left: 80,
    top: 200,
    right: Math.round(Math.min(1200, sw - 80)),
    bottom: Math.round(Math.min(260, sh - 80)),
  };
  try {
    const g: any = await PluginCommAPI.getLassoRect();
    const r = g?.success ? g.result : null;
    if (r && typeof r.left === 'number' && r.bottom - r.top > 10) {
      // sn-plugin-lib's RectSchema requires integer pixels; the lasso can report fractions
      const left = Math.round(Math.min(Math.max(r.left, 0), sw - 200));
      const right = Math.round(Math.min(Math.max(r.right, left + 200), sw - 40));
      const top = Math.round(Math.min(r.bottom + 16, sh - 120));
      rect = { left, top, right, bottom: Math.round(Math.min(top + 90, sh - 40)) };
    }
  } catch {
    // no lasso: use the default spot
  }
  const label = h.text; // full highlight text: no truncation, no quotes, no citation
  // Insert as a real TYPE_LINK element (not inline text): elements can be selected and moved,
  // like stickers, instead of being fixed in place.
  const created: any = await PluginCommAPI.createElement(600); // ElementType.TYPE_LINK
  log('createElement ->', JSON.stringify(created && { success: created.success, uuid: created.result?.uuid }));
  if (!created?.success || !created.result?.uuid) {
    throw new Error(created?.error?.message || 'createElement failed.');
  }
  const el: any = created.result;
  const pageRes: any = await PluginCommAPI.getCurrentPageNum();
  const page = typeof pageRes?.result === 'number' ? pageRes.result : 0;
  el.pageNum = page;
  el.layerNum = 0; // links are main-layer only
  el.link = {
    category: 0, // text link
    X: rect.left,
    Y: rect.top,
    width: rect.right - rect.left,
    height: rect.bottom - rect.top,
    page,
    num: 0,
    index: 0,
    style: 0, // 0=solid underline (no border box), 1=solid border, 2=dashed border
    linkType: 4, // URL
    destPath: url,
    destPage: 0,
    fontSize: 28, // without this the link renders with no visible text
    fullText: label,
    showText: label,
    italic: 0,
  };
  const ins: any = await PluginCommAPI.insertPageElements([el], page);
  log('insertPageElements ->', JSON.stringify(ins));
  if (ins && ins.success === false) {
    throw new Error(ins.error?.message || 'Supernote refused the link.');
  }
  // leave the link selected (like a freshly drawn sticker): lasso the area it was inserted into
  try {
    const sel: any = await PluginCommAPI.lassoElements(rect);
    log('lasso after insert ->', JSON.stringify(sel));
    if (sel?.success) {
      const els: any = await PluginCommAPI.getLassoElements();
      const list = Array.isArray(els?.result) ? els.result : [];
      log('lassoed elements:', list.length, JSON.stringify(list.map((e: any) => ({ type: e.type, numInPage: e.numInPage }))));
    }
  } catch (e: any) {
    log('lasso after insert failed:', e?.message || e);
  }
}
