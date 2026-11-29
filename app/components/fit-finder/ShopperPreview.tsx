// "What shoppers see": findSize on the picked chart for sample answers, with
// the screen's unsaved stretch, and its unsaved ease while that reads. A
// picture of the storefront's one form and its result, so nothing in it is a
// control.
import { type Fit, findSize } from "../../lib/fit-finder";
import {
  type FitChart,
  formFields,
  parseEase,
  reasonText,
  sampleAnswers,
  shopperSize,
} from "./chart-fit";

export function ShopperPreview(props: {
  chart: FitChart;
  /** The screen's draft of this chart's ease and stretch. */
  own: { ease: string; stretch: Fit["stretch"] };
  /** The ease as saved, so an unchanged draft keeps the chart's exact ease. */
  saved: string;
  noFit: string;
}) {
  const { chart: c, own } = props;
  const ease =
    own.ease === props.saved
      ? c.fit.ease
      : (parseEase(c, own.ease) ?? c.fit.ease);
  const answers = sampleAnswers(c);
  const fit = { ...c.fit, ease, stretch: own.stretch };
  const result = findSize({ unit: c.unit, tables: [c.table], fit }, answers);
  const why = reasonText({ ...c, fit }, result);
  const picked = result.row === null ? "" : shopperSize(c, result.row);
  return (
    <aside className="card shopper" aria-label="Shopper preview">
      <div className="row">
        <h2>What shoppers see</h2>
        <span className="badge">Preview</span>
      </div>
      <div className="form">
        <span className="kicker">Find my size</span>
        {formFields(c, answers).map((f, i) =>
          f.options ? (
            <div key={i} className="group">
              <strong>{f.words}</strong>
              <div className="opts">
                {f.options.map((o, j) => (
                  <span key={j} className={o.on ? "opt on" : "opt"}>
                    {o.label}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <div key={i} className="group">
              <strong>{f.words}</strong>
              <span className="input">{f.value}</span>
              {f.note && <span className="fine">{f.note}</span>}
            </div>
          ),
        )}
        <span className="fine">
          The result updates as shoppers answer, with no Next or Back.
        </span>
      </div>
      <div className="yours">
        {result.row === null ? (
          <>
            <span>{props.noFit}</span>
            {why && <span>{why}</span>}
          </>
        ) : (
          <>
            <strong>Your size</strong>
            <span className="size">{picked}</span>
            {why && <span>{why}</span>}
            {/* The storefront offers no Select for a size with no words. */}
            {picked.trim() && <span className="cart">Select {picked}</span>}
          </>
        )}
      </div>
    </aside>
  );
}
