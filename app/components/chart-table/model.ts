// The editor's working copy of a chart (ARCHITECTURE §5). The table tools
// edit the first table; focus() puts the table being edited first. Numbers
// stay as typed text until Save, so a half-typed range never gets lost.
import { VIDEO_ERROR, videoSite } from "../../lib/video";
import { templateContent } from "../../data/templates";
import type {
  ChartInput,
  ChartStatus,
  Content,
  FieldErrors,
  Template,
} from "../../models/chart.server";

type Cell = [number] | [number, number];
export const TEMPLATES: Record<Template, string> = {
  blank: "Blank",
  tops: "Tops",
  bottoms: "Bottoms",
  dresses: "Dresses",
  bras_swimwear: "Bras and swimwear",
  shoes: "Shoes",
  kids: "Kids",
  headwear: "Headwear",
  rings: "Rings",
  bracelets: "Bracelets",
  necklaces: "Necklaces",
};
export type Draft = {
  name: string;
  template: Template;
  status: ChartStatus;
  content: Content;
  /** `<row>.<col>` to the text typed in every table's measure cells */
  cells: Record<string, string>;
  measureImage?: string;
};

/** A new chart's draft, from template `t` (blank: just a Size column). */
export const blankDraft = (t: Template = "blank"): Draft => ({
  name: "",
  template: t,
  status: "DRAFT",
  content: templateContent(t),
  cells: {},
});

/**
 * Picking a template fills the table only while it's still as its template
 * set it up, so nothing typed is lost; otherwise it changes only the label.
 */
export function pickTemplate(d: Draft, t: Template): Draft {
  const untouched =
    JSON.stringify(d.content) === JSON.stringify(templateContent(d.template)) &&
    Object.values(d.cells).every((c) => !c.trim());
  return untouched
    ? { ...d, template: t, content: templateContent(t), cells: {} }
    : { ...d, template: t };
}

export const formatCell = (c: Cell) => c.join("–");

// "31", "31.5", "31,5" or a range "31–32" / "31 - 32". Empty is no value.
const NUM = String.raw`(\d+(?:[.,]\d+)?)`;
const CELL = new RegExp(String.raw`^${NUM}(?:\s*[-–—]\s*${NUM})?$`);
export function parseCell(text: string): Cell | null | "invalid" {
  const t = text.trim();
  if (!t) return null;
  const m = CELL.exec(t);
  if (!m) return "invalid";
  const nums = [m[1], m[2]]
    .filter(Boolean)
    .map((n) => Number(n.replace(",", ".")));
  return nums.length === 2 && nums[0] === nums[1] ? [nums[0]] : (nums as Cell);
}

// What's wrong with a typed cell: `short` for the banner ("M, Bust is 0"),
// `long` for the list under the table (the Editor board's words).
export function cellProblem(text: string) {
  const c = parseCell(text);
  if (c === null) return null;
  const say = (short: string, long: string) => ({ short, long });
  if (c === "invalid") {
    const first = new RegExp(String.raw`^${NUM}\s*[-–—]$`).exec(text.trim());
    if (!first)
      return say("isn't a number", "Type a number, or a range like 31–32.");
    const n = Number(first[1].replace(",", "."));
    return say(
      "is missing the second number",
      `Add the second number, like ${n}–${n + 1}, or delete the dash.`,
    );
  }
  if (c.some((n) => n <= 0))
    return say("is 0", "Use a number above 0, or clear the cell.");
  if (c.some((n) => n >= 10000))
    return say(
      "is 10,000 or more",
      "Use a number below 10,000, or clear the cell.",
    );
  if (c.length === 2 && c[0] > c[1])
    return say(
      "runs from high to low",
      `Put the smaller number first, like ${c[1]}–${c[0]}.`,
    );
  return null;
}

export function toDraft(chart: ChartInput, status: ChartStatus): Draft {
  const cells: Record<string, string> = {};
  for (const t of chart.content.tables)
    for (const row of t.rows)
      for (const [col, cell] of Object.entries(row.cells))
        cells[`${row.id}.${col}`] = formatCell(cell);
  return {
    name: chart.name,
    template: chart.template,
    status,
    content: chart.content,
    cells,
    ...(chart.measureImage && { measureImage: chart.measureImage }),
  };
}

const table = (d: Draft) => d.content.tables[0];
/**
 * The draft with table i first, for the table tools; focusing it again puts
 * it back. Ids are unique across the chart, so only positions change.
 */
export function focus(d: Draft, i: number): Draft {
  if (!i) return d;
  const tables = [...d.content.tables];
  [tables[0], tables[i]] = [tables[i], tables[0]];
  return { ...d, content: { ...d.content, tables } };
}
/** Findings keyed for focus(d, i): table i's paths and the first's trade places. */
export const focusErrors = (e: FieldErrors, i: number): FieldErrors =>
  i
    ? Object.fromEntries(
        Object.entries(e).map(([k, v]) => [
          k.replace(/^content\.tables\.(\d+)\./, (m, n) =>
            n === "0"
              ? `content.tables.${i}.`
              : n === String(i)
                ? "content.tables.0."
                : m,
          ),
          v,
        ]),
      )
    : e;
/** The table a finding is in: by its path, or by the words' table id. */
const tableAt = (d: Draft, key: string) => {
  const n = /^content\.tables\.(\d+)\./.exec(key)?.[1];
  const id = /^content\.words\.([^.]+)\./.exec(key)?.[1];
  const i = n ? Number(n) : d.content.tables.findIndex((t) => t.id === id);
  return i < d.content.tables.length ? Math.max(i, 0) : 0;
};
const withTable = (d: Draft, patch: Partial<Content["tables"][0]>): Draft => ({
  ...d,
  content: {
    ...d.content,
    tables: [{ ...table(d), ...patch }, ...d.content.tables.slice(1)],
  },
});

