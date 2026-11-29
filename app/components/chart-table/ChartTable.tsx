import {
  type InputHTMLAttributes,
  type ReactNode,
  useRef,
  useState,
} from "react";
import { Link } from "react-router";
import type { Content, FieldErrors } from "../../models/chart.server";
import * as model from "./model";

// Shift with an arrow moves the selection's end a cell: [columns, rows].
const STEPS: Record<string, [number, number] | undefined> = {
  ArrowDown: [0, 1],
  ArrowUp: [0, -1],
  ArrowRight: [1, 0],
  ArrowLeft: [-1, 0],
};

// The first table (the one being edited, model.focus) as an editable sheet,
// under the Editor board's table tools.
// Headers and size, country and text cells are words; measure cells are typed
// numbers (model.ts). Each input's id is the one the banner links to
// (model.problems). Focusing a size or a column name selects it, for its bar
// and Remove; focusing a cell selects it, and Shift with a click or an arrow,
// or a drag, selects the block of cells between, for Merge cells.
export function ChartTable(props: {
  draft: model.Draft;
  errors: FieldErrors;
  problems: model.Problem[];
  /** `<row>.<col>` of the stored numbers a save drops (model.dropped). */
  dropped: string[];
  onChange: (d: model.Draft) => void;
  onRemove: (sel: model.Selected) => void;
  /** Opens Paste a whole chart. */
  onPaste: () => void;
  /** Drawn between the tools and the sheet: a later table's heading. */
  head?: ReactNode;
}) {
  const { draft, errors, onChange } = props;
  const [sel, setSel] = useState<model.Selected>();
  // From the first cell selected (c0, r0) to the last (c1, r1).
  const [range, setRange] = useState<{
    c0: string;
    r0: number;
    c1: string;
    r1: number;
  }>();
  // Set by Shift on the way to a cell, so its focus extends the range.
  const extend = useRef(false);
  const [confirm, setConfirm] = useState<{
    heading: string;
    text: string;
    label: string;
    run: () => void;
  }>();
  // The column a Remove kept for the fit finder, until another is selected.
  const [kept, setKept] = useState<string>();
  const t = draft.content.tables[0];
  const words = draft.content.words;
  // A removed or discarded size or column is no longer selected.
  const live =
    sel &&
    (sel.row !== undefined ? t.rows : t.columns).some(
      (x) => x.id === (sel.row ?? sel.col),
    );
  const picked = live ? sel : undefined;
  const pickedCol = t.columns.find((c) => c.id === picked?.col);
  const colAt = (id: string) => t.columns.findIndex((c) => c.id === id);
  const [ca, cb] = range ? [colAt(range.c0), colAt(range.c1)] : [-1, -1];
  const cells: model.Cells | undefined =
    range && ca > 0 && cb > 0 && Math.max(range.r0, range.r1) < t.rows.length
      ? {
          col: t.columns[Math.min(ca, cb)].id,
          cols: Math.abs(ca - cb) + 1,
          a: Math.min(range.r0, range.r1),
          b: Math.max(range.r0, range.r1),
        }
      : undefined;
  const all = model.merges(draft);
  // A merge of sizes draws unmerged, so each size stays one to name or
  // remove, under a warning; the cells it covers are tinted.
  const sizeMerges = all.filter((m) => m.c0 === 0);
  const under = (ri: number, ci: number) =>
    sizeMerges.some((m) => m.r0 <= ri && ri < m.r0 + m.rows && ci < m.cols);
  const merges = all.filter((m) => m.c0 > 0);
  const mergedAt = (ri: number, ci: number) =>
    merges.find((m) => m.r0 === ri && m.c0 === ci);
  // Cells under a merge, other than its top-left one, aren't drawn.
  const covered = new Set(
    merges.flatMap((m) =>
      Array.from(
        { length: m.rows * m.cols },
        (_, i) => `${m.r0 + Math.floor(i / m.cols)},${m.c0 + (i % m.cols)}`,
      ).slice(1),
    ),
  );
  // The selected merged cell, for its bar.
  const merged =
    cells && model.count(cells) === 1
      ? merges.find((m) => m.r0 === cells.a && m.col === cells.col)
      : undefined;
  // "Fit column, XS to XL merged"; across columns "Fit and Note, L to XL
  // merged", or "Fit and Note merged in XL" within one size.
  const mergedName = (m: NonNullable<typeof merged>) => {
    const w = model.where(draft, {
      col: m.col,
      cols: m.cols,
      a: m.r0,
      b: m.r0 + m.rows - 1,
    });
    if (m.cols === 1) return `${w.cols} column, ${w.sizes} merged`;
    return m.rows > 1
      ? `${w.cols}, ${w.sizes} merged`
      : `${w.cols} merged in ${w.sizes}`;
  };
  const c0 = cells ? colAt(cells.col) : -1;
  const wrapCol = picked?.col ?? cells?.col;
  const wrapped = (col?: string) => !!col && !!t.wrap?.includes(col);
  const word = (key: string) => ({
    value: words[key] ?? "",
    set: (v: string) => model.setWord(draft, key, v),
    error: errors[`content.words.${key}`],
  });
  const select = (s: model.Selected) => ({
    onFocus: () => {
      setSel(s);
      setKept(undefined);
      setRange(undefined);
    },
  });
  // A cell's focus selects it, or the block from the range's start with Shift.
  const selectCell = (
    col: string,
    ri: number,
  ): InputHTMLAttributes<HTMLInputElement> => ({
    onMouseDown: (e) => {
      extend.current = e.shiftKey;
    },
    // A drag from the cell it started on selects the block up to here.
    onMouseEnter: (e) => {
      const from = range && t.rows[range.r0];
      if (
        e.buttons === 1 &&
        from &&
        document.activeElement?.id === `cell-${from.id}-${range.c0}`
      )
        setRange({ ...range, c1: col, r1: ri });
    },
    onKeyDown: (e) => {
      const [dc, dr] = (e.shiftKey && STEPS[e.key]) || [0, 0];
      const el = e.currentTarget;
      // Left and right select text until the caret rests at the cell's edge.
      if (dc < 0 && el.selectionEnd) return;
      if (dc > 0 && el.selectionStart !== el.value.length) return;
      const row = t.rows[ri + dr];
      const ci = colAt(col) + dc;
      // The size column isn't a cell to merge.
      const next =
        (dc || dr) &&
        row &&
        ci > 0 &&
        document.getElementById(`cell-${row.id}-${t.columns[ci]?.id}`);
      if (!next) return;
      e.preventDefault();
      extend.current = true;
      next.focus();
    },
    onFocus: () => {
      const from = extend.current && cells ? range! : { c0: col, r0: ri };
      extend.current = false;
      setSel(undefined);
      setKept(undefined);
      setRange({ c0: from.c0, r0: from.r0, c1: col, r1: ri });
    },
  });
  const input = (
    id: string,
    label: string,
    f: { value: string; set: (v: string) => model.Draft; error?: string },
    focus?: InputHTMLAttributes<HTMLInputElement>,
    drop?: boolean,
  ) => (
    <input
      id={id}
      className={`field cell${f.error ? " bad" : ""}${drop ? " drop" : ""}`}
      aria-label={label}
      aria-invalid={f.error ? true : undefined}
      aria-describedby={f.error ? `${id}-err` : undefined}
      value={f.value}
      onChange={(e) => onChange(f.set(e.target.value))}
      {...focus}
    />
  );
  const focusCell = (row: string, col: string) =>
    setTimeout(() => document.getElementById(`cell-${row}-${col}`)?.focus());
  const removeNow = () => {
    const sel = picked!;
    // Focus goes to the size or column that takes its place, not the page.
    const list = sel.row !== undefined ? t.rows : t.columns;
    const i = list.findIndex((x) => x.id === (sel.row ?? sel.col));
    const next = list[i + 1] ?? list[i - 1];
    props.onRemove(sel);
    setConfirm(undefined);
    if (next)
      focusCell(
        sel.row !== undefined ? next.id : "h",
        sel.row !== undefined ? t.columns[0].id : next.id,
      );
  };
  const ask = () => {
    if (model.fitOnly(draft, picked!.col)) return setKept(picked!.col);
    const r = model.removal(draft, picked!);
    if (r.text) setConfirm({ ...r, text: r.text, run: removeNow });
    else removeNow();
  };
  const mergeNow = (s: model.Cells) => {
    onChange(model.merge(draft, s));
    setConfirm(undefined);
    focusCell(t.rows[s.a].id, s.col);
  };
  const askMerge = () => {
    const r = model.merging(draft, cells!);
    const s = cells!;
    if (r.text) setConfirm({ ...r, text: r.text, run: () => mergeNow(s) });
    else mergeNow(s);
  };
  const mergeable = !!cells && model.canMerge(draft, cells);
  const ri = t.rows.findIndex((r) => r.id === picked?.row);
  const listed = props.problems.filter((p) => p.id?.startsWith("cell-"));
  const regions = model.regions(draft);
  return (
    <>
      <div role="toolbar" aria-label="Table tools" className="tools">
        <button
          type="button"
          className="btn2"
          disabled={!mergeable}
          onClick={askMerge}
        >
          Merge cells
        </button>
        <button
          type="button"
          className="btn2"
          disabled={!wrapCol}
          aria-pressed={wrapped(wrapCol)}
          onClick={() => onChange(model.toggleWrap(draft, wrapCol!))}
        >
          Wrap text
        </button>
        <button type="button" className="btn2" onClick={props.onPaste}>
          Paste whole chart
        </button>
        <label>
          Round to
          <select
            className="field auto"
            value={draft.content.roundTo}
            onChange={(e) =>
              onChange(
                model.setRoundTo(
                  draft,
                  Number(e.target.value) as Content["roundTo"],
                ),
              )
            }
          >
            <option value="0.5">0.5</option>
            <option value="0.25">0.25</option>
            <option value="1">Whole numbers</option>
          </select>
        </label>
        <label>
          Country sizes
          <select
            className="field auto"
            value={regions}
            onChange={(e) => {
              const to = e.target.value as typeof regions;
              const run = () => {
                onChange(model.setRegions(draft, to));
                setConfirm(undefined);
              };
              // US only asks first when it would take out sizes.
              if (to === "us" && !model.canUsOnly(draft))
                setConfirm({ ...model.usOnly(draft), run });
              else run();
            }}
          >
            <option value="all" disabled={!model.canAll(draft)}>
              US, UK, EU, AU
            </option>
            <option value="us">US only</option>
          </select>
        </label>
      </div>
      {props.head}
      {/* Always there, so screen readers announce what gets selected. */}
      <div role="status" aria-live="polite">
        {picked && (
          <div className="selbar">
            <strong>
              {picked.row !== undefined
                ? `Size ${words[`${t.id}.${picked.row}.${t.columns[0].id}`]?.trim() || ri + 1} selected`
                : `${model.colName(draft, picked.col)} column selected`}
            </strong>
            {pickedCol?.kind === "measure" && (
              <>
                <label>
                  Unit
                  <select
                    className="field auto"
                    value={pickedCol.unit ?? draft.content.unit}
                    onChange={(e) =>
                      onChange(
                        model.setMeasure(draft, pickedCol.id, {
                          unit: e.target.value as "in",
                        }),
                      )
                    }
                  >
                    {/* A stored lb or kg shows as what it is. */}
                    {[...new Set(["in", "cm", pickedCol.unit ?? "in"])].map(
                      (u) => (
                        <option key={u}>{u}</option>
                      ),
                    )}
                  </select>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={!pickedCol.convert}
                    onChange={(e) =>
                      onChange(
                        model.setMeasure(draft, pickedCol.id, {
                          convert: !e.target.checked,
                        }),
                      )
                    }
                  />
                  Don&apos;t convert this column for shoppers
                </label>
              </>
            )}
            <s-button onClick={ask}>
              {model.removal(draft, picked).label}
            </s-button>
          </div>
        )}
        {merged && (
          <div className="selbar">
            <strong>{mergedName(merged)}</strong>
            <s-button
              onClick={() => {
                onChange(model.unmerge(draft, merged.row, merged.col));
                focusCell(merged.row, merged.col);
              }}
            >
              Unmerge cells
            </s-button>
            <label>
              <input
                type="checkbox"
                checked={wrapped(merged.col)}
                onChange={() => onChange(model.toggleWrap(draft, merged.col))}
              />
              Wrap text
            </label>
          </div>
        )}
        {cells && model.count(cells) > 1 && (
          <div className="selbar">
            <strong>
              {`${model.count(cells)} cells selected${cells.cols === 1 ? " in" : ":"} ${model.where(draft, cells).cols}, ${model.where(draft, cells).sizes}`}
            </strong>
            <s-button disabled={!mergeable} onClick={askMerge}>
              Merge cells
            </s-button>
          </div>
        )}
      </div>
      {/* The Editor board's "Merged sizes". */}
      {sizeMerges.map((m) => {
        const w = model.sizeMerge(draft, m);
        return (
          <s-banner key={m.row} tone="warning" heading={w.heading}>
            <s-paragraph>{w.text}</s-paragraph>
            <s-button
              onClick={() => onChange(model.unmerge(draft, m.row, m.col))}
            >
              Unmerge sizes
            </s-button>
          </s-banner>
        );
      })}
      {/* The Editor board's "Fit finder's only measurement", in place of the dialog. */}
      {kept !== undefined && picked?.col === kept && (
        <div role="alert">
          <s-banner
            tone="warning"
            heading={`${model.colName(draft, kept)} can't be removed`}
          >
            It&apos;s the fit finder&apos;s only measurement. Add another one in{" "}
            <Link to="/app/fit-finder">Fit finder</Link> first.
          </s-banner>
        </div>
      )}
      <div className="scroll">
        <table className="sheet">
          <thead>
            <tr>
              {t.columns.map((col, i) => (
                <th
                  scope="col"
                  key={col.id}
                  className={picked?.col === col.id ? "sel" : undefined}
                >
                  {input(
                    `cell-h-${col.id}`,
                    `Column ${i + 1} name`,
                    word(`${t.id}.${col.id}`),
                    i ? select({ col: col.id }) : undefined,
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((row, ri) => {
              const size =
                words[`${t.id}.${row.id}.${t.columns[0].id}`] ||
                `Size ${ri + 1}`;
              return (
                <tr
                  key={row.id}
                  className={picked?.row === row.id ? "sel" : undefined}
                >
                  {t.columns.map((col, i) => {
                    if (covered.has(`${ri},${i}`)) return null;
                    const k = `${row.id}.${col.id}`;
                    const name = words[`${t.id}.${col.id}`] || "Measurement";
                    const m = mergedAt(ri, i);
                    const inRange =
                      !!cells &&
                      cells.a <= ri &&
                      ri <= cells.b &&
                      c0 <= i &&
                      i < c0 + cells.cols!;
                    const cls = [
                      (picked?.col === col.id || inRange) && "sel",
                      under(ri, i) && "under",
                    ].filter(Boolean);
                    return (
                      <td
                        key={col.id}
                        rowSpan={m?.rows}
                        colSpan={m?.cols}
                        className={cls.join(" ") || undefined}
                      >
                        {input(
                          `cell-${row.id}-${col.id}`,
                          i ? `${size}, ${name}` : `Size ${ri + 1}`,
                          col.kind === "measure"
                            ? {
                                value: draft.cells[k] ?? "",
                                set: (v) =>
                                  model.setCell(draft, row.id, col.id, v),
                                error:
                                  errors[
                                    `content.tables.0.rows.${ri}.cells.${col.id}`
                                  ],
                              }
                            : word(`${t.id}.${k}`),
                          i ? selectCell(col.id, ri) : select({ row: row.id }),
                          props.dropped.includes(k),
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {regions === "all" && (
        <p className="help">
          Shoppers see one country&apos;s sizes at a time, with a US, UK, EU, AU
          switch.
        </p>
      )}
      {listed.length > 0 && (
        <ul className="list err">
          {listed.map((p) => (
            <li key={p.id} id={`${p.id}-err`}>
              <strong>{p.where}:</strong> {p.long}
            </li>
          ))}
        </ul>
      )}
      {confirm && (
        <dialog
          className="confirm"
          aria-labelledby="confirm-heading"
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onClose={() => setConfirm(undefined)}
        >
          <div className="head">
            <h2 id="confirm-heading">{confirm.heading}</h2>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setConfirm(undefined)}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 20 20"
                aria-hidden="true"
              >
                <path
                  d="M5 5l10 10M15 5L5 15"
                  stroke="currentColor"
                  strokeWidth="2"
                />
              </svg>
            </button>
          </div>
          <div className="body">
            <p>{confirm.text}</p>
            <p className="help">Until you save, Discard brings them back.</p>
          </div>
          <div className="foot">
            <s-button onClick={() => setConfirm(undefined)}>Cancel</s-button>
            <s-button variant="primary" tone="critical" onClick={confirm.run}>
              {confirm.label}
            </s-button>
          </div>
        </dialog>
      )}
    </>
  );
}
