import fs from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { FRAMES, type Device, type Located, type Region } from "../shared/types.js";

// Vision input degrades on very tall images, and drafts are a screen, not a page.
const MAX_SHOT_HEIGHT = 4000;
const MAX_DOC_HEIGHT = 12000;

let browser: Promise<Browser> | null = null;

/** Prefers the installed Chrome because Playwright's own build skips older macOS versions. */
function launch(): Promise<Browser> {
  browser ??= chromium
    .launch({ channel: "chrome" })
    .catch(() => chromium.launch())
    .catch((error) => {
      browser = null;
      throw error;
    });
  return browser;
}

/** How a draft is laid out: one device frame, or a flow's strip of steps, as wide as it turns out to be. */
export interface Layout {
  /** A flow's strip: measured on capture, then given back for pointing. */
  flow?: boolean;
  /** The strip's measured width, once known. */
  width?: number | null;
}

// A strip of up to six steps, with room for the moves between them.
const MAX_STRIP_WIDTH = 8000;

/**
 * Loads a draft with the viewer's restrictions: no scripts, no network. `tall` sizes the
 * viewport to the whole document, so document coordinates and viewport coordinates match.
 * A flow's strip starts wide and is narrowed to the width it actually takes.
 */
async function withDraft<T>(html: string, device: Device, tall: boolean, use: (page: Page) => Promise<T>, layout: Layout = {}): Promise<T> {
  const { height } = FRAMES[device];
  let width = layout.flow ? (layout.width ?? MAX_STRIP_WIDTH) : FRAMES[device].width;
  const context = await (await launch()).newContext({ viewport: { width, height }, javaScriptEnabled: false, offline: true });
  try {
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "load", timeout: 15000 });
    if (layout.flow && !layout.width) {
      width = Math.min(MAX_STRIP_WIDTH, Math.max(FRAMES[device].width, await page.evaluate(() => document.documentElement.scrollWidth)));
      await page.setViewportSize({ width, height });
    }
    if (tall) await page.setViewportSize({ width, height: await documentHeight(page, height) });
    return await use(page);
  } finally {
    await context.close();
  }
}

async function documentHeight(page: Page, frameHeight: number): Promise<number> {
  const measured = await page.evaluate(() => document.documentElement.scrollHeight);
  return Math.min(Math.max(measured, frameHeight), MAX_DOC_HEIGHT);
}

/** Saves a screenshot and returns the document's size. Width is only recorded for a flow's strip. */
export async function captureScreenshot(html: string, device: Device, file: string, layout: Layout = {}): Promise<{ height: number; width: number | null; marks: Record<string, Region[]> }> {
  return withDraft(html, device, false, async (page) => {
    const { height } = FRAMES[device];
    const width = page.viewportSize()!.width;
    const docHeight = await documentHeight(page, height);
    const png = await page.screenshot({
      clip: { x: 0, y: 0, width, height: Math.min(docHeight, MAX_SHOT_HEIGHT) },
      fullPage: true,
    });
    fs.writeFileSync(file, png);
    // Where each labelled part is: the elements the model tagged data-mark="name". A part on several
    // elements keeps each box (up to 6); tiny or hidden ones are skipped.
    const marks = await page.evaluate(() => {
      const out: Record<string, { x: number; y: number; width: number; height: number }[]> = {};
      for (const el of document.querySelectorAll("[data-mark]")) {
        const b = el.getBoundingClientRect();
        if (b.width < 2 || b.height < 2) continue;
        const box = { x: Math.round(b.left + scrollX), y: Math.round(b.top + scrollY), width: Math.round(b.width), height: Math.round(b.height) };
        for (const name of (el.getAttribute("data-mark") ?? "").toLowerCase().split(/\s+/).filter(Boolean)) {
          const list = (out[name] ??= []);
          if (list.length < 6) list.push(box);
        }
      }
      return out;
    });
    return { height: docHeight, width: layout.flow ? width : null, marks };
  }, layout);
}

/**
 * Finds what the designer pointed at. A click takes the element under it. A drag takes the
 * smallest element that contains the whole region, so "this block" means the block.
 */
export async function locate(html: string, device: Device, region: Region, layout: Layout = {}): Promise<Located> {
  return withDraft(html, device, true, (page) =>
    page.evaluate((r) => {
      const isClick = r.width < 6 && r.height < 6;
      let el: Element = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) ?? document.body;
      if (!isClick) {
        while (el.parentElement && el !== document.body) {
          const b = el.getBoundingClientRect();
          if (b.left <= r.x + 3 && b.top <= r.y + 3 && b.right >= r.x + r.width - 3 && b.bottom >= r.y + r.height - 3) break;
          el = el.parentElement;
        }
      }
      const parts: string[] = [];
      for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
        let part = node.tagName.toLowerCase();
        if (node.id) part += `#${node.id}`;
        else {
          const classes = [...node.classList].slice(0, 2);
          if (classes.length) part += `.${classes.join(".")}`;
          const same = node.parentElement ? [...node.parentElement.children].filter((c) => c.tagName === node!.tagName) : [];
          if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
        }
        parts.unshift(part);
      }
      const b = el.getBoundingClientRect();
      const outer = el.outerHTML;
      return {
        elementPath: parts.join(" > "),
        elementHtml: outer.length > 1200 ? `${outer.slice(0, 1200)}…` : outer,
        box: { x: Math.round(b.left), y: Math.round(b.top), width: Math.round(b.width), height: Math.round(b.height) },
      };
    }, region),
  layout);
}

/** Saves the pointed-at area with a little surrounding context. */
export async function cropRegion(html: string, device: Device, region: Region, file: string, layout: Layout = {}): Promise<void> {
  await withDraft(html, device, true, async (page) => {
    const { width } = page.viewportSize()!;
    const docHeight = page.viewportSize()!.height;
    const pad = 24;
    const x = Math.max(0, region.x - pad);
    const y = Math.max(0, region.y - pad);
    const clip = {
      x,
      y,
      width: Math.max(1, Math.min(width - x, region.width + pad * 2, 1600)),
      height: Math.max(1, Math.min(docHeight - y, region.height + pad * 2, 1600)),
    };
    fs.writeFileSync(file, await page.screenshot({ clip }));
  }, layout);
}

export async function closeBrowser() {
  if (browser) await (await browser).close();
  browser = null;
}