// Ids are unique across the chart and never "title", "sub" or "note". One
// maker hands out many, each past the last, so a long paste stays linear.
function idMaker(c: Content) {
  const used = new Set<string>(c.measure.steps);
  for (const t of c.tables) {
    used.add(t.id);
    t.columns.forEach((col) => used.add(col.id));
    t.rows.forEach((r) => used.add(r.id));
  }
  c.fit?.questions.forEach((q) => used.add(q.id));
  const next: Record<string, number> = {};
  return (prefix: string) => {
    let n = next[prefix] ?? 1;
    while (used.has(prefix + n)) n++;
    next[prefix] = n + 1;
    return prefix + n;
  };
}
const freshId = (c: Content, prefix: string) => idMaker(c)(prefix);

export const MAX_ROWS = 60;
export const MAX_COLUMNS = 20;
export const addSize = (d: Draft) =>
  table(d).rows.length >= MAX_ROWS
    ? d
    : withTable(d, {
        rows: [...table(d).rows, { id: freshId(d.content, "r"), cells: {} }],
      });
export const addMeasurement = (d: Draft) =>
  table(d).columns.length >= MAX_COLUMNS
    ? d
    : withTable(d, {
        columns: [
          ...table(d).columns,
          { id: freshId(d.content, "c"), kind: "measure", convert: true },
        ],
      });

// The How to measure steps: step n is line n on the drawing (§5).
export const MAX_STEPS = 20;
const withSteps = (d: Draft, steps: string[]): Draft => ({
  ...d,
  content: { ...d.content, measure: { steps } },
});
export const addStep = (d: Draft) =>
  d.content.measure.steps.length >= MAX_STEPS
    ? d
    : withSteps(d, [...d.content.measure.steps, freshId(d.content, "m")]);
export const removeStep = (d: Draft, step: string): Draft => {
  const next = withSteps(
    d,
    d.content.measure.steps.filter((s) => s !== step),
  );
  const words = strip(d.content.words, (k) => k.startsWith(`m.${step}.`));
  return { ...next, content: { ...next.content, words } };
};

export const setWord = (d: Draft, key: string, value: string): Draft => ({
  ...d,
  content: { ...d.content, words: { ...d.content.words, [key]: value } },
});
export const setCell = (d: Draft, row: string, col: string, text: string) => ({
  ...d,
  cells: { ...d.cells, [`${row}.${col}`]: text },
});
export const setUnit = (d: Draft, unit: Content["unit"]): Draft => ({
  ...d,
  content: { ...d.content, unit },
});
/** The fit video link; emptied, it matches a chart stored without one. */
export function setVideo(d: Draft, link: string): Draft {
  const content: Content = { ...d.content, videoUrl: link };
  if (!link) delete content.videoUrl;
  return { ...d, content };
}

export const MAX_TABLES = 4;
/** A table's heading, as "Garment measurements"; empty until it has one. */
export const tableTitle = (d: Draft, i: number) =>
  d.content.words[`${d.content.tables[i].id}.title`]?.trim() ?? "";
/** A table's measurements, as "Length and sleeve". */
export function measuresOf(d: Draft, i: number) {
  const t = d.content.tables[i];
  const names = t.columns
    .filter((c) => c.kind === "measure")
    .map((c) => d.content.words[`${t.id}.${c.id}`]?.trim() || "Measurement")
    .map((n, j) => (j ? n.toLowerCase() : n));
  return names.length ? and(names) : "";
}
/**
 * A new last table with the first table's sizes and no measurements yet, so
 * it saves as it is.
 */
export function addTable(d: Draft): Draft {
  const c = d.content;
  if (c.tables.length >= MAX_TABLES) return d;
  const fresh = idMaker(c);
  const [first, id, size] = [c.tables[0], fresh("t"), fresh("c")];
  const word = (k: string) => c.words[`${first.id}.${k}`]?.trim();
  const words = {
    ...c.words,
    [`${id}.${size}`]: word(first.columns[0].id) || "Size",
  };
  const rows = first.rows.map((r) => {
    const row = fresh("r");
    const name = word(`${r.id}.${first.columns[0].id}`);
    if (name) words[`${id}.${row}.${size}`] = name;
    return { id: row, cells: {} };
  });
  const t = { id, columns: [{ id: size, kind: "size" as const }], rows };
  return { ...d, content: { ...c, tables: [...c.tables, t], words } };
}
/** A copy of table i, with its words and typed values, as the last table. */
export function cloneTable(d: Draft, i: number): Draft {
  const c = d.content;
  const t = c.tables[i];
  if (c.tables.length >= MAX_TABLES || !t) return d;
  const fresh = idMaker(c);
  const ids = new Map([[t.id, fresh("t")]]);
  t.columns.forEach((col) => ids.set(col.id, fresh("c")));
  t.rows.forEach((r) => ids.set(r.id, fresh("r")));
  const to = (id: string) => ids.get(id) ?? id;
  const rekey = <V>(o: Record<string, V>, keep: (k: string) => boolean) =>
    Object.fromEntries(
      Object.entries(o).flatMap(([k, v]) =>
        keep(k) ? [[k.split(".").map(to).join("."), v]] : [],
      ),
    );
  const copy = {
    ...t,
    id: to(t.id),
    columns: t.columns.map((col) => ({ ...col, id: to(col.id) })),
    rows: t.rows.map((r) => ({ id: to(r.id), cells: rekey(r.cells, Boolean) })),
    ...(t.merges && {
      merges: t.merges.map((m) => ({ ...m, row: to(m.row), col: to(m.col) })),
    }),
    ...(t.wrap && { wrap: t.wrap.map(to) }),
  };
  const own = (k: string) => t.rows.some((r) => k.startsWith(`${r.id}.`));
  return {
    ...d,
    content: {
      ...c,
      tables: [...c.tables, copy],
      words: { ...c.words, ...rekey(c.words, (k) => k.startsWith(`${t.id}.`)) },
    },
    cells: { ...d.cells, ...rekey(d.cells, own) },
  };
}
/**
 * Every table but the first can go, unless the fit finder asks it: the save
 * refuses a fit finder with no table.
 */
export const canRemoveTable = (d: Draft, i: number) =>
  i > 0 && d.content.fit?.table !== d.content.tables[i]?.id;
