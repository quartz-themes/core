/**
 * Metric-adjusted fallback fonts for a theme's embedded web fonts.
 *
 * Themes load their fonts with `font-display: swap` (or the browser's default
 * block-then-swap), so text first renders in the next font of the stack and
 * reflows when the web font arrives. For each embedded family this adds a
 * local fallback face (Arial / Times New Roman / Courier New, by the font's
 * category, plus their metric-compatible Liberation and Croscore fonts) whose
 * `size-adjust` and `ascent-/descent-/line-gap-override` make it take the
 * same space as the web font, and puts it right after the family wherever the
 * theme names it. Same math as Quartz core's fonts built-in (and Capsize's
 * `createFontStack`).
 *
 * Themes embed arbitrary, often renamed fonts ("NL Garamond", "iA Writer
 * Quattro V"), so metrics are measured from the embedded files themselves
 * with `@capsizecss/unpack`, not looked up by name.
 */
import { fromBuffer } from "@capsizecss/unpack";
import { create, type Font } from "fontkitten";
import postcss, { type AtRule, type Root } from "postcss";
import safeParse from "postcss-safe-parser";

export interface FontMetrics {
  ascent: number;
  descent: number;
  lineGap: number;
  unitsPerEm: number;
  /** average character width of the latin subset (Capsize's xWidthAvg) */
  xWidthAvg: number;
}

type Category = "sans-serif" | "serif" | "monospace";

interface LocalFallback {
  generic: Category;
  regular: { metrics: FontMetrics; locals: string[] };
  bold: { metrics: FontMetrics; locals: string[] };
}

// Metrics of the local fallback fonts, from @capsizecss/metrics 4.5.0 (arial,
// arial/700, timesNewRoman, …; latin xWidthAvg). Liberation and Croscore fonts
// share them (metric-compatible).
const m = (
  unitsPerEm: number,
  ascent: number,
  descent: number,
  lineGap: number,
  xWidthAvg: number,
): FontMetrics => ({ unitsPerEm, ascent, descent, lineGap, xWidthAvg });

export const LOCAL_FALLBACKS: Record<Category, LocalFallback> = {
  "sans-serif": {
    generic: "sans-serif",
    regular: {
      metrics: m(2048, 1854, -434, 67, 913),
      locals: [
        "Arial",
        "ArialMT",
        "Liberation Sans",
        "LiberationSans",
        "Arimo",
      ],
    },
    bold: {
      metrics: m(2048, 1854, -434, 67, 983),
      locals: [
        "Arial Bold",
        "Arial-BoldMT",
        "Liberation Sans Bold",
        "LiberationSans-Bold",
        "Arimo Bold",
        "Arimo-Bold",
      ],
    },
  },
  serif: {
    generic: "serif",
    regular: {
      metrics: m(2048, 1825, -443, 87, 832),
      locals: [
        "Times New Roman",
        "TimesNewRomanPSMT",
        "Liberation Serif",
        "LiberationSerif",
        "Tinos",
      ],
    },
    bold: {
      metrics: m(2048, 1825, -443, 87, 886),
      locals: [
        "Times New Roman Bold",
        "TimesNewRomanPS-BoldMT",
        "Liberation Serif Bold",
        "LiberationSerif-Bold",
        "Tinos Bold",
        "Tinos-Bold",
      ],
    },
  },
  monospace: {
    generic: "monospace",
    regular: {
      metrics: m(2048, 1705, -615, 0, 1229),
      locals: [
        "Courier New",
        "CourierNewPSMT",
        "Liberation Mono",
        "LiberationMono",
        "Cousine",
      ],
    },
    bold: {
      metrics: m(2048, 1705, -615, 0, 1229),
      locals: [
        "Courier New Bold",
        "CourierNewPS-BoldMT",
        "Liberation Mono Bold",
        "LiberationMono-Bold",
        "Cousine Bold",
        "Cousine-Bold",
      ],
    },
  },
};

/** Capsize's 4-decimal percentage. */
const percent = (value: number) => `${parseFloat((value * 100).toFixed(4))}%`;

