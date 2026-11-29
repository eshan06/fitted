import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { parseGuide } from "./guide";
import { css } from "./guide-css";

// ARCHITECTURE §9: the size guide's scripts are built from app/lib into the
// extension's assets and committed; this is their gate. The banner keeps the
// built files out of ESLint's rules.
const ext = (path: string) =>
  readFileSync(`extensions/size-guide/${path}`, "utf8");
const assets = "extensions/size-guide/assets/";
const banner = "/* eslint-disable */";
const bundles = [
  ["app/lib/guide-entry.ts", "iife", "loader.js"],
  ["app/lib/guide.ts", "esm", "guide.js"],
] as const;

describe("size guide assets", () => {
  it("are built by npm run build:guide with these options", () => {
    const script = JSON.parse(readFileSync("package.json", "utf8")).scripts[
      "build:guide"
    ];
    for (const [entry, format, file] of bundles)
      expect(script).toContain(
        `esbuild ${entry} --bundle --minify --target=es2020 --banner:js='${banner}' --format=${format} --outfile=${assets}${file}`,
      );
  });

  it.each(bundles)("match a fresh build of %s", async (entry, format, file) => {
    const { outputFiles } = await build({
      entryPoints: [entry],
      bundle: true,
      minify: true,
      target: "es2020",
      banner: { js: banner },
      format,
      write: false,
    });
    expect(
      ext(`assets/${file}`),
      "Run npm run build:guide and commit the assets",
    ).toBe(outputFiles[0].text);
  });

  it("keep loader.js under Shopify's suggested 10 KB, as the CLI's theme check measures it", () => {
    // Shopify words the limit as compressed, but the check deploy runs
    // (AssetSizeAppBlockJavaScript) measures the file itself.
    expect(Buffer.byteLength(ext("assets/loader.js"))).toBeLessThan(10_000);
  });

  it("keep loader.js within its 9,000-byte budget, so later steps keep room under the 10 KB", () => {
    expect(
      Buffer.byteLength(ext("assets/loader.js")),
      "loader.js is over budget: move what can wait for an open into guide.js",
    ).toBeLessThanOrEqual(9_000);
  });
});