export function removeTable(d: Draft, i: number): Draft {
  if (!canRemoveTable(d, i)) return d;
  const t = d.content.tables[i];
  const own = (k: string) => t.rows.some((r) => k.startsWith(`${r.id}.`));
  return {
    ...d,
    content: {
      ...d.content,
      tables: d.content.tables.filter((_, j) => j !== i),
      words: strip(d.content.words, (k) => k.startsWith(`${t.id}.`)),
    },
    cells: strip(d.cells, own),
  };
}
/** The findings left once table i is removed; the tables after it move up. */
export function removeTableErrors(
  d: Draft,
  i: number,
  errors: FieldErrors,
): FieldErrors {
  const words = `content.words.${d.content.tables[i].id}.`;
  const out: FieldErrors = {};
  for (const [k, v] of Object.entries(errors)) {
    const m = /^content\.tables\.(\d+)(\..*)?$/.exec(k);
    const n = m ? Number(m[1]) : -1;
    if (n === i || k.startsWith(words)) continue;
    out[m && n > i ? `content.tables.${n - 1}${m[2] ?? ""}` : k] = v;
  }
  return out;
}

/** The chart to save, or the problems to fix first, keyed like validateChart's paths. */
export function toInput(
  d: Draft,
): { input: ChartInput } | { fieldErrors: FieldErrors } {
  const errs: FieldErrors = {};
  if (!d.name.trim()) errs.name = "Give the chart a name";
  const tables = d.content.tables.map((t, ti) => {
    const measures = t.columns.filter((c) => c.kind === "measure");
    if (!t.rows.length)
      errs[`content.tables.${ti}.rows`] = "Add at least one size";
    for (const col of measures)
      if (!d.content.words[`${t.id}.${col.id}`]?.trim())
        errs[`content.words.${t.id}.${col.id}`] = "Name this measurement";
    // validateChart makes the first column, and only it, the size column.
    const rows = t.rows.map((row, ri) => {
      const name = `${t.id}.${row.id}.${t.columns[0].id}`;
      if (!d.content.words[name]?.trim())
        errs[`content.words.${name}`] = "Name this size";
      const cells: Record<string, Cell> = {};
      for (const col of measures) {
        const text = d.cells[`${row.id}.${col.id}`] ?? "";
        const problem = cellProblem(text);
        const cell = parseCell(text);
        if (problem)
          errs[`content.tables.${ti}.rows.${ri}.cells.${col.id}`] =
            problem.long;
        else if (cell && cell !== "invalid") cells[col.id] = cell;
      }
      return { id: row.id, cells };
    });
    return { ...t, rows };
  });
  const { videoUrl, ...content } = d.content;
  const video = videoUrl?.trim();
  if (video && !videoSite(video)) errs["content.videoUrl"] = VIDEO_ERROR;
  if (Object.keys(errs).length) return { fieldErrors: errs };
  // An emptied word is left out rather than saved blank.
  const words = Object.fromEntries(
    Object.entries(d.content.words).filter(([, w]) => w.trim()),
  );
  return {
    input: {
      name: d.name.trim(),
      template: d.template,
      content: { ...content, tables, words, ...(video && { videoUrl: video }) },
      ...(d.measureImage && { measureImage: d.measureImage }),
    },
  };
}

/** A problem placed in the editor: the field to focus, and how to name it. */
export type Problem = {
  id?: string;
  where: string;
  short?: string;
  long: string;
  /** The table that holds the field. */
  table: number;
};
export const problems = (d: Draft, errors: FieldErrors): Problem[] =>
  Object.entries(errors).map(([key, long]) => {
    const i = tableAt(d, key);
    const [p] = problemsIn(focus(d, i), focusErrors({ [key]: long }, i));
    return { ...p, table: i };
  });