/** The overrides that make `fallback` occupy the space of `font` (Capsize's createFontStack). */
export function overrideValues(font: FontMetrics, fallback: FontMetrics) {
  const fontRatio = font.xWidthAvg / font.unitsPerEm;
  const fallbackRatio = fallback.xWidthAvg / fallback.unitsPerEm;
  const sizeAdjust = fontRatio && fallbackRatio ? fontRatio / fallbackRatio : 1;
  const em = font.unitsPerEm * sizeAdjust;
  return {
    ascentOverride: percent(font.ascent / em),
    descentOverride: percent(Math.abs(font.descent) / em),
    lineGapOverride: percent(font.lineGap / em),
    sizeAdjust: percent(sizeAdjust),
  };
}

type Glyph = ReturnType<Font["glyphForCodePoint"]>;

/**
 * Horizontal extent of a glyph's outline at height `y` (curves flattened), or
 * undefined when the outline doesn't reach it.
 */
export function extentAt(glyph: Glyph, y: number): number | undefined {
  const crossings: number[] = [];
  let start: [number, number] = [0, 0];
  let prev: [number, number] = [0, 0];
  const edge = (to: [number, number]) => {
    const [ax, ay] = prev;
    const [bx, by] = to;
    if (ay <= y !== by <= y)
      crossings.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
    prev = to;
  };
  const steps = 8;
  for (const { command, args: a } of glyph.path.commands) {
    if (command === "moveTo") {
      edge(start); // close the previous contour
      start = prev = [a[0]!, a[1]!];
    } else if (command === "lineTo") edge([a[0]!, a[1]!]);
    else if (command === "quadraticCurveTo") {
      const [x0, y0] = prev;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const u = 1 - t;
        edge([
          u * u * x0 + 2 * u * t * a[0]! + t * t * a[2]!,
          u * u * y0 + 2 * u * t * a[1]! + t * t * a[3]!,
        ]);
      }
    } else if (command === "bezierCurveTo") {
      const [x0, y0] = prev;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const u = 1 - t;
        edge([
          u * u * u * x0 +
            3 * u * u * t * a[0]! +
            3 * u * t * t * a[2]! +
            t * t * t * a[4]!,
          u * u * u * y0 +
            3 * u * u * t * a[1]! +
            3 * u * t * t * a[3]! +
            t * t * t * a[5]!,
        ]);
      }
    } else if (command === "closePath") edge(start);
  }
  edge(start);
  if (crossings.length < 2) return undefined;
  return Math.max(...crossings) - Math.min(...crossings);
}

/**
 * Serifs make the stems of `n` wider at the baseline than at mid x-height; a
 * sans-serif `n` is as wide at both (measured: 0 for Figtree, Schibsted
 * Grotesk, Source Sans, JetBrains Mono; 4.7–17.7% of the em for Vollkorn,
 * Young Serif, Source Serif 4, Bodoni Moda).
 */
export function hasSerifs(font: Font): boolean | undefined {
  if (!font.hasGlyphForCodePoint(0x6e)) return undefined;
  const glyph = font.glyphForCodePoint(0x6e);
  const xHeight = font.xHeight > 0 ? font.xHeight : font.unitsPerEm / 2;
  const mid = extentAt(glyph, xHeight * 0.5);
  const foot = extentAt(glyph, xHeight * 0.04);
  if (mid === undefined || foot === undefined) return undefined;
  return (foot - mid) / font.unitsPerEm > 0.02;
}

/**
 * Monospace when `i` and `M` are as wide; serif/sans from OS/2's family class
 * or PANOSE, and when a font leaves those empty (Google Fonts' subsets do),
 * from the shape of its `n` ({@link hasSerifs}).
 */
