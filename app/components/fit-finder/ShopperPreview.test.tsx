// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { parseGuide, render } from "../../lib/guide";
import { type FitChart, shopperSize } from "./chart-fit";
import { ShopperPreview } from "./ShopperPreview";

const en = JSON.parse(
  readFileSync("extensions/size-guide/locales/en.default.json", "utf8"),
).size_guide;

// The FitFinder board's Women's tops: XS 33-34 in bust to XL 41-42, 2 in of
// ease. The sample shopper is M's 37.5 in.
const tops = (): FitChart => ({
  id: "gid://shopify/Metaobject/1",
  updatedAt: "2026-11-01T00:00:00Z",
  name: "Women's tops",
  unit: "in",
  table: {
    id: "t1",
    columns: [
      { id: "size", kind: "size" },
      { id: "bust", kind: "measure", convert: true },
    ],
    rows: ["xs", "s", "m", "l", "xl"].map((id, i) => ({
      id,
      cells: { bust: [33 + 2 * i, 34 + 2 * i] },
    })),
  },
  fit: {
    table: "t1",
    questions: [
      { id: "q1", kind: "measure", col: "bust", optional: true },
      { id: "q2", kind: "usual_size" },
      { id: "q3", kind: "fit" },
    ],
    ease: { bust: 2 },
    stretch: "some",
  },
  words: {
    "t1.bust": "Bust",
    ...Object.fromEntries(
      ["xs", "s", "m", "l", "xl"].map((r) => [`t1.${r}.size`, r.toUpperCase()]),
    ),
    "fit.q1": "What's your bust measurement?",
    "fit.q2": "What size do you usually wear?",
    "fit.q3": "How do you like tops to fit?",
  },
});

const show = (c: FitChart, own = { ease: "+2 in at bust" }) => {
  document.body.innerHTML = renderToStaticMarkup(
    <ShopperPreview
      chart={c}
      own={{ ease: own.ease, stretch: c.fit.stretch }}
      saved="+2 in at bust"
      noFit="We couldn't find a good match."
    />,
  );
  return document.querySelector('[aria-label="Shopper preview"]')!;
};

afterEach(() => document.body.replaceChildren());

describe("What shoppers see", () => {
  it("draws every question as one form, then findSize's pick for the sample", () => {
    const preview = show(tops());
    expect(preview.textContent).toBe(
      [
        "What shoppers seePreview",
        "Find my size",
        "What's your bust measurement? (optional)37.5 in",
        "What size do you usually wear?M",
        "No tape measure? Leave bust empty and we'll start from the size you usually wear.",
        "How do you like tops to fit?SnugRegularRelaxed",
        "The result updates as shoppers answer, with no Next or Back.",
        "Your sizeL",
        "Your 37.5 in bust with 2 in of ease falls in L on this chart, and you like a regular fit.",
        "Select L",
      ].join(""),
    );
    expect(preview.querySelector(".opt.on")!.textContent).toBe("Regular");
    // Nothing in the picture is a control.
    expect(
      preview.querySelectorAll(":is(button, input, select, a, s-button)"),
    ).toHaveLength(0);
  });

  it("draws the no-fit words when nothing fits", () => {
    const preview = show(tops(), { ease: "+8 in at bust" });
    expect(preview.querySelector(".yours")!.textContent).toBe(
      "We couldn't find a good match.Your 37.5 in bust with 8 in of ease is past XL, the largest size on this chart.",
    );
  });

  it("asks the same questions in the same words as the storefront", () => {
    expect(sameAsStorefront(shoulders())).toContain(
      "Which best describes your shoulders?",
    );
  });

  // Where the storefront shows nothing the preview shows nothing too, never
  // an id: no words for a question, an answer, the measurement or a size.
  it("leaves blank what the storefront leaves blank", () => {
    const c = shoulders();
    for (const k of ["fit.q1", "fit.q4.b", "t1.bust", "t1.m.size", "t1.l.size"])
      delete c.words[k];
    sameAsStorefront(c);
    expect(show(c).textContent).toBe(
      [
        "What shoppers seePreview",
        "Find my size",
        " (optional)37.5 in",
        "What size do you usually wear?",
        "No tape measure? Leave  empty and we'll start from the size you usually wear.",
        "How do you like tops to fit?SnugRegularRelaxed",
        "Which best describes your shoulders?Narrow",
        "The result updates as shoppers answer, with no Next or Back.",
        "Your size",
        "Your 37.5 in  with 2 in of ease falls in  on this chart, and you like a regular fit.",
      ].join(""),
    );
  });

  // A merge in the size column names every row it covers.
  it("names a merged size on every row it covers, as the storefront does", () => {
    const c = tops();
    delete c.words["t1.m.size"];
    c.words["t1.l.size"] = "L/XL";
    Object.assign(c.table, {
      merges: [{ row: "l", col: "size", rows: 2, cols: 1 }],
    });
    // With 4 in of ease the sample's 37.5 in falls in XL, which L covers.
    expect(
      show(c, { ease: "+4 in at bust" }).querySelector(".size")!.textContent,
    ).toBe("L/XL");
    sameAsStorefront(c);
  });
});

// Women's tops with a choice question.
const shoulders = () => {
  const c = tops();
  c.fit.questions.push({
    id: "q4",
    kind: "choice",
    options: [
      { id: "a", rows: ["xs", "s"] },
      { id: "b", rows: ["m", "l", "xl"] },
    ],
  });
  Object.assign(c.words, {
    "fit.q4": "Which best describes your shoulders?",
    "fit.q4.a": "Narrow",
    "fit.q4.b": "Broad",
  });
  return c;
};

// The storefront's own form (§10) for the same chart, read the way the
// preview draws it: each question's words, its answers, and the fine print,
// then the size each row goes by. Returns the preview's.
function sameAsStorefront(c: FitChart) {
  const g = parseGuide(
    JSON.stringify({
      chart: {
        v: 1,
        unit: c.unit,
        roundTo: 0.5,
        tables: [c.table],
        words: c.words,
        fit: c.fit,
      },
      strings: {},
      units: { default: "country", toggle: true },
      country: "US",
      locale: "en",
      plan: "pro",
      handle: "c-tops000001",
    }),
  )!;
  const store = document.createElement("div");
  for (const [k, v] of Object.entries<string>(en))
    store.dataset[`t${k[0].toUpperCase()}${k.slice(1)}`] = v;
  render(store, g);
  const form = store.querySelector("form.fitted-fit")!;
  const asked = [
    ...form.querySelectorAll(
      ":scope > label, legend, .fitted-opt, :scope > .fitted-fine",
    ),
  ].map((el) =>
    el.parentElement === form && el.tagName === "LABEL"
      ? el.firstChild!.textContent
      : el.textContent,
  );
  const sizes = [...form.querySelectorAll("select option")].map((o) => [
    o.getAttribute("value"),
    o.textContent,
  ]);

  const drawn = [
    ...show(c).querySelectorAll(".form .group :is(strong, .opt, .fine)"),
  ].map((el) => el.textContent);
  expect(drawn).toEqual(asked);
  expect(sizes.slice(1)).toEqual(
    c.table.rows.map((r) => [r.id, shopperSize(c, r.id)]),
  );
  return drawn;
}