/** Findings in the first table or outside the tables. */
function problemsIn(d: Draft, errors: FieldErrors) {
  const t = table(d);
  const words = d.content.words;
  const sizeName = (ri: number) =>
    words[`${t.id}.${t.rows[ri].id}.${t.columns[0].id}`] || `Size ${ri + 1}`;
  const colName = (col: string) => words[`${t.id}.${col}`] || "Measurement";
  const wordAt = `content.words.${t.id}.`;
  return Object.entries(errors).map(([key, long]) => {
    const cell = /^content\.tables\.0\.rows\.(\d+)\.cells\.(.+)$/.exec(key);
    const ri = cell ? Number(cell[1]) : -1;
    if (cell && t.rows[ri]) {
      const text = d.cells[`${t.rows[ri].id}.${cell[2]}`] ?? "";
      return {
        id: `cell-${t.rows[ri].id}-${cell[2]}`,
        where: `${sizeName(ri)}, ${colName(cell[2])}`,
        short: cellProblem(text)?.short,
        long,
      };
    }
    if (key === "name") return { id: "name", where: "Chart name", long };
    // The other tabs' fields (Editor's tabOf opens the one that holds each).
    if (key === "content.words.tips")
      return { id: "tips", where: "Fit tips", long };
    if (key === "content.videoUrl")
      return { id: "video", where: "Fit video", long };
    const step = /^content\.words\.m\.([^.]+)\.(name|text)$/.exec(key);
    const si = d.content.measure.steps.indexOf(step?.[1] ?? "");
    if (step && si >= 0)
      return { id: `m-${step[1]}-${step[2]}`, where: `Step ${si + 1}`, long };
    const [a, b, extra] = key.startsWith(wordAt)
      ? key.slice(wordAt.length).split(".")
      : [];
    const ci = t.columns.findIndex((c) => c.id === (b ?? a));
    const wi = t.rows.findIndex((r) => r.id === a);
    if (!extra && b && wi >= 0 && ci >= 0)
      return {
        id: `cell-${a}-${b}`,
        where: ci ? `${sizeName(wi)}, ${colName(b)}` : `Size ${wi + 1}`,
        long,
      };
    if (a && !b && ci >= 0)
      return { id: `cell-h-${a}`, where: `Column ${ci + 1} name`, long };
    return { where: "", long };
  });
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const hasIds = (v: unknown): v is { id: string }[] =>
  Array.isArray(v) && v.every((x) => isObj(x) && typeof x.id === "string");
/**
 * A stored chart that fails the checks, as a draft the editor can draw and
 * fix, or null when its shape is too broken for the table or a finding is in
 * something the editor can't change. Bad values stay as typed text, so the
 * editor's own check marks them.
 */
export function storedDraft(
  raw: unknown,
  status: ChartStatus,
  errors: FieldErrors,
): Draft | null {
  if (!isObj(raw) || !isObj(raw.content)) return null;
  const c = raw.content;
  const drawable =
    Array.isArray(c.tables) &&
    c.tables.length > 0 &&
    c.tables.every(
      (t) =>
        isObj(t) &&
        typeof t.id === "string" &&
        hasIds(t.columns) &&
        t.columns.length > 0 &&
        hasIds(t.rows) &&
        t.rows.every((r) => isObj((r as { cells?: unknown }).cells)),
    ) &&
    isObj(c.measure) &&
    Array.isArray(c.measure.steps) &&
    isObj(c.words) &&
    Object.values(c.words).every((w) => typeof w === "string") &&
    (c.videoUrl === undefined || typeof c.videoUrl === "string") &&
    (c.fit === undefined || (isObj(c.fit) && hasIds(c.fit.questions)));
  if (!drawable || typeof raw.template !== "string") return null;
  if (!Object.hasOwn(TEMPLATES, raw.template)) return null;
  const content = c as Content;
  // A value the save drops must be one dropped() can name: a number in a
  // column its table has.
  const kept = content.tables.every((t) =>
    t.rows.every((r) =>
      Object.entries(r.cells as object).every(([col, cell]) => {
        const kind = t.columns.find((x) => x.id === col)?.kind;
        return (
          kind === "measure" ||
          (kind !== undefined &&
            Array.isArray(cell) &&
            (cell.length === 1 || cell.length === 2) &&
            cell.every((n) => typeof n === "number"))
        );
      }),
    ),
  );
  if (!kept) return null;
  const cells: Record<string, string> = {};
  for (const t of content.tables)
    for (const row of t.rows)
      for (const [col, cell] of Object.entries(row.cells as object))
        cells[`${row.id}.${col}`] = Array.isArray(cell)
          ? cell.join("–")
          : String(cell);
  const d: Draft = {
    name: typeof raw.name === "string" ? raw.name : "",
    template: raw.template as Template,
    status,
    content,
    cells,
    ...(typeof raw.measureImage === "string" && {
      measureImage: raw.measureImage,
    }),
  };
  // Every finding must land on a field the editor shows: the units, a
  // table's note, or one problems() can point at.
  const shown = new Set(
    content.tables.map((t) => `content.words.${t.id}.note`),
  );
  const rest = Object.fromEntries(
    Object.entries(errors).filter(
      ([k]) => k !== "content.unit" && !shown.has(k),
    ),
  );
  return problems(d, rest).every((p) => p.id) ? d : null;
}

export type Selected =
  { row: string; col?: undefined } | { col: string; row?: undefined };
export const sizeOf = (d: Draft, ri: number) => {
  const t = table(d);
  const w = d.content.words[`${t.id}.${t.rows[ri].id}.${t.columns[0].id}`];
  return w?.trim() || `Size ${ri + 1}`;
};
export const colName = (d: Draft, col: string) =>
  d.content.words[`${table(d).id}.${col}`] || "Measurement";
const valueAt = (d: Draft, row: string, col: string) => {
  const t = table(d);
  const measure = t.columns.find((c) => c.id === col)?.kind === "measure";
  const v = measure
    ? d.cells[`${row}.${col}`]
    : d.content.words[`${t.id}.${row}.${col}`]?.trim() ||
      d.cells[`${row}.${col}`];
  return v?.trim() ?? "";
};
const and = (l: string[], word = "and") =>
  l.length > 1 ? `${l.slice(0, -1).join(", ")} ${word} ${l.at(-1)}` : l[0];

/** The Remove dialog's words; `text` is null when the size or column holds no values. */
export function removal(d: Draft, sel: Selected) {
  const t = table(d);
  if (sel.row !== undefined) {
    const ri = t.rows.findIndex((r) => r.id === sel.row);
    const size = sizeOf(d, ri);
    const vals = t.columns
      .slice(1)
      .filter((c) => valueAt(d, sel.row, c.id))
      .map((c) => `${colName(d, c.id)} ${valueAt(d, sel.row, c.id)}`);
    return {
      // Like the bar: "Remove size 2?" for a size with no name yet.
      heading: `Remove size ${valueAt(d, sel.row, t.columns[0].id) || ri + 1}?`,
      label: "Remove size",
      text: vals.length
        ? `Saving removes ${size}'s values: ${and(vals)}.`
        : null,
    };
  }
  const name = colName(d, sel.col);
  const vals = t.rows.flatMap((r, ri) => {
    const v = valueAt(d, r.id, sel.col);
    return v ? [`${v} (${sizeOf(d, ri)})`] : [];
  });
  const n = vals.length;
  const all = n === t.rows.length && n > 1 ? "all " : "";
  const measure = t.columns.find((c) => c.id === sel.col)?.kind === "measure";
  return {
    heading: `Remove the ${name} ${measure ? "measurement" : "column"}?`,
    label: measure ? "Remove measurement" : "Remove column",
    text: n
      ? `Saving removes ${name} from ${all}${n} ${n === 1 ? "size" : "sizes"}, ${n > 1 ? `${vals[0]} to ${vals[n - 1]}` : vals[0]}. Shoppers won't see a ${name} column.`
      : null,
  };
}

/**
 * The fit finder's only measurement: the one column its measure questions
 * ask. Removing it would leave the fit finder no measurement, or no questions,
 * which the save refuses, so the editor keeps it.
 */
export function fitOnly(d: Draft, col?: string) {
  const fit = d.content.fit;
  if (col === undefined || fit?.table !== table(d).id) return false;
  const asked = fit.questions.flatMap((q) =>
    q.kind === "measure" ? q.col : [],
  );
  return asked.length > 0 && asked.every((c) => c === col);
}

/**
 * Numbers stored outside Fitted in a size, text or country column, which
 * toInput leaves out: the Editor board's warning for each column that has
 * any, and the cells to mark. A value retyped as the cell's words is kept.
 */
export const dropped = (d: Draft) =>
  d.content.tables.flatMap((_, i) => droppedIn(focus(d, i)));
function droppedIn(d: Draft) {
  const t = table(d);
  const same = (s: string) => {
    const c = parseCell(s);
    return Array.isArray(c) ? formatCell(c) : s.trim();
  };
  return t.columns.flatMap((col) => {
    if (col.kind === "measure") return [];
    const at = t.rows.flatMap((r, ri) => {
      const v = d.cells[`${r.id}.${col.id}`] ?? "";
      const w = d.content.words[`${t.id}.${r.id}.${col.id}`] ?? "";
      return col.id in r.cells && same(w) !== same(v)
        ? [{ key: `${r.id}.${col.id}`, val: `${v} (${sizeOf(d, ri)})` }]
        : [];
    });
    const n = at.length;
    if (!n) return [];
    return [
      {
        col: col.id,
        cells: at.map((x) => x.key),
        heading: `Saving drops ${n} ${n === 1 ? "value" : "values"} in ${colName(d, col.id)}`,
        text: `They were added outside Fitted as numbers, which this column can't hold: ${and(at.map((x) => x.val))}.`,
        fix:
          n === 1
            ? "Type it in again to keep it."
            : "Type them in again to keep them.",
      },
    ];
  });
}

const strip = <V>(o: Record<string, V>, drop: (k: string) => boolean) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !drop(k)));
/**
 * Takes a size or a column out of the first table with its values and words,
 * and out of every merge, wrap and fit finder setting that names it, so the
 * rest still passes the checks.
 */