export function categoryOf(font: Font): Category {
  if (font.hasGlyphForCodePoint(0x69) && font.hasGlyphForCodePoint(0x4d)) {
    const i = font.glyphForCodePoint(0x69).advanceWidth;
    if (i && i === font.glyphForCodePoint(0x4d).advanceWidth)
      return "monospace";
  }
  const os2 = font["OS/2"];
  const familyClass = (os2?.sFamilyClass ?? 0) >> 8;
  if (familyClass >= 1 && familyClass <= 7) return "serif";
  if (familyClass === 8) return "sans-serif";
  const panose = os2?.panose;
  if (panose?.[0] === 2) {
    if (panose[3] === 9) return "monospace";
    if (panose[1]! >= 2 && panose[1]! <= 10) return "serif";
    if (panose[1]! >= 11 && panose[1]! <= 13) return "sans-serif";
  }
  return hasSerifs(font) ? "serif" : "sans-serif";
}

/** Rough English letter frequencies, for comparing widths across instances. */
const FREQ: [number, number][] = Object.entries({
  " ": 18.2,
  e: 9.6,
  t: 6.8,
  a: 6.1,
  o: 6.1,
  i: 5.6,
  n: 5.4,
  s: 5,
  r: 4.8,
  h: 3.9,
  l: 3.1,
  d: 2.9,
  c: 2.5,
  u: 2.2,
  m: 1.9,
  f: 1.6,
  p: 1.6,
  g: 1.5,
  w: 1.4,
  y: 1.3,
  b: 1.2,
  v: 0.8,
  k: 0.6,
}).map(([c, f]) => [c.codePointAt(0)!, f]);

/**
 * Advance widths at a `wght` value, from the font's HVAR table (fontkitten's
 * own `getVariation` fails on WOFF2 files). Same math as fontkitten's
 * GlyphVariationProcessor; undefined without fvar/HVAR.
 */
export function advanceAtWeight(
  font: Font,
  weight: number,
): ((codePoint: number) => number) | undefined {
  const f = font as any;
  const axes: any[] | undefined = f.fvar?.axis;
  const store = f.HVAR?.itemVariationStore;
  if (!axes || !store) return undefined;
  const coords = axes.map((axis) => {
    const value =
      axis.axisTag.trim() === "wght"
        ? Math.min(axis.maxValue, Math.max(axis.minValue, weight))
        : axis.defaultValue;
    const span =
      value < axis.defaultValue
        ? axis.defaultValue - axis.minValue
        : axis.maxValue - axis.defaultValue;
    return span ? (value - axis.defaultValue) / span : 0;
  });
  f.avar?.segment?.forEach((segment: any, i: number) => {
    const map: any[] = segment.correspondence;
    for (let j = 1; j < map.length; j++) {
      if (coords[i]! < map[j].fromCoord || j === map.length - 1) {
        const a = map[j - 1];
        const b = map[j];
        coords[i] =
          b.fromCoord === a.fromCoord
            ? b.toCoord
            : ((coords[i]! - a.fromCoord) * (b.toCoord - a.toCoord)) /
                (b.fromCoord - a.fromCoord) +
              a.toCoord;
        break;
      }
    }
  });
  const scalar = (regionIndex: number) =>
    (store.variationRegionList.variationRegions[regionIndex] as any[]).reduce(
      (
        product: number,
        { startCoord: s, peakCoord: p, endCoord: e },
        j: number,
      ) => {
        const c = coords[j]!;
        if (s > p || p > e || p === 0 || (s < 0 && e > 0)) return product;
        if (c < s || c > e) return 0;
        if (c === p) return product;
        return product * (c < p ? (c - s) / (p - s) : (e - c) / (e - p));
      },
      1,
    );
  return (codePoint) => {
    const glyph = font.glyphForCodePoint(codePoint);
    const map = f.HVAR.advanceWidthMapping;
    const { outerIndex, innerIndex } = map
      ? map.mapData[Math.min(glyph.id, map.mapCount - 1)]
      : { outerIndex: 0, innerIndex: glyph.id };
    const data = store.itemVariationData[outerIndex];
    const deltas: number[] | undefined = data?.deltaSets[innerIndex]?.deltas;
    if (!deltas) return glyph.advanceWidth;
    let delta = 0;
    for (let k = 0; k < data.regionIndexCount; k++)
      delta += deltas[k]! * scalar(data.regionIndexes[k]);
    return glyph.advanceWidth + delta;
  };
}

