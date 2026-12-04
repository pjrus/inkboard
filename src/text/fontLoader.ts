import type { FontFamilyId } from "../document/schema";
import { FONTS, type FontStyleOptions } from "./fonts";

/**
 * Font loading for a local-first app.
 *
 * The @font-face declarations come from @fontsource, which Vite bundles
 * together with the WOFF2 files, so nothing is fetched from Google Fonts and
 * the app renders its fonts with no network at all. The same families are
 * needed as raw bytes when exporting a PDF; those come from the WOFF (v1)
 * variants, which are what @pdf-lib/fontkit can subset reliably.
 */

import "@fontsource/open-sans/latin-400.css";
import "@fontsource/open-sans/latin-400-italic.css";
import "@fontsource/open-sans/latin-700.css";
import "@fontsource/open-sans/latin-700-italic.css";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-400-italic.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/inter/latin-700-italic.css";
import "@fontsource/roboto/latin-400.css";
import "@fontsource/roboto/latin-400-italic.css";
import "@fontsource/roboto/latin-700.css";
import "@fontsource/roboto/latin-700-italic.css";
import "@fontsource/lato/latin-400.css";
import "@fontsource/lato/latin-400-italic.css";
import "@fontsource/lato/latin-700.css";
import "@fontsource/lato/latin-700-italic.css";

// WOFF (v1) copies for PDF embedding.
import interItalic from "@fontsource/inter/files/inter-latin-400-italic.woff?url";
import interRegular from "@fontsource/inter/files/inter-latin-400-normal.woff?url";
import interBoldItalic from "@fontsource/inter/files/inter-latin-700-italic.woff?url";
import interBold from "@fontsource/inter/files/inter-latin-700-normal.woff?url";
import latoItalic from "@fontsource/lato/files/lato-latin-400-italic.woff?url";
import latoRegular from "@fontsource/lato/files/lato-latin-400-normal.woff?url";
import latoBoldItalic from "@fontsource/lato/files/lato-latin-700-italic.woff?url";
import latoBold from "@fontsource/lato/files/lato-latin-700-normal.woff?url";
import openSansItalic from "@fontsource/open-sans/files/open-sans-latin-400-italic.woff?url";
import openSansRegular from "@fontsource/open-sans/files/open-sans-latin-400-normal.woff?url";
import openSansBoldItalic from "@fontsource/open-sans/files/open-sans-latin-700-italic.woff?url";
import openSansBold from "@fontsource/open-sans/files/open-sans-latin-700-normal.woff?url";
import robotoItalic from "@fontsource/roboto/files/roboto-latin-400-italic.woff?url";
import robotoRegular from "@fontsource/roboto/files/roboto-latin-400-normal.woff?url";
import robotoBoldItalic from "@fontsource/roboto/files/roboto-latin-700-italic.woff?url";
import robotoBold from "@fontsource/roboto/files/roboto-latin-700-normal.woff?url";

type VariantKey = "regular" | "bold" | "italic" | "bold-italic";

const FILES: Record<FontFamilyId, Record<VariantKey, string>> = {
  "open-sans": {
    regular: openSansRegular,
    bold: openSansBold,
    italic: openSansItalic,
    "bold-italic": openSansBoldItalic,
  },
  inter: {
    regular: interRegular,
    bold: interBold,
    italic: interItalic,
    "bold-italic": interBoldItalic,
  },
  roboto: {
    regular: robotoRegular,
    bold: robotoBold,
    italic: robotoItalic,
    "bold-italic": robotoBoldItalic,
  },
  lato: {
    regular: latoRegular,
    bold: latoBold,
    italic: latoItalic,
    "bold-italic": latoBoldItalic,
  },
};

export function fontVariantKey(style?: FontStyleOptions): VariantKey {
  if (style?.bold && style?.italic) return "bold-italic";
  if (style?.bold) return "bold";
  if (style?.italic) return "italic";
  return "regular";
}

let ready = false;
const readyListeners = new Set<() => void>();

/**
 * Ask the browser to load every bundled face, then notify listeners.
 */
export async function loadFonts(): Promise<void> {
  if (ready) return;
  try {
    if (typeof document !== "undefined" && document.fonts) {
      await Promise.all(
        FONTS.flatMap((f) => [
          document.fonts.load(`400 16px "${f.label}"`),
          document.fonts.load(`700 16px "${f.label}"`),
          document.fonts.load(`italic 400 16px "${f.label}"`),
          document.fonts.load(`italic 700 16px "${f.label}"`),
        ]),
      );
    }
  } catch (err) {
    console.warn("Some bundled fonts could not be loaded", err);
  }
  ready = true;
  for (const l of readyListeners) l();
}

export function onFontsReady(fn: () => void): () => void {
  if (ready) {
    fn();
    return () => {};
  }
  readyListeners.add(fn);
  return () => readyListeners.delete(fn);
}

const byteCache = new Map<string, Promise<Uint8Array>>();

/** Raw font bytes for PDF embedding. Cached, so repeated exports are cheap. */
export function loadFontBytes(
  id: FontFamilyId,
  style?: FontStyleOptions,
): Promise<Uint8Array> {
  const variant = fontVariantKey(style);
  const key = `${id}:${variant}`;
  let p = byteCache.get(key);
  if (!p) {
    const familyFiles = FILES[id] ?? FILES["open-sans"];
    const url = familyFiles[variant] ?? familyFiles.regular;
    p = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`Could not load font ${key} (${r.status})`);
        return r.arrayBuffer();
      })
      .then((b) => new Uint8Array(b))
      .catch((err) => {
        byteCache.delete(key);
        throw err;
      });
    byteCache.set(key, p);
  }
  return p;
}