export function remove(d: Draft, sel: Selected): Draft {
  const t = table(d);
  const at = (list: { id: string }[], id?: string) =>
    list.findIndex((x) => x.id === id);
  const inSpan = (from: number, span: number, i: number) =>
    i >= 0 && i >= from && i < from + span;
  const [ri, ci] = [at(t.rows, sel.row), at(t.columns, sel.col)];
  let fit = d.content.fit;
  let lost: string[] = [];
  if (fit?.table === t.id) {
    lost = fit.questions
      .filter((q) => q.kind === "measure" && q.col === sel.col)
      .map((q) => `fit.${q.id}`);
    // ponytail: a choice left with no sizes still fails the checks, and the save names it.
    const questions = fit.questions
      .filter((q) => !lost.includes(`fit.${q.id}`))
      .map((q) =>
        q.kind !== "choice"
          ? q
          : {
              ...q,
              options: q.options.map((o) => ({
                ...o,
                rows: o.rows.filter((r) => r !== sel.row),
              })),
            },
      );
    fit = { ...fit, questions, ease: strip(fit.ease, (k) => k === sel.col) };
  }
  const next = withTable(d, {
    rows: t.rows
      .filter((r) => r.id !== sel.row)
      .map((r) => ({ ...r, cells: strip(r.cells, (k) => k === sel.col) })),
    columns: t.columns.filter((c) => c.id !== sel.col),
    ...(t.merges && {
      merges: t.merges.filter(
        (m) =>
          !inSpan(at(t.rows, m.row), m.rows, ri) &&
          !inSpan(at(t.columns, m.col), m.cols, ci),
      ),
    }),
    ...(t.wrap && { wrap: t.wrap.filter((w) => w !== sel.col) }),
  });
  const gone = (k: string) => {
    const [a, b, c] = k.split(".");
    if (lost.includes(k)) return true;
    if (a !== t.id) return false;
    return sel.row !== undefined
      ? b === sel.row
      : b === sel.col || c === sel.col;
  };
  return {
    ...next,
    content: {
      ...next.content,
      words: strip(d.content.words, gone),
      ...(fit && { fit }),
    },
    cells: strip(d.cells, (k) => {
      const [r, c] = k.split(".");
      return r === sel.row || c === sel.col;
    }),
  };
}

/**
 * The findings left once remove() takes out a size or a column: its own go,
 * and the sizes below it keep theirs, since a cell finding names its size by
 * position.
 */
export function removeErrors(
  d: Draft,
  sel: Selected,
  errors: FieldErrors,
): FieldErrors {
  const t = table(d);
  const ri = t.rows.findIndex((r) => r.id === sel.row);
  const wordAt = `content.words.${t.id}.`;
  const out: FieldErrors = {};
  for (const [k, v] of Object.entries(errors)) {
    const cell = /^content\.tables\.0\.rows\.(\d+)\.cells\.(.+)$/.exec(k);
    const [a, b] = k.startsWith(wordAt)
      ? k.slice(wordAt.length).split(".")
      : [];
    if (cell) {
      const i = Number(cell[1]);
      if (i === ri || cell[2] === sel.col) continue;
      const at = ri >= 0 && i > ri ? i - 1 : i;
      out[`content.tables.0.rows.${at}.cells.${cell[2]}`] = v;
    } else {
      const own =
        a === (sel.row ?? sel.col) || (sel.col !== undefined && b === sel.col);
      if (a === undefined || !own) out[k] = v;
    }
  }
  return out;
}

// The Editor board's table tools.
export const setRoundTo = (d: Draft, roundTo: Content["roundTo"]): Draft => ({
  ...d,
  content: { ...d.content, roundTo },
});
/** A measurement's typed unit, and whether shoppers see it converted. */
export const setMeasure = (
  d: Draft,
  col: string,
  patch: { unit?: "in" | "cm" | "lb" | "kg"; convert?: boolean },
) =>
  withTable(d, {
    columns: table(d).columns.map((c) =>
      c.id === col && c.kind === "measure" ? { ...c, ...patch } : c,
    ),
  });
export const toggleWrap = (d: Draft, col: string) => {
  const wrap = table(d).wrap ?? [];
  return withTable(d, {
    wrap: wrap.includes(col) ? wrap.filter((w) => w !== col) : [...wrap, col],
  });
};