const averageWidth = (advance: (codePoint: number) => number) =>
  FREQ.reduce((sum, [cp, f]) => sum + advance(cp) * f, 0);

/**
 * Metrics and category of a font file; undefined when it can't be read. For a
 * variable font with a weight axis, the average width is the one at `weight`
 * (Capsize measures the default instance, which may be Light or Black).
 */
export async function measureFont(
  data: Uint8Array,
  weight = 400,
): Promise<{ metrics: FontMetrics; category: Category } | undefined> {
  try {
    const buffer = Buffer.from(data);
    const unpacked = await fromBuffer(buffer);
    const font = create(buffer);
    if (!("glyphForCodePoint" in font)) return undefined;
    let xWidthAvg = unpacked.subsets?.latin?.xWidthAvg ?? unpacked.xWidthAvg;
    const atWeight = advanceAtWeight(font, weight);
    if (atWeight) {
      const base = averageWidth(
        (cp) => font.glyphForCodePoint(cp).advanceWidth,
      );
      const scaled = averageWidth(atWeight);
      if (base > 0 && scaled > 0)
        xWidthAvg = Math.round((xWidthAvg * scaled) / base);
    }
    return {
      metrics: {
        ascent: unpacked.ascent,
        descent: unpacked.descent,
        lineGap: unpacked.lineGap,
        unitsPerEm: unpacked.unitsPerEm,
        xWidthAvg,
      },
      category: categoryOf(font),
    };
  } catch {
    return undefined;
  }
}

const parse = (css: string): Root => {
  try {
    return postcss.parse(css);
  } catch {
    return safeParse(css) as Root;
  }
};

const unquote = (s: string) =>
  s
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2")
    .trim();

/** Whether a unicode-range (`U+0-FF, U+131`, `U+??`) covers a code point. */
export function rangeCovers(range: string | undefined, cp: number): boolean {
  if (!range) return true;
  return range.split(",").some((part) => {
    const r = part.trim().replace(/^u\+/i, "");
    if (!r) return false;
    const [a, b] = r.includes("-")
      ? r.split("-")
      : [r.replace(/\?/g, "0"), r.replace(/\?/g, "F")];
    const lo = parseInt(a!, 16);
    const hi = parseInt(b ?? a!, 16);
    return !Number.isNaN(lo) && !Number.isNaN(hi) && lo <= cp && cp <= hi;
  });
}

/** `400`, `bold`, `100 900` → [min, max]. */
function weightRange(value: string | undefined): [number, number] {
  const words = (value ?? "400").trim().toLowerCase().split(/\s+/);
  const n = (w: string) =>
    w === "bold" ? 700 : w === "normal" ? 400 : Number(w) || 400;
  const lo = n(words[0]!);
  return [lo, words[1] ? n(words[1]) : lo];
}

interface Face {
  family: string;
  weight: [number, number];
  file: string;
}

/** The theme's latin, upright faces that point at one of `files`. */
function embeddedFaces(root: Root, files: Map<string, Uint8Array>): Face[] {
  const faces: Face[] = [];
  root.walkAtRules(/^font-face$/i, (at: AtRule) => {
    const decl = (prop: RegExp) => {
      let value: string | undefined;
      at.walkDecls(prop, (d) => {
        value = d.value;
      });
      return value;
    };
    const family = unquote(decl(/^font-family$/i) ?? "");
    const style = (decl(/^font-style$/i) ?? "normal").toLowerCase();
    if (!family || style.startsWith("italic") || style.startsWith("oblique"))
      return;
    if (!rangeCovers(decl(/^unicode-range$/i), 0x61)) return;
    const src = decl(/^src$/i) ?? "";
    const file = [...src.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)]
      .map((u) => u[1]!.split("/").pop()!)
      .find((name) => files.has(name));
    if (!file) return;
    faces.push({ family, weight: weightRange(decl(/^font-weight$/i)), file });
  });
  return faces;
}

