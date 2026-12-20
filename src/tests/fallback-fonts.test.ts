import test, { describe } from "node:test";
import assert from "node:assert/strict";
import postcss from "postcss";
import type { Font } from "fontkitten";
import {
  LOCAL_FALLBACKS,
  addFallbackFonts,
  advanceAtWeight,
  categoryOf,
  extentAt,
  hasSerifs,
  insertFallbacks,
  overrideValues,
  rangeCovers,
  type FontMetrics,
} from "../convert/fallback-fonts";

// Schibsted Grotesk regular / 700 from @capsizecss/metrics 4.5.0
const schibsted: FontMetrics = {
  unitsPerEm: 2048,
  ascent: 2000,
  descent: -528,
  lineGap: 0,
  xWidthAvg: 954,
};
const schibstedBold: FontMetrics = { ...schibsted, xWidthAvg: 1003 };

describe("metric-adjusted fallback fonts", () => {
  test("the overrides match Capsize's createFontStack (Schibsted Grotesk over Arial)", () => {
    const sans = LOCAL_FALLBACKS["sans-serif"];
    assert.deepEqual(overrideValues(schibsted, sans.regular.metrics), {
      ascentOverride: "93.4593%",
      descentOverride: "24.6733%",
      lineGapOverride: "0%",
      sizeAdjust: "104.4907%",
    });
    assert.deepEqual(overrideValues(schibstedBold, sans.bold.metrics), {
      ascentOverride: "95.709%",
      descentOverride: "25.2672%",
      lineGapOverride: "0%",
      sizeAdjust: "102.0346%",
    });
  });

  test("unicode-range coverage, including wildcards", () => {
    assert.ok(rangeCovers(undefined, 0x61));
    assert.ok(rangeCovers("U+??, U+131", 0x61));
    assert.ok(rangeCovers("U+0000-00FF", 0x61));
    assert.ok(!rangeCovers("U+370-3FF", 0x61));
    assert.ok(!rangeCovers("U+460-52F, U+1C80-1C88", 0x61));
  });

  test("the fallback goes right after the family, once, wherever the theme names it", () => {
    const root = postcss.parse(
      [
        'body { --font-text-theme: "Vollkorn", -apple-system, sans-serif; }',
        "p { font-family: var(--x, Vollkorn), serif; }",
        "h1 { font-family: VollkornSC, serif; }",
        '@font-face { font-family: Vollkorn; src: url("a.woff2"); }',
        'code { font-family: "Vollkorn", "Vollkorn Fallback", serif; }',
        "div { color: red; }",
      ].join("\n"),
    );
    insertFallbacks(root, ["Vollkorn"]);
    const css = root.toString();
    assert.match(
      css,
      /--font-text-theme: "Vollkorn", "Vollkorn Fallback", -apple-system, sans-serif;/,
    );
    assert.match(
      css,
      /font-family: var\(--x, Vollkorn, "Vollkorn Fallback"\), serif;/,
    );
    assert.match(css, /h1 \{ font-family: VollkornSC, serif; \}/);
    assert.match(
      css,
      /@font-face \{ font-family: Vollkorn; src: url\("a.woff2"\); \}/,
    );
    assert.match(
      css,
      /code \{ font-family: "Vollkorn", "Vollkorn Fallback", serif; \}/,
    );
  });

  test("embedded families get regular and bold fallback faces by category", async () => {
    const files = new Map([
      ["reg.woff2", new Uint8Array([1])],
      ["bold.woff2", new Uint8Array([2])],
      ["greek.woff2", new Uint8Array([3])],
      ["mono.woff2", new Uint8Array([4])],
    ]);
    const measured: string[] = [];
    const measure = async (data: Uint8Array) => {
      measured.push(String(data[0]));
      if (data[0] === 4)
        return {
          metrics: {
            unitsPerEm: 1000,
            ascent: 1025,
            descent: -275,
            lineGap: 0,
            xWidthAvg: 600,
          },
          category: "monospace" as const,
        };
      return {
        metrics: data[0] === 2 ? schibstedBold : schibsted,
        category: "sans-serif" as const,
      };
    };
    const css = [
      "@font-face { font-family: Grot; font-weight: 400; unicode-range: U+370-3FF; src: url(plugins/x/greek.woff2) format('woff2'); }",
      "@font-face { font-family: Grot; font-weight: 400; unicode-range: U+??; src: url(plugins/x/reg.woff2) format('woff2'); }",
      "@font-face { font-family: Grot; font-weight: 700; src: url(plugins/x/bold.woff2); }",
      "@font-face { font-family: Grot; font-style: italic; src: url(plugins/x/bold.woff2); }",
      '@font-face { font-family: "Code Font"; src: url("plugins/x/mono.woff2"); }',
      '@font-face { font-family: Remote; src: url("https://example.com/r.woff2"); }',
      "body { --font-text-theme: Grot, sans-serif; --font-monospace-theme: 'Code Font', monospace; --x: Remote; }",
    ].join("\n");
    const out = await addFallbackFonts(css, files, measure);
    assert.deepEqual(out.families, ["Grot", "Code Font"]);
    assert.deepEqual(measured.sort(), ["1", "2", "4", "4"]); // never the greek-only face
    assert.match(
      out.css,
      /--font-text-theme: Grot, "Grot Fallback", sans-serif;/,
    );
    assert.match(
      out.css,
      /--font-monospace-theme: 'Code Font', "Code Font Fallback", monospace;/,
    );
    assert.match(out.css, /--x: Remote;/);
    const faces = out.css.split("@font-face {\n").slice(1);
    assert.equal(faces.length, 4);
    assert.match(
      faces[0]!,
      /"Grot Fallback";[\s\S]*local\("Arial"\)[\s\S]*font-weight: 100 549;[\s\S]*size-adjust: 104\.4907%;/,
    );
    assert.match(
      faces[1]!,
      /local\("Arial Bold"\)[\s\S]*font-weight: 550 900;[\s\S]*size-adjust: 102\.0346%;/,
    );
    assert.match(
      faces[2]!,
      /"Code Font Fallback";[\s\S]*local\("Courier New"\)[\s\S]*size-adjust: 99\.9837%;/,
    );
  });

  test("fonts that can't be measured, and sheets without embedded fonts, are unchanged", async () => {
    const css =
      "@font-face { font-family: X; src: url(plugins/x/a.woff2); } p { font-family: X; }";
    const files = new Map([["a.woff2", new Uint8Array([0])]]);
    assert.deepEqual(
      await addFallbackFonts(css, files, async () => undefined),
      {
        css,
        families: [],
      },
    );
    assert.deepEqual(
      await addFallbackFonts("p { font-family: X; }", new Map()),
      {
        css: "p { font-family: X; }",
        families: [],
      },
    );
  });
});