/** The first table's merges by position. */
export function merges(d: Draft) {
  const t = table(d);
  return (t.merges ?? []).map((m) => ({
    ...m,
    r0: t.rows.findIndex((r) => r.id === m.row),
    c0: t.columns.findIndex((c) => c.id === m.col),
  }));
}
/**
 * Cells `a` to `b` (size positions, top first) in `cols` columns from `col`
 * rightwards, one when left out.
 */
export type Cells = { col: string; a: number; b: number; cols?: number };
const spanOf = (d: Draft, s: Cells) => table(d).rows.slice(s.a, s.b + 1);
const colsOf = (d: Draft, s: Cells) => {
  const c = table(d).columns;
  const i = c.findIndex((x) => x.id === s.col);
  return c.slice(i, i + (s.cols ?? 1));
};
export const count = (s: Cells) => (s.b - s.a + 1) * (s.cols ?? 1);
/** The cells' columns and sizes: "Fit and Note" and "L to XL", or "XL". */
export const where = (d: Draft, s: Cells) => ({
  cols: and(colsOf(d, s).map((c) => colName(d, c.id))),
  sizes: s.a < s.b ? `${sizeOf(d, s.a)} to ${sizeOf(d, s.b)}` : sizeOf(d, s.a),
});
/** Two or more cells, none of them merged already. */
export const canMerge = (d: Draft, s: Cells) => {
  const ci = table(d).columns.findIndex((c) => c.id === s.col);
  const w = s.cols ?? 1;
  return (
    count(s) > 1 &&
    !merges(d).some(
      (m) =>
        m.c0 < ci + w &&
        ci < m.c0 + m.cols &&
        m.r0 <= s.b &&
        s.a < m.r0 + m.rows,
    )
  );
};
// The cells' values, row by row and left to right.
// The value the merged cell keeps is the first that fits its column: in a
// measurement, that column's own number (not another's, in its unit); in a
// size, country or text column, words from any of those. The rest go.
const valuesIn = (d: Draft, s: Cells) => {
  const [top, ...rest] = colsOf(d, s);
  const fits = (c: Column) =>
    top.kind === "measure" ? c === top : c.kind !== "measure";
  const vals = spanOf(d, s).flatMap((r, i) =>
    [top, ...rest].flatMap((c) => {
      const v = valueAt(d, r.id, c.id);
      return v ? [{ v, size: sizeOf(d, s.a + i), fits: fits(c) }] : [];
    }),
  );
  const kept = vals.find((x) => x.fits);
  return { kept, lost: vals.filter((x) => x !== kept) };
};
/**
 * The merge dialog's words. The merged cell keeps the first value that fits
 * it; `text` is null when no other cell holds one, so it merges straight away.
 */
export function merging(d: Draft, s: Cells) {
  const { kept, lost } = valuesIn(d, s);
  const gone = and(lost.map((x) => `${x.v} (${x.size})`));
  const n = lost.length;
  return {
    heading: `Merge ${count(s)} cells in ${where(d, s).cols}?`,
    label: "Merge cells",
    text: !n
      ? null
      : kept
        ? `The merged cell keeps ${kept.size}'s value, ${kept.v}. Saving removes the other ${n}: ${gone}.`
        : `Saving removes ${n === 1 ? "its value" : `all ${n} values`}: ${gone}.`,
  };
}
/**
 * Merges the cells: the first value that fits moves to the top left cell and the cells
 * it covers are emptied, so a save keeps no value shoppers can't see.
 */
export function merge(d: Draft, s: Cells): Draft {
  const t = table(d);
  const rows = spanOf(d, s);
  const cols = colsOf(d, s).map((c) => c.id);
  const keys = new Set(rows.flatMap((r) => cols.map((c) => `${r.id}.${c}`)));
  const kept = valuesIn(d, s).kept?.v;
  const next = withTable(d, {
    rows: t.rows.map((r) =>
      rows.includes(r)
        ? { ...r, cells: strip(r.cells, (k) => cols.includes(k)) }
        : r,
    ),
    merges: [
      ...(t.merges ?? []),
      { row: rows[0].id, col: s.col, rows: rows.length, cols: cols.length },
    ],
  });
  const top = `${rows[0].id}.${s.col}`;
  const cells = strip(d.cells, (k) => keys.has(k));
  const words = strip(
    d.content.words,
    (k) => k.startsWith(`${t.id}.`) && keys.has(k.slice(t.id.length + 1)),
  );
  if (kept && t.columns.find((c) => c.id === s.col)?.kind === "measure")
    cells[top] = kept;
  else if (kept) words[`${t.id}.${top}`] = kept;
  return { ...next, cells, content: { ...next.content, words } };
}
/**
 * The warning for a merge in the size column, which an import can store:
 * shoppers see its first size across its rows.
 */
export function sizeMerge(d: Draft, m: { r0: number; rows: number }) {
  const names = Array.from({ length: m.rows }, (_, i) => sizeOf(d, m.r0 + i));
  const n = m.rows;
  return {
    heading: `${and(names)} share one size cell on your store`,
    text: `Shoppers see ${names[0]} across ${n === 2 ? "both" : `all ${n}`} rows and never see ${and(names.slice(1), "or")}. Unmerge to show each size on its own.`,
  };
}
export const unmerge = (d: Draft, row: string, col: string) =>
  withTable(d, {
    merges: (table(d).merges ?? []).filter(
      (m) => m.row !== row || m.col !== col,
    ),
  });