const distance = ([lo, hi]: [number, number], w: number) =>
  w < lo ? lo - w : w > hi ? w - hi : 0;

const quote = (name: string) => `"${name.replace(/["\\]/g, "")}"`;

function fontFace(
  family: string,
  weight: string,
  locals: string[],
  o: ReturnType<typeof overrideValues>,
) {
  return [
    "@font-face {",
    `  font-family: ${quote(family)};`,
    `  src: ${locals.map((l) => `local(${quote(l)})`).join(", ")};`,
    `  font-weight: ${weight};`,
    `  ascent-override: ${o.ascentOverride};`,
    `  descent-override: ${o.descentOverride};`,
    `  line-gap-override: ${o.lineGapOverride};`,
    `  size-adjust: ${o.sizeAdjust};`,
    "}",
  ].join("\n");
}

export const fallbackName = (family: string) => `${family} Fallback`;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Inserts `"<family> Fallback"` right after each list item naming one of
 * `families` in font-family declarations and custom properties.
 */
export function insertFallbacks(root: Root, families: string[]): void {
  if (!families.length) return;
  const alternatives = families.map(escapeRegExp).join("|");
  const item = new RegExp(
    `(^|[,(]\\s*)(["']?)(${alternatives})\\2(?=\\s*(?:,|\\)|!|$))(?!\\s*,\\s*["']?(?:${alternatives}) Fallback)`,
    "gi",
  );
  root.walkDecls((d) => {
    if (!/^(font-family|--.*)$/i.test(d.prop)) return;
    const parent = d.parent;
    if (
      parent?.type === "atrule" &&
      /^font-face$/i.test((parent as AtRule).name)
    )
      return;
    if (!item.test(d.value)) return;
    item.lastIndex = 0;
    d.value = d.value.replace(
      item,
      (whole, lead: string, q: string, name: string) => {
        const family = families.find(
          (f) => f.toLowerCase() === name.toLowerCase(),
        )!;
        return `${lead}${q}${name}${q}, ${quote(fallbackName(family))}`;
      },
    );
  });
}

/**
 * Adds metric-adjusted fallbacks for the embedded fonts (`files`: the font
 * files extractFontData moved out of the stylesheet, by file name) to `css`.
 * Families whose files can't be read are left alone.
 */
export async function addFallbackFonts(
  css: string,
  files: Map<string, Uint8Array>,
  measure: typeof measureFont = measureFont,
): Promise<{ css: string; families: string[] }> {
  if (!files.size || !/@font-face/i.test(css)) return { css, families: [] };
  const root = parse(css);
  const byFamily = new Map<string, Face[]>();
  for (const face of embeddedFaces(root, files)) {
    const key = face.family.toLowerCase();
    byFamily.set(key, [...(byFamily.get(key) ?? []), face]);
  }
  const rules: string[] = [];
  const families: string[] = [];
  for (const faces of byFamily.values()) {
    const pick = (w: number) =>
      [...faces].sort(
        (a, b) => distance(a.weight, w) - distance(b.weight, w),
      )[0]!;
    const regularFace = pick(400);
    const boldFace = pick(700);
    const regular = await measure(files.get(regularFace.file)!, 400);
    if (!regular) continue;
    const bold = (await measure(files.get(boldFace.file)!, 700)) ?? regular;
    const local = LOCAL_FALLBACKS[regular.category];
    const family = regularFace.family;
    rules.push(
      fontFace(
        fallbackName(family),
        "100 549",
        local.regular.locals,
        overrideValues(regular.metrics, local.regular.metrics),
      ),
      fontFace(
        fallbackName(family),
        "550 900",
        local.bold.locals,
        overrideValues(bold.metrics, local.bold.metrics),
      ),
    );
    families.push(family);
  }
  if (!families.length) return { css, families };
  insertFallbacks(root, families);
  return { css: `${root.toString()}\n${rules.join("\n")}\n`, families };
}