// A glyph outline from rectangles (x0, y0, x1, y1), as fontkitten paths.
const glyph = (rects: number[][], advanceWidth = 600, id = 1) => ({
  id,
  advanceWidth,
  path: {
    commands: rects.flatMap(([x0, y0, x1, y1]) => [
      { command: "moveTo", args: [x0, y0] },
      { command: "lineTo", args: [x1, y0] },
      { command: "lineTo", args: [x1, y1] },
      { command: "lineTo", args: [x0, y1] },
      { command: "closePath", args: [] },
    ]),
  },
});
// `n` stems (sans), and the same stems with feet (serif)
const sansN = glyph([
  [100, 0, 180, 500],
  [400, 0, 480, 500],
]);
const serifN = glyph([
  [100, 0, 180, 500],
  [400, 0, 480, 500],
  [40, 0, 240, 30],
  [340, 0, 540, 30],
]);
const fakeFont = (n: object, extra: object = {}) =>
  ({
    unitsPerEm: 1000,
    xHeight: 500,
    "OS/2": { sFamilyClass: 0, panose: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    hasGlyphForCodePoint: () => true,
    glyphForCodePoint: (cp: number) =>
      cp === 0x6e ? n : glyph([], cp === 0x69 ? 250 : 800),
    ...extra,
  }) as unknown as Font;

describe("font category", () => {
  test("outline extent at a height", () => {
    assert.equal(extentAt(sansN as never, 250), 380);
    assert.equal(extentAt(serifN as never, 10), 500);
    assert.equal(extentAt(serifN as never, 600), undefined);
  });

  test("serifs are found from the shape of n when OS/2 and PANOSE are empty", () => {
    assert.equal(hasSerifs(fakeFont(sansN)), false);
    assert.equal(hasSerifs(fakeFont(serifN)), true);
    assert.equal(categoryOf(fakeFont(sansN)), "sans-serif");
    assert.equal(categoryOf(fakeFont(serifN)), "serif");
    // the font's own classification wins
    assert.equal(
      categoryOf(
        fakeFont(serifN, { "OS/2": { sFamilyClass: 8 << 8, panose: [] } }),
      ),
      "sans-serif",
    );
    // monospace: `i` as wide as `M`
    assert.equal(
      categoryOf(fakeFont(sansN, { glyphForCodePoint: () => glyph([], 600) })),
      "monospace",
    );
  });

  test("advance widths at a weight follow the HVAR deltas (avar-free, one region)", () => {
    const font = {
      glyphForCodePoint: () => glyph([], 500, 0),
      fvar: {
        axis: [
          { axisTag: "wght", minValue: 300, defaultValue: 300, maxValue: 900 },
        ],
      },
      HVAR: {
        itemVariationStore: {
          variationRegionList: {
            variationRegions: [[{ startCoord: 0, peakCoord: 1, endCoord: 1 }]],
          },
          itemVariationData: [
            {
              regionIndexCount: 1,
              regionIndexes: [0],
              deltaSets: [{ deltas: [60] }],
            },
          ],
        },
      },
    } as unknown as Font;
    // 400 is 1/6 of the way from 300 to 900
    assert.equal(advanceAtWeight(font, 400)!(0x6e), 510);
    assert.equal(advanceAtWeight(font, 900)!(0x6e), 560);
    assert.equal(advanceAtWeight(font, 100)!(0x6e), 500);
    assert.equal(
      advanceAtWeight({ glyphForCodePoint: () => glyph([]) } as never, 400),
      undefined,
    );
  });
});