type Column = Content["tables"][0]["columns"][number];
type Country = Extract<Column, { kind: "country" }>["country"];
// A label read as CSV import's infer() reads it (docs/arch/import.md), whose
// .server module the editor can't import, so these mirror its patterns: a
// size system or an age, a unit at its end, or a country it starts or ends
// with. Each matches one way only, on at most a label's last 32 characters.
const WORDS = String.raw`inch(?:es)?|ins?|cms?|centimet(?:er|re)s?|lbs?|pounds?|kgs?|kilo(?:gram)?s?`;
const SYS = "IT|FR|DE|ES|JP|CN|KR|BR|MX|RU";
const SYSTEM = new RegExp(
  String.raw`^(?:${SYS}|Ages?|Months?|Years?)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:${SYS})[)\]]?$`,
  "iu",
);
const OTHER = String.raw`mm|millimet(?:er|re)s?|met(?:er|re)s?|ft|oz|ounces?|grams?`;
const LABEL_UNIT = new RegExp(
  String.raw`(?:[\s,([-]*(?<![\p{L}\p{N}])(?:(${WORDS})|${OTHER})\.?\s*(?:[)\]]\s*)?|\s*\(\s*[gm]\s*\)\s*)$`,
  "iu",
);
const COUNTRY =
  /^(US|UK|EU|AU)[RAS]?(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(US|UK|EU|AU)[RAS]?[)\]]?$/iu;
const UNITS = { i: "in", c: "cm", l: "lb", p: "lb", k: "kg" } as const;
/** A table pasted from a spreadsheet or a web page, as text cells; a row may be short. */
export type Pasted = { head: string[]; rows: string[][]; columns: Column[] };
/**
 * The table in pasted text, or null when it holds none: a header row and at
 * least one size, two columns or more, cells split at tabs. Linear in the
 * text, and nothing in it is ever read as HTML.
 */
export function readPaste(text: string): Pasted | null {
  const lines = text
    .split(/\r\n|\r|\n/)
    // A lone dash is no value, as in CSV import.
    .map((l) => l.split("\t").map((c) => c.trim().replace(/^[-–—]$/, "")))
    .filter((l) => l.some(Boolean));
  if (lines.length < 2) return null;
  // Columns with nothing in them, as a spreadsheet's padding, are left out.
  const used: boolean[] = [];
  for (const l of lines) l.forEach((c, j) => c && (used[j] = true));
  const keep = used.flatMap((u, j) => (u ? [j] : []));
  if (keep.length < 2) return null;
  // How many kept columns start before index i, so a short row costs its length.
  const before = [0];
  for (let i = 0; i < used.length; i++) before.push(before[i] + +!!used[i]);
  const [first, ...rows] = lines.map((l) =>
    keep.slice(0, before[Math.min(l.length, used.length)]).map((j) => l[j]),
  );
  const head = keep.map((_, j) => first[j] ?? "");
  // Filled cells and numbers per column, counted in one pass.
  const filled = keep.map(() => 0);
  const nums = keep.map(() => 0);
  for (const r of rows)
    r.forEach((c, j) => {
      if (!c) return;
      filled[j]++;
      if (Array.isArray(parseCell(c))) nums[j]++;
    });
  const columns = head.map((label, j): Column => {
    if (j === 0) return { id: "", kind: "size" };
    if (SYSTEM.test(label)) return { id: "", kind: "text" };
    const tail = label.slice(-32);
    const u = LABEL_UNIT.exec(tail);
    // A unit Fitted can't hold stays as typed, never guessed at.
    if (u && !u[1]) return { id: "", kind: "text" };
    if (u) {
      head[j] = label.slice(0, label.length - tail.length + u.index);
      const unit = UNITS[u[1][0].toLowerCase() as keyof typeof UNITS];
      return { id: "", kind: "measure", unit, convert: true };
    }
    const country = COUNTRY.exec(label);
    if (country)
      return {
        id: "",
        kind: "country",
        country: (country[1] ?? country[2]).toUpperCase() as Country,
      };
    // Mostly words is text. The rest are measurements, an empty column too,
    // and a cell that isn't a number comes in marked: unlike CSV import, a
    // tie goes to the measurement, so one typo in two sizes isn't lost.
    return nums[j] * 2 < filled[j]
      ? { id: "", kind: "text" }
      : { id: "", kind: "measure", convert: true };
  });
  return { head, rows, columns };
}

/** The paste dialog's "Found 6 sizes and 3 measurements: Bust, Waist and Hips". */
export function found(p: Pasted) {
  const n = p.rows.length;
  const names = p.head.filter((_, j) => p.columns[j].kind === "measure");
  const m = names.length;
  return `Found ${n} ${n === 1 ? "size" : "sizes"} and ${m} ${m === 1 ? "measurement" : "measurements"}${m ? `: ${and(names.map((x) => x || "Measurement"))}` : ""}`;
}

/** The paste dialog's lines for a table past a table's sizes or columns, or null. */
export function overLimits(p: Pasted) {
  const [n, w] = [p.rows.length, p.columns.length];
  const [rows, cols] = [n > MAX_ROWS, w > MAX_COLUMNS];
  const fix = "or fewer. You can put the rest in another table.";
  if (rows && cols)
    return {
      heading: `Found ${n} sizes and ${w} columns. A table holds up to ${MAX_ROWS} sizes and ${MAX_COLUMNS} columns.`,
      text: `Paste ${MAX_ROWS} rows and ${MAX_COLUMNS} columns ${fix}`,
    };
  if (rows)
    return {
      heading: `Found ${n} sizes. A table holds up to ${MAX_ROWS}.`,
      text: `Paste ${MAX_ROWS} rows ${fix}`,
    };
  if (cols)
    return {
      heading: `Found ${w} columns. A table holds up to ${MAX_COLUMNS}.`,
      text: `Paste ${MAX_COLUMNS} columns ${fix}`,
    };
  return null;
}

/**
 * The first table filled from a paste. It keeps its id, title, sub and note;
 * a column or size named as before keeps its id, so the fit finder still asks
 * it, and the fit finder's only measurement stays, at the end, when the paste
 * has none named like it (the #109 guard).
 */