describe("size guide Liquid", () => {
  const block = ext("blocks/size-guide.liquid");
  const embed = ext("blocks/embed.liquid");
  const guide = ext("snippets/guide.liquid");
  const snippet = ext("snippets/guide-data.liquid");
  const outputs = (src: string) =>
    [...src.matchAll(/\{\{-?\s*([\s\S]*?)\s*-?\}\}/g)].map((m) => m[1]);
  const schema = (src: string) =>
    JSON.parse(
      /\{% schema %\}([\s\S]*?)\{% endschema %\}/.exec(src)?.[1] ?? "",
    );
  // A file's Liquid tags in order, comments aside: what decides its output.
  const tags = (src: string) =>
    [
      ...src
        .replace(/\{%-? comment -?%\}[\s\S]*?\{%-? endcomment -?%\}/g, "")
        .matchAll(/\{%-?\s*([\s\S]*?)\s*-?%\}/g),
    ]
      .map((m) => m[1])
      .filter((t) => !/^(end)?schema$/.test(t));
  // What the data snippet prints for a test chart, keyed by its outputs.
  const values: Record<string, unknown> = {
    "c.v | json": 1,
    "c.unit | json": "in",
    "c.roundTo | json": 0.5,
    "c.tables | json": [
      {
        id: "t1",
        columns: [{ id: "size", kind: "size" }],
        rows: [{ id: "m", cells: {} }],
      },
    ],
    "c.measure | json": { steps: ["m1"] },
    "c.words | json": { "t1.m.size": "M", tips: "Measure snugly." },
    "c.fit | json": {
      table: "t1",
      questions: [{ id: "q1", kind: "usual_size" }],
      ease: {},
      stretch: "none",
    },
    "chart.strings.value | json": { "t1.m.size": "Moyen" },
    "drawing | json":
      "//shop.example.com/cdn/shop/files/measure.png?v=1&width=1000",
    "s.units | json": { default: "cm", toggle: true },
    "s.link | json": { style: "text", icon: "none" },
    "s.popup | json": { rtl: true, font: "theme" },
    "s.placement | json": {
      productBlock: true,
      quickView: true,
      floatingTab: true,
      featured: false,
      selector: ".product-form__input--size",
    },
    "s.colors | json": { mode: "theme" },
    "s.css | json": ".fitted-link { letter-spacing: .1em }",
    "words.header | json": "Tailles",
    "words.noFit | json": "Aucune.",
    "words.label | json": "Guide des tailles",
    "localization.country.iso_code | json": "US",
    "request.locale.iso_code | json": "fr",
    "plan | json": "pro",
    "chart.system.handle | json": "c-abc0000001",
    "s.fitFinder | json": { fitBars: true, addToCart: false },
    "p.variants | map: 'id' | json": [44001, 44002],
    "p.variants | map: 'option1' | json": ["M", "M"],
    "p.variants | map: 'option2' | json": ["Black", "White"],
    "p.variants | map: 'option3' | json": [null, null],
  };
  // The data the snippet prints on a store with that plan, and with
  // fit_only as guide.liquid passes it.
  const printed = (plan: string, fitOnly = false) =>
    JSON.parse(
      (/<script[^>]*>([\s\S]*)<\/script>/.exec(snippet)?.[1] ?? "")
        .replace(
          /\{% if plan == 'pro' %\}([\s\S]*?)\{% endif %\}/g,
          (_, pro: string) => (plan === "pro" ? pro : ""),
        )
        .replace(
          /\{% unless fit_only %\}([\s\S]*?)\{% endunless %\}/g,
          (_, out: string) => (fitOnly ? "" : out),
        )
        .replace(/\{\{-?\s*([\s\S]*?)\s*-?\}\}/g, (_, out: string) =>
          JSON.stringify(out === "plan | json" ? plan : values[out]),
        ),
    );

  it("prints only these values, each through | json", () => {
    expect(outputs(snippet)).toEqual(Object.keys(values));
    expect(snippet).not.toMatch(/\becho\b/);
  });

  it("reads only Fitted's own metafields, which no one else writes (§4)", () => {
    expect(snippet).toContain(
      "{%- assign s = shop.metafields['$app'].settings.value -%}",
    );
    expect(snippet).toContain(
      "{%- assign plan = shop.metafields['$app'].plan.value -%}",
    );
    expect(snippet.match(/metafields/g)).toHaveLength(2);
  });

  it("prints the fit finder, the handle that keeps its answers and what Add to cart reads only on Pro (§10)", () => {
    expect(printed("pro")).toMatchObject({
      plan: "pro",
      handle: "c-abc0000001",
      chart: { fit: values["c.fit | json"] },
      fitFinder: { fitBars: true, addToCart: false },
      variants: {
        id: [44001, 44002],
        o1: ["M", "M"],
        o2: ["Black", "White"],
        o3: [null, null],
      },
    });
    for (const plan of ["free", "standard"]) {
      const d = printed(plan);
      expect(d.plan).toBe(plan);
      for (const key of ["handle", "fitFinder", "variants"])
        expect(d).not.toHaveProperty(key);
      expect(d.chart).not.toHaveProperty("fit");
    }
    // The product whose variants it prints is the guide's own.
    expect(guide).toContain(
      "{%- render 'guide-data', chart: chart, p: p, fit_only: fit_only -%}",
    );
  });

  it("prints How to measure's steps on every plan, and the drawing only when the chart has one (§9)", () => {
    for (const plan of ["free", "standard", "pro"])
      expect(printed(plan)).toMatchObject({
        chart: { measure: { steps: ["m1"] } },
        measureImage: values["drawing | json"],
      });
    // Without a drawing, drawing stays nil and prints null.
    expect(snippet).toContain(
      [
        "{%- if chart.measure_image.value -%}",
        "  {%- assign drawing = chart.measure_image.value | image_url: width: 1000 -%}",
        "{%- endif -%}",
      ].join("\n"),
    );
  });

  it("words the link Find my size, without the merchant's label, only with Show only the Find my size link on, on Pro, for a chart with a fit finder (§7)", () => {
    expect(tags(guide)).toEqual(
      expect.arrayContaining([
        "assign fit_only = false",
        "if shop.metafields['$app'].plan.value == 'pro' and shop.metafields['$app'].settings.value.popup.fitOnly and chart.content.value.fit",
        "assign fit_only = true",
      ]),
    );
    expect(guide).toContain(
      "{%- if fit_only -%}{{- 'size_guide.fit' | t -}}{%- else -%}{{- 'size_guide.title' | t -}}{%- endif -%}",
    );
    // The label names the Size guide link, so the data leaves it out then.
    expect(printed("pro").text).toEqual({
      label: "Guide des tailles",
      header: "Tailles",
      noFit: "Aucune.",
    });
    expect(printed("pro", true).text).toEqual({
      header: "Tailles",
      noFit: "Aucune.",
    });
    expect(parseGuide(JSON.stringify(printed("pro", true)))).toMatchObject({
      label: "",
      header: "Tailles",
    });
  });

  it("prints data that parseGuide reads", () => {
    const json = JSON.stringify(printed("pro"));
    expect(parseGuide(json)).toMatchObject({
      unit: "in",
      roundTo: 0.5,
      sys: "cm",
      locale: "fr",
      words: { "t1.m.size": "Moyen", tips: "Measure snugly." },
      label: "Guide des tailles",
      header: "Tailles",
      rtl: true,
      colors: null,
      css: ".fitted-link { letter-spacing: .1em }",
      page: true,
      quick: true,
      featured: false,
      selector: ".product-form__input--size",
    });
  });

  it("prints the guide's words escaped", () => {
    // Shopify's t escapes translations and the values it fills in, unless
    // the key ends in _html, which none here does; the product title goes
    // through escape; image_url gives the logo's address on Shopify's CDN, and
    // its width is a number;
    // place and title_id are the block's and embed's own words.
    for (const out of [block, embed, guide].flatMap(outputs))
      expect(out).toMatch(
        /^'size_guide\.\w+(?<!_html)' \| t(: \w+: [\w.]+)?$|^[\w.]+ \| escape$|^'(guide|loader)\.js' \| asset_url$|^shop\.brand\.logo \| image_url: height: 64$|^shop\.brand\.logo\.aspect_ratio \| times: 32 \| round$|^title_id$|^place$/,
      );
  });

  it("picks the link's and popup's look from the settings by fixed words, never printing a setting (§7)", () => {
    // Each setting picked from a list is compared with a word the settings
    // model allows, and decides only which fixed markup prints.
    const picks = tags(guide).filter((t) => /\bs\.(link|popup)\./.test(t));
    expect(picks).toEqual([
      "elsif s.link.style == 'button'",
      "unless s.link.icon == 'none'",
      "case s.link.icon",
      "if s.popup.style == 'drawer'",
      "if s.popup.sheetOnPhone == false",
      "if s.popup.openFrom == 'right'",
      "elsif s.popup.openFrom == 'fade'",
      "unless s.popup.sticky == false",
      "if shop.brand.logo and s.popup.logo != false",
    ]);
    expect(outputs(guide).filter((o) => /\bs\./.test(o))).toEqual([]);
  });

  it("has a translation for every word it uses, and none it doesn't", () => {
    const used = [...guide.matchAll(/'size_guide\.(\w+)' \| t/g)].map(
      (m) => m[1],
    );
    const en = JSON.parse(ext("locales/en.default.json")).size_guide;
    expect(new Set(used)).toEqual(new Set(Object.keys(en)));
    expect([block, embed].join()).not.toContain("size_guide.");
  });

  it("prints Find my size's words only on Pro, the plan that shows it (§10)", () => {
    const [, before, pro] =
      /([\s\S]*)\{%- if shop\.metafields\['\$app'\]\.plan\.value == 'pro' %\}([\s\S]*?)\{%- endif %\}/.exec(
        guide,
      ) ?? [];
    const used = (src = "") =>
      [...src.matchAll(/data-t-(\w+)=/g)].map((m) => m[1]);
    expect(used(pro)).toEqual(
      expect.arrayContaining(["fit", "recommend", "fits_from", "fits"]),
    );
    // How to measure and the tab bar show on every plan (§9).
    expect(used(before)).toEqual(
      expect.arrayContaining([
        "chart",
        "select",
        "sections",
        "measure",
        "line_first",
        "line",
        "drawing",
      ]),
    );
    expect(used(before)).not.toContain("fit");
  });

  it("keeps {size} in the words the guide fills with a size", () => {
    const en = JSON.parse(ext("locales/en.default.json")).size_guide;
    for (const key of ["choose", "selected", "select", "fits"])
      expect(en[key]).toContain("{size}");
    // The fit line's bold part, "M fits you", goes where {fits} is.
    expect(en.fits_from).toContain("{fits}");
  });

  it("is an app block that loads loader.js for the product it sits on", () => {
    expect(schema(block)).toMatchObject({
      target: "content",
      javascript: "loader.js",
    });
    expect(schema(block).settings).toContainEqual(
      expect.objectContaining({ type: "product", autofill: true }),
    );
  });

  it("puts the app block's guide on its product page as main, and elsewhere as featured", () => {
    expect(tags(block)).toEqual([
      "assign p = block.settings.product",
      "assign chart = p.metafields['$app'].chart.value",
      "if chart",
      "assign place = 'featured'",
      "if template.name == 'product' and p.id == product.id",
      "assign place = 'main'",
      "endif",
      "render 'guide', p: p, chart: chart, id: block.id, place: place",
      "endif",
    ]);
  });

  it("is an app embed that prints the tab and the selector's link on a product page with a chart, and loads loader.js only where needed", () => {
    // No javascript in the schema: that would load loader.js on every page.
    expect(schema(embed)).toEqual({ name: "Size guide", target: "body" });
    expect(tags(embed)).toEqual([
      "assign s = shop.metafields['$app'].settings.value",
      "assign chart = product.metafields['$app'].chart.value",
      "assign load = s.placement.quickView",
      "if template.name == 'product' and chart",
      "if s.placement.floatingTab or s.link.style == 'tab'",
      "render 'guide', p: product, chart: chart, id: 'tab', place: 'tab'",
      "assign load = true",
      "endif",
      "if s.link.style == 'tab'",
      "endif",
      "if s.placement.selector != blank",
      "render 'guide', p: product, chart: chart, id: 'after', place: 'after'",
      "assign load = true",
      "endif",
      "endif",
      "if load",
      "endif",
    ]);
    expect(embed).toContain(
      `<script src="{{ 'loader.js' | asset_url }}" defer></script>`,
    );
    // What stands in for the app block's link: guide-loader.test.ts runs these.
    const hide = embed.match(/<style>[\s\S]*?<\/style>/g);
    expect(hide).toEqual([
      "<style>.fitted-guide[data-page]>:is(.fitted-link,.fitted-fits){display:none!important}</style>",
      "<style>body:has(.fitted-guide[data-placed]) .fitted-guide[data-page]>:is(.fitted-link,.fitted-fits){display:none!important}</style>",
    ]);
    expect(embed.indexOf(hide![0])).toBeGreaterThan(
      embed.indexOf("if s.link.style == 'tab' -%}"),
    );
  });

  it("names the chart, product and chart handle for guide.js's events, except in the theme editor (§12)", () => {
    expect(guide).toContain(
      [
        "{%- unless request.design_mode %}",
        'data-chart="gid://shopify/Metaobject/{{ chart.system.id | escape }}"',
        'data-product="gid://shopify/Product/{{ p.id | escape }}"',
        'data-chart-handle="{{ chart.system.handle | escape }}"',
        "{%- endunless %}",
      ].join("\n  "),
    );
    expect(guide.match(/data-(chart|product|chart-handle)=/g)).toHaveLength(3);
  });

  it("prints Fitted's styles inert for the loader to add, as app/lib/guide-css.ts has them (§9)", () => {
    const inert = /<template data-fitted-css>([^<]*)<\/template>/.exec(guide);
    expect(
      inert?.[1],
      "Copy css from app/lib/guide-css.ts into snippets/guide.liquid",
    ).toBe(css);
    // Shopify reads the snippet as Liquid and then the template's text as
    // HTML, which would take these as markup.
    expect(css).not.toMatch(/[<&]|\{[{%]/);
  });

  it("prints the tab's styles only with the tab", () => {
    const style =
      /\{%- if place == 'tab' -%\}\s*<style>([\s\S]*?)<\/style>/.exec(
        guide,
      )?.[1];
    expect(style).toContain(".fitted-tab{position:fixed;");
    expect(guide.match(/<style>/g)).toHaveLength(1);
  });
});