export function replaceTable(d: Draft, p: Pasted): Draft {
  const t = table(d);
  const key = (kind: string, name = "") =>
    `${kind}:${name.trim().toLowerCase()}`;
  const byName = new Map<string, string>();
  for (const c of t.columns.slice(1)) {
    const k = key(c.kind, d.content.words[`${t.id}.${c.id}`]);
    if (!byName.has(k)) byName.set(k, c.id);
  }
  t.rows.forEach((r, ri) => {
    const k = key("size", sizeOf(d, ri));
    if (!byName.has(k)) byName.set(k, r.id);
  });
  const take = (k: string) => {
    const id = byName.get(k);
    byName.delete(k);
    return id;
  };
  const colIds = p.columns.map((c, j) =>
    j ? take(key(c.kind, p.head[j])) : t.columns[0].id,
  );
  const rowIds = p.rows.map((r) => take(key("size", r[0])));
  // What isn't kept goes as remove() takes it, out of the fit finder too.
  let next = d;
  for (const r of t.rows)
    if (!rowIds.includes(r.id)) next = remove(next, { row: r.id });
  const kept: Column[] = [];
  for (const c of t.columns.slice(1))
    if (colIds.includes(c.id)) continue;
    else if (fitOnly(next, c.id)) kept.push(c);
    else next = remove(next, { col: c.id });
  const fresh = idMaker(next.content);
  const cols = colIds.map((id) => id ?? fresh("c"));
  const rows = rowIds.map((id) => id ?? fresh("r"));
  const isKept = (col?: string) => kept.some((c) => c.id === col);
  const words = strip(next.content.words, (k) => {
    const [a, b] = k.split(".");
    return a === t.id && !["title", "sub", "note"].includes(b) && !isKept(b);
  });
  // Only this table's values go; the other tables' stay as typed.
  const mine = new Set(t.rows.map((r) => r.id));
  const cells = strip(next.cells, (k) => {
    const [r, c] = k.split(".");
    return mine.has(r) && !isKept(c);
  });
  const old = new Map(t.columns.map((c) => [c.id, c]));
  const columns = p.columns.map((c, j): Column => {
    const was = old.get(cols[j]);
    words[`${t.id}.${cols[j]}`] = p.head[j];
    // A measurement named as before keeps its unit unless the paste names one.
    return was?.kind === "measure" && c.kind === "measure" && !c.unit
      ? was
      : { ...c, id: cols[j] };
  });
  p.rows.forEach((r, ri) =>
    columns.forEach((c, j) => {
      const at = `${rows[ri]}.${c.id}`;
      if (c.kind === "measure") cells[at] = r[j] ?? "";
      else if (r[j]) words[`${t.id}.${at}`] = r[j];
    }),
  );
  const all = [...columns, ...kept];
  const wrap = table(next).wrap?.filter((w) => all.some((c) => c.id === w));
  const filled = withTable(next, {
    columns: all,
    rows: rows.map((id) => ({ id, cells: {} })),
    merges: undefined,
    wrap: wrap?.length ? wrap : undefined,
  });
  return { ...filled, cells, content: { ...filled.content, words } };
}

const SYSTEMS: Country[] = ["US", "UK", "EU", "AU"];
const countries = (d: Draft) =>
  table(d).columns.flatMap((c) => (c.kind === "country" ? [c] : []));
/**
 * The Country sizes select: "all" once the first table's country columns
 * name two or more systems, as the size guide's switch does (§9), else "us".
 */
export const regions = (d: Draft) =>
  new Set(countries(d).map((c) => c.country)).size > 1 ? "all" : "us";
const missing = (d: Draft) =>
  SYSTEMS.filter((s) => !countries(d).some((c) => c.country === s));
/** The columns US, UK, EU, AU adds fit under the cap, like Add measurement. */
export const canAll = (d: Draft) =>
  table(d).columns.length + missing(d).length <= MAX_COLUMNS;
/** US only loses no sizes, so it needs no dialog: the UK, EU and AU columns are empty. */
export const canUsOnly = (d: Draft) =>
  countries(d).every(
    (c) =>
      c.country === "US" || table(d).rows.every((r) => !valueAt(d, r.id, c.id)),
  );
/** The dialog before US only takes out UK, EU or AU columns that hold sizes. */
export function usOnly(d: Draft) {
  const gone = countries(d).filter((c) => c.country !== "US");
  const rows = table(d).rows;
  const n = rows.filter((r) => gone.some((c) => valueAt(d, r.id, c.id))).length;
  const k = gone.length;
  const cols = k === 1 ? "column" : "columns";
  return {
    heading: "Keep US sizes only?",
    label: `Remove ${k} ${cols}`,
    text: `Saving removes the ${and([...new Set(gone.map((c) => c.country))])} ${cols} from ${n === rows.length && n > 1 ? "all " : ""}${n} ${n === 1 ? "size" : "sizes"}. Shoppers will see US sizes only, with no size switch.`,
  };
}
/**
 * "all" adds the missing systems' columns, named like "UK size", after the
 * last country column; "us" removes the UK, EU and AU columns and keeps or
 * adds a US one where they were.
 */
export function setRegions(d: Draft, to: "all" | "us"): Draft {
  const t = table(d);
  const add = (from: Draft, list: Country[], at: number) => {
    const fresh = idMaker(from.content);
    const cols = list.map((country) => ({
      id: fresh("c"),
      kind: "country" as const,
      country,
    }));
    const c = table(from).columns;
    // A merge is a start column and a span, so one the columns land inside
    // widens over them and still ends on its last column.
    const m = table(from).merges;
    let next = withTable(from, {
      columns: [...c.slice(0, at), ...cols, ...c.slice(at)],
      ...(m && {
        merges: m.map((x) => {
          const c0 = c.findIndex((y) => y.id === x.col);
          return c0 < at && at < c0 + x.cols
            ? { ...x, cols: x.cols + cols.length }
            : x;
        }),
      }),
    });
    for (const col of cols)
      next = setWord(next, `${t.id}.${col.id}`, `${col.country} size`);
    return next;
  };
  if (to === "all") {
    const last = t.columns.map((c) => c.kind).lastIndexOf("country");
    return add(d, missing(d), last < 0 ? 1 : last + 1);
  }
  const first = t.columns.findIndex((c) => c.kind === "country");
  let next = d;
  for (const c of countries(d))
    if (c.country !== "US") next = remove(next, { col: c.id });
  return countries(next).length ? next : add(next, ["US"], Math.max(first, 1));
}
