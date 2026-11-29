// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessDeniedError, AdminApiError } from "../models/admin.server";
import { ChartNotFoundError, type StoredChart } from "../models/chart.server";

const m = vi.hoisted(() => ({
  authenticate: vi.fn(),
  chartPages: vi.fn(),
  countChartProducts: vi.fn(),
  getPlan: vi.fn(),
  lastConfirmedPlan: vi.fn(),
  pricingPlansUrl: vi.fn(),
  canReadProducts: vi.fn(),
  deleteChart: vi.fn(),
  startResolve: vi.fn(),
  findUnique: vi.fn(),
}));
vi.mock("../shopify.server", () => ({
  authenticate: { admin: m.authenticate },
}));
vi.mock("../db.server", () => ({
  default: { shop: { findUnique: m.findUnique } },
}));
vi.mock("@shopify/shopify-app-react-router/react", () => ({
  AppProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../models/chart.server", async (orig) => ({
  ...(await orig<typeof import("../models/chart.server")>()),
  chartPages: m.chartPages,
  countChartProducts: m.countChartProducts,
  deleteChart: m.deleteChart,
}));
vi.mock("../models/rules.server", () => ({ startResolve: m.startResolve }));
vi.mock("../models/admin.server", async (orig) => ({
  ...(await orig<typeof import("../models/admin.server")>()),
  pricingPlansUrl: m.pricingPlansUrl,
  canReadProducts: m.canReadProducts,
}));
vi.mock("../models/billing.server", async (orig) => ({
  ...(await orig<typeof import("../models/billing.server")>()),
  getPlan: m.getPlan,
  lastConfirmedPlan: m.lastConfirmedPlan,
}));
const {
  default: SizeCharts,
  action,
  loader,
  filterRows,
} = await import("./app.charts._index");
const shell = await import("./app");
const followUp = await import("./app.plan-check");
type List = Awaited<Awaited<ReturnType<typeof loader>>["list"]>;
type Row = Extract<List, { rows: unknown }>["rows"][number];

const SHOP = "fitted-dev.myshopify.com";
const admin = { graphql: vi.fn() };
const PLANS =
  "https://admin.shopify.com/store/fitted-dev/charges/fitted/pricing_plans";
const stored = (
  n: number,
  status: "ACTIVE" | "DRAFT",
  updatedAt: string,
  valid = true,
): StoredChart =>
  ({
    id: `gid://shopify/Metaobject/${n}`,
    handle: `c-000000000${n}`,
    status,
    updatedAt,
    name: `Chart ${n}`,
    ...(valid
      ? { chart: { template: n === 1 ? "tops" : "bras_swimwear" } }
      : { fieldErrors: { template: "Pick a template" } }),
  }) as StoredChart;
async function* pages(...p: StoredChart[][]) {
  yield* p;
}
const load = async () =>
  (
    await loader({
      request: new Request("https://fitted.test/app/charts"),
    } as LoaderFunctionArgs)
  ).list;

let logs: string[];
beforeEach(() => {
  vi.resetAllMocks();
  logs = [];
  vi.spyOn(console, "log").mockImplementation((line) => logs.push(line));
  m.authenticate.mockResolvedValue({ admin, session: { shop: SHOP } });
  m.getPlan.mockResolvedValue({ plan: "free", checkFailed: false });
  m.lastConfirmedPlan.mockResolvedValue({
    plan: "free",
    yearly: false,
    at: null,
  });
  m.pricingPlansUrl.mockResolvedValue(PLANS);
  m.canReadProducts.mockResolvedValue(true);
  m.deleteChart.mockResolvedValue(undefined);
  m.startResolve.mockResolvedValue(undefined);
  m.countChartProducts.mockImplementation(async (_a, ids: string[]) =>
    Object.fromEntries(ids.map((id) => [id, { count: 7, atLeast: false }])),
  );
});
afterEach(() => vi.restoreAllMocks());

describe("loading the list", () => {
  it("lists every chart newest first with its template and product count", async () => {
    m.chartPages.mockReturnValue(
      pages(
        [stored(1, "ACTIVE", "2026-11-14T10:00:00Z")],
        [{ ...stored(2, "DRAFT", "2026-11-17T10:00:00Z", false), name: "" }],
      ),
    );
    expect(await load()).toEqual({
      rows: [
        {
          id: "gid://shopify/Metaobject/2",
          name: "Untitled chart",
          template: null,
          status: "DRAFT",
          products: { count: 7, atLeast: false },
          updatedAt: "2026-11-17T10:00:00Z",
        },
        expect.objectContaining({ name: "Chart 1", template: "tops" }),
      ],
      limit: null,
    });
    expect(m.authenticate).toHaveBeenCalledOnce();
    expect(m.countChartProducts).toHaveBeenCalledWith(admin, [
      "gid://shopify/Metaobject/1",
      "gid://shopify/Metaobject/2",
    ]);
    // The last confirmed plan, never the check, which the shell settles.
    expect(m.lastConfirmedPlan).toHaveBeenCalledExactlyOnceWith(SHOP);
    expect(m.getPlan).not.toHaveBeenCalled();
    expect(m.pricingPlansUrl).not.toHaveBeenCalled();
    // For the shell, which reloads the list if the check settles on another.
    const { planAtLoad } = await loader({
      request: new Request("https://fitted.test/app/charts"),
    } as LoaderFunctionArgs);
    expect(planAtLoad).toEqual({ plan: "free", yearly: false, at: null });
  });

  it("flags Free at 3 Active charts with the plan page, and no other plan", async () => {
    const three = () =>
      pages([1, 2, 3, 4].map((n) => stored(n, n < 4 ? "ACTIVE" : "DRAFT", "")));
    m.chartPages.mockReturnValue(three());
    expect(await load()).toMatchObject({
      limit: { active: 3, plansUrl: PLANS },
    });
    expect(m.pricingPlansUrl).toHaveBeenCalledWith(admin, SHOP);

    m.chartPages.mockReturnValue(three());
    m.lastConfirmedPlan.mockResolvedValue({
      plan: "standard",
      yearly: false,
      at: null,
    });
    expect(await load()).toMatchObject({ limit: null });
  });

  it("answers a failed Shopify call with the error state and logs the detail", async () => {
    m.chartPages.mockReturnValue(
      (async function* () {
        yield [];
        throw new AdminApiError("Shopify request failed", "HTTP 503 raw text");
      })(),
    );
    const list = await load();
    expect(list).toEqual({
      error: { code: "shopify", message: expect.any(String) },
    });
    expect(JSON.stringify(list)).not.toContain("raw text");
    expect(JSON.parse(logs[0])).toEqual({
      level: "error",
      msg: "Shopify request failed",
      shop: SHOP,
      route: "app.charts._index",
      detail: "HTTP 503 raw text",
    });
  });

  it("signs in again and lists the charts when Shopify revoked the staff member's token (§3)", async () => {
    const fresh = { graphql: vi.fn() };
    m.authenticate
      .mockResolvedValueOnce({ admin, session: { shop: SHOP } })
      .mockResolvedValueOnce({ admin: fresh, session: { shop: SHOP } });
    const chart = stored(1, "ACTIVE", "2026-11-14T10:00:00Z");
    m.chartPages.mockImplementation((a: unknown) =>
      a === admin
        ? (async function* () {
            yield [];
            // The library's bounce once it cleared the revoked token.
            throw new Response(null, { status: 302 });
          })()
        : pages([chart]),
    );
    expect(await load()).toMatchObject({ rows: [{ id: chart.id }] });
    expect(m.countChartProducts).toHaveBeenCalledWith(fresh, [chart.id]);
  });

  it("answers a count Shopify refuses the staff member with the no-access state (§15)", async () => {
    m.chartPages.mockReturnValue(
      pages([stored(1, "ACTIVE", "2026-11-14T10:00:00Z")]),
    );
    m.countChartProducts.mockRejectedValue(
      new AccessDeniedError("Access denied for productsCount field."),
    );
    expect(await load()).toEqual({
      error: {
        code: "access",
        message: expect.stringContaining("You need Products access"),
      },
    });
    expect(JSON.parse(logs[0])).toMatchObject({
      shop: SHOP,
      route: "app.charts._index",
      detail: "Access denied for productsCount field.",
    });
  });

  it("passes the library's login redirect on and reads nothing", async () => {
    const login = new Response(null, { status: 302 });
    m.authenticate.mockRejectedValue(login);
    await expect(load()).rejects.toBe(login);
    expect(m.chartPages).not.toHaveBeenCalled();
  });
});

const CHART = "gid://shopify/Metaobject/1";
const del = async (id?: string) => {
  const body = new FormData();
  if (id !== undefined) body.set("id", id);
  const res = await action({
    request: new Request("https://fitted.test/app/charts?index", {
      method: "POST",
      body,
    }),
  } as ActionFunctionArgs);
  return res instanceof Response
    ? res
    : "data" in (res as object)
      ? (res as { data: unknown; init: { status: number } })
      : { data: res, init: { status: 200 } };
};

describe("deleting a chart", () => {
  it("deletes it, then resolves every product as the merchant's", async () => {
    expect(await del(CHART)).toMatchObject({
      data: { ok: true },
      init: { status: 200 },
    });
    expect(m.canReadProducts).toHaveBeenCalledWith(admin);
    expect(m.deleteChart).toHaveBeenCalledExactlyOnceWith(admin, CHART);
    expect(m.canReadProducts.mock.invocationCallOrder[0]).toBeLessThan(
      m.deleteChart.mock.invocationCallOrder[0],
    );
    expect(m.startResolve).toHaveBeenCalledExactlyOnceWith(SHOP, true);
    expect(m.deleteChart.mock.invocationCallOrder[0]).toBeLessThan(
      m.startResolve.mock.invocationCallOrder[0],
    );
  });

  it("counts a chart that's already gone as deleted, so a repeat is done", async () => {
    m.deleteChart.mockRejectedValue(new ChartNotFoundError());
    expect(await del(CHART)).toMatchObject({ data: { ok: true } });
    expect(m.startResolve).toHaveBeenCalledExactlyOnceWith(SHOP, true);
  });

  it.each([
    ["no id", undefined],
    ["an empty id", ""],
    ["a product id", "gid://shopify/Product/1"],
    ["a numeric id", "1"],
  ])("refuses %s with 422 and touches nothing", async (_, id) => {
    expect(await del(id)).toMatchObject({
      data: {
        fieldErrors: { id: expect.stringContaining("nothing was deleted") },
      },
      init: { status: 422 },
    });
    expect(m.canReadProducts).not.toHaveBeenCalled();
    expect(m.deleteChart).not.toHaveBeenCalled();
    expect(m.startResolve).not.toHaveBeenCalled();
  });

  it("refuses staff without Products access before deleting", async () => {
    m.canReadProducts.mockResolvedValue(false);
    expect(await del(CHART)).toMatchObject({
      data: {
        error: {
          code: "product_access",
          message: expect.stringContaining("Nothing was deleted."),
        },
      },
      init: { status: 403 },
    });
    expect(m.deleteChart).not.toHaveBeenCalled();
    expect(m.startResolve).not.toHaveBeenCalled();
  });

  it("says Shopify refused this staff member the delete, naming the access, and moves no products (403)", async () => {
    const denied = {
      message:
        "Access denied for metaobjectDelete field. Required access: `write_metaobjects` access scope.",
      extensions: { code: "ACCESS_DENIED" },
    };
    m.deleteChart.mockRejectedValue(
      new AccessDeniedError(JSON.stringify([denied])),
    );
    const res = await del(CHART);
    expect(res).toMatchObject({
      data: {
        error: {
          code: "access",
          message:
            "Ask the store owner to give your account delete access to Metaobjects in Settings › Users.",
        },
      },
      init: { status: 403 },
    });
    expect(JSON.stringify(res)).not.toContain("metaobjectDelete");
    expect(JSON.parse(logs[0]).detail).toContain("metaobjectDelete");
    expect(m.startResolve).not.toHaveBeenCalled();
  });

  // A failed delete may have landed with its answer lost, so it still resolves.
  it.each([
    ["the access check", () => m.canReadProducts, 0],
    ["the delete", () => m.deleteChart, 1],
  ])(
    "answers 502 when %s fails and logs the detail",
    async (_, failing, resolves) => {
      failing().mockRejectedValue(
        new AdminApiError("Shopify request failed", "HTTP 503 raw text"),
      );
      const res = await del(CHART);
      expect(res).toMatchObject({
        data: { error: { code: "shopify" } },
        init: { status: 502 },
      });
      expect(JSON.stringify(res)).not.toContain("raw text");
      expect(JSON.parse(logs[0])).toEqual({
        level: "error",
        msg: "Shopify request failed",
        shop: SHOP,
        route: "app.charts._index",
        detail: "HTTP 503 raw text",
      });
      expect(m.startResolve).toHaveBeenCalledTimes(resolves);
      if (resolves) expect(m.startResolve).toHaveBeenCalledWith(SHOP, true);
    },
  );

  it("passes the library's login redirect on and deletes nothing", async () => {
    const login = new Response(null, { status: 302 });
    m.authenticate.mockRejectedValue(login);
    await expect(del(CHART)).rejects.toBe(login);
    expect(m.deleteChart).not.toHaveBeenCalled();
  });
});

const row = (n: number, name: string, status: Row["status"]): Row => ({
  id: `gid://shopify/Metaobject/${n}`,
  name,
  template: "tops",
  status,
  products: { count: n * 10, atLeast: n === 3 },
  updatedAt: "2026-11-14T10:00:00Z",
});
const ROWS = [
  row(1, "Women's tops", "ACTIVE"),
  row(2, "Kids' outerwear", "DRAFT"),
  { ...row(3, "Shoes", "ACTIVE"), template: null },
];

it("filters by name, ignoring case and spaces, and by status", () => {
  expect(filterRows(ROWS, " TOPS ", "all").map((r) => r.name)).toEqual([
    "Women's tops",
  ]);
  expect(filterRows(ROWS, "", "DRAFT").map((r) => r.name)).toEqual([
    "Kids' outerwear",
  ]);
  expect(filterRows(ROWS, "s", "ACTIVE")).toHaveLength(2);
});

describe("the screen", () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  // Each load streams the next list; the last one repeats. `answers` are the
  // delete action's, in turn; `posted` collects the ids it was sent.
  let answers: unknown[] = [];
  let posted: unknown[] = [];
  const show = async (...lists: Promise<List>[]) => {
    let calls = 0;
    posted = [];
    const Stub = createRoutesStub([
      {
        path: "/",
        Component: SizeCharts,
        loader: () => ({ list: lists[Math.min(calls++, lists.length - 1)] }),
        action: async ({ request }) => {
          posted.push((await request.formData()).get("id"));
          return answers.shift();
        },
      },
    ]);
    const el = document.createElement("div");
    document.body.replaceChildren(el);
    await act(async () => createRoot(el).render(<Stub />));
    await act(() => new Promise((r) => setTimeout(r, 10)));
    return el;
  };
  const type = async (el: Element, selector: string, value: string) => {
    const input = el.querySelector(selector) as HTMLElement & { value: string };
    input.value = value;
    await act(async () => {
      input.dispatchEvent(new Event("input")); // Polaris fields don't bubble it
    });
  };

  it("shows the table while the charts load", async () => {
    const el = await show(new Promise(() => {}));
    expect(el.querySelector("s-table")?.hasAttribute("loading")).toBe(true);
    expect(el.textContent).toContain(
      "Saved in your store. Shoppers see the Active ones.",
    );
  });

  it("shows the empty state on a first visit", async () => {
    const el = await show(Promise.resolve({ rows: [], limit: null }));
    expect(el.textContent).toContain("No size charts yet");
    expect(el.textContent).toContain("Measure twice, publish once.");
    expect(el.querySelector("s-table")).toBeNull();
  });

  const button = (el: Element, label: string) =>
    [...el.querySelectorAll("s-button")].find(
      (b) => b.textContent === label,
    ) as HTMLElement;

  it("starts a new chart from a template the picker shows, or blank", async () => {
    const el = await show(Promise.resolve({ rows: [], limit: null }));
    const dialog = () => el.querySelector("dialog");
    const go = () => [...el.querySelectorAll("dialog s-button")].at(-1)!;
    const card = (name: string) =>
      [...el.querySelectorAll<HTMLElement>(".tcard")].find((b) =>
        b.textContent?.startsWith(name),
      )!;
    const openers = [...el.querySelectorAll<HTMLElement>("s-button")].filter(
      (b) => b.textContent === "New chart",
    );
    // The page's primary action and the empty state's button.
    expect(openers).toHaveLength(2);
    for (const opener of openers) {
      await act(async () => opener.click());
      expect(dialog()?.open).toBe(true);
      expect(dialog()?.textContent).toContain("New chart: choose a template");
      expect(el.querySelectorAll(".tcard")).toHaveLength(11);
      expect(card("Tops").getAttribute("aria-pressed")).toBe("true");
      expect(card("Tops").textContent).toBe(
        "TopsSelectedMeasurementsBust, waist, hipsSize rowsXS to XLAlsoUS, UK, EU, AU sizes; 3 how-to-measure steps",
      );
      expect(go().textContent).toBe("Use Tops template");
      expect(go().getAttribute("href")).toBe("/app/charts/new?template=tops");
      await act(async () => card("Bras and swimwear").click());
      expect(card("Tops").getAttribute("aria-pressed")).toBe("false");
      expect(go().textContent).toBe("Use Bras and swimwear template");
      expect(go().getAttribute("href")).toBe(
        "/app/charts/new?template=bras_swimwear",
      );
      await act(async () => card("Blank chart").click());
      expect(go().textContent).toBe("Start blank chart");
      expect(go().getAttribute("href")).toBe("/app/charts/new");
      await act(async () => button(el, "Cancel").click());
      expect(dialog()).toBeNull();
    }
    // The X closes it too, and it opens again on Tops.
    await act(async () => openers[0].click());
    expect(card("Tops").getAttribute("aria-pressed")).toBe("true");
    await act(async () =>
      el.querySelector<HTMLElement>('dialog [aria-label="Close"]')!.click(),
    );
    expect(dialog()).toBeNull();
    // So does the dialog's own close, as Escape fires it.
    await act(async () => openers[0].click());
    await act(async () => dialog()!.dispatchEvent(new Event("close")));
    expect(dialog()).toBeNull();
  });

  it.each([
    [
      "Shopify failed",
      () => Promise.resolve({ error: { code: "shopify", message: "x" } }),
    ],
    ["the stream failed", () => Promise.reject(new Error("boom"))],
  ])(
    "shows the error state when %s, and Try again reloads",
    async (_, failed) => {
      const first = failed() as Promise<List>;
      first.catch(() => {}); // Await sees the rejection; this only marks it handled
      const el = await show(
        first,
        Promise.resolve({ rows: ROWS, limit: null }),
      );
      expect(el.querySelector("s-banner")?.getAttribute("heading")).toBe(
        "We couldn't load your size charts",
      );
      expect(el.querySelector("s-button[loading]")).toBeNull();
      await act(async () => button(el, "Try again").click());
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(el.querySelector("s-banner")).toBeNull();
      expect(el.querySelectorAll("s-table-row")).toHaveLength(3);
    },
  );

  it("tells staff without Products access so under the list's title, and Try again lists the charts", async () => {
    const el = await show(
      Promise.resolve({ error: { code: "access", message: "x" } }),
      Promise.resolve({ rows: ROWS, limit: null }),
    );
    expect(el.querySelector("s-page")?.getAttribute("heading")).toBe(
      "Size charts",
    );
    expect(el.querySelector("s-banner")?.getAttribute("heading")).toBe(
      "You need Products access",
    );
    expect(el.textContent).toContain(
      "Fitted can't show this page without it. Ask the store owner to add it to your account in Settings › Users.",
    );
    await act(async () => button(el, "Try again").click());
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(el.querySelector("s-banner")).toBeNull();
    expect(el.querySelectorAll("s-table-row")).toHaveLength(3);
  });

  it("names the status when only the status filter matches nothing", async () => {
    const el = await show(Promise.resolve({ rows: [ROWS[0]], limit: null }));
    await type(el, "s-select", "DRAFT");
    expect(el.textContent).toContain("No charts match “Draft”");
  });

  it("lists the charts, searches them and clears the search", async () => {
    const el = await show(Promise.resolve({ rows: ROWS, limit: null }));
    const text = () => el.textContent ?? "";
    expect(el.querySelectorAll("s-table-row")).toHaveLength(3);
    expect(text()).toContain("Women's topsTops");
    expect(text()).toContain("This chart has errors. Open it to fix them.");
    expect(text()).toContain("30+");
    expect(text()).toContain("Nov 14, 2026");
    expect(text()).toContain("3 charts");
    expect(el.querySelector("s-link")?.getAttribute("href")).toBe(
      "/app/charts/1",
    );
    expect(el.querySelector("s-banner")).toBeNull();

    await type(el, "s-search-field", "kids");
    expect(el.querySelectorAll("s-table-row")).toHaveLength(1);
    expect(text()).toContain("1 of 3 charts");

    await type(el, "s-search-field", "linen");
    expect(text()).toContain("No charts match “linen”");
    await act(async () => button(el, "Clear search").click());
    expect(el.querySelectorAll("s-table-row")).toHaveLength(3);

    await type(el, "s-select", "DRAFT");
    expect(el.querySelectorAll("s-table-row")).toHaveLength(1);
  });

  it("shows Free's limit with a link to change plan", async () => {
    const el = await show(
      Promise.resolve({ rows: ROWS, limit: { active: 3, plansUrl: PLANS } }),
    );
    const banner = el.querySelector("s-banner");
    expect(banner?.getAttribute("heading")).toBe(
      "Free plan: 3 of 3 Active charts",
    );
    expect(banner?.textContent).toContain(
      "Drafts don't count. To make a 4th Active, set one to Draft or move to Standard, $9 a month.",
    );
    const link = banner?.querySelector("s-link");
    expect(link?.getAttribute("href")).toBe(PLANS);
    expect(link?.getAttribute("target")).toBe("_top");
  });

  describe("delete", () => {
    const one = (n: number) => [
      ...ROWS,
      { ...row(4, "Belts", "DRAFT"), products: { count: n, atLeast: false } },
    ];
    const open = async (el: Element, name: string) => {
      const menu = el.querySelector(
        `s-menu[accessibilityLabel="Actions for ${name}"]`,
      ) as HTMLElement;
      const trigger = el.querySelector(
        `s-button[accessibilityLabel="Actions for ${name}"]`,
      );
      expect(trigger?.getAttribute("commandFor")).toBe(menu.id);
      const item = menu.querySelector("s-button") as HTMLElement;
      expect(item.getAttribute("commandFor")).toBe("delete-chart");
      expect(item.getAttribute("command")).toBe("--show");
      await act(async () => item.click());
      return el.querySelector("s-modal#delete-chart") as HTMLElement;
    };

    it.each([
      [
        "Women's tops",
        0,
        "It shows on 10 products. They'll show the next chart that matches them, or no size guide.",
      ],
      [
        "Shoes",
        0,
        "It shows on 30+ products. They'll show the next chart that matches them, or no size guide.",
      ],
      [
        "Belts",
        1,
        "It shows on 1 product. They'll show the next chart that matches them, or no size guide.",
      ],
      ["Belts", 0, "No products show it."],
    ])("names %s and how many products show it", async (name, n, copy) => {
      const el = await show(Promise.resolve({ rows: one(n), limit: null }));
      const modal = await open(el, name);
      expect(modal.getAttribute("heading")).toBe(`Delete ${name}?`);
      expect(modal.textContent).toContain(copy);
      expect(modal.querySelector("s-banner")).toBeNull();
      const cancel = button(modal, "Cancel");
      expect(cancel.getAttribute("command")).toBe("--hide");
      expect(cancel.getAttribute("commandFor")).toBe("delete-chart");
    });

    it("deletes the chart and reloads the list without it", async () => {
      answers = [{ ok: true }];
      const el = await show(
        Promise.resolve({ rows: ROWS, limit: null }),
        Promise.resolve({ rows: ROWS.slice(1), limit: null }),
      );
      const modal = await open(el, "Women's tops");
      const hide = vi.fn();
      Object.assign(modal, { hideOverlay: hide });
      await act(async () => button(modal, "Delete").click());
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(posted).toEqual(["gid://shopify/Metaobject/1"]);
      expect(hide).toHaveBeenCalledOnce();
      expect(el.querySelectorAll("s-table-row")).toHaveLength(2);
      expect(el.textContent).not.toContain("Women's tops");
    });

    it("keeps the confirmation open with the reason and Try again", async () => {
      answers = [
        { error: { code: "shopify", message: "Fitted didn't get an answer." } },
        { ok: true },
      ];
      const el = await show(Promise.resolve({ rows: ROWS, limit: null }));
      const modal = await open(el, "Women's tops");
      const hide = vi.fn();
      Object.assign(modal, { hideOverlay: hide });
      await act(async () => button(modal, "Delete").click());
      await act(() => new Promise((r) => setTimeout(r, 10)));
      const banner = modal.querySelector("s-banner");
      expect(banner?.getAttribute("tone")).toBe("critical");
      expect(banner?.getAttribute("heading")).toBe(
        "We couldn't delete this chart",
      );
      expect(banner?.textContent).toBe("Fitted didn't get an answer.");
      expect(hide).not.toHaveBeenCalled();

      await act(async () => button(modal, "Try again").click());
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(posted).toHaveLength(2);
      expect(hide).toHaveBeenCalledOnce();
    });

    it("says Shopify refused this staff member, and Try again asks once more", async () => {
      answers = [
        {
          error: {
            code: "access",
            message:
              "Ask the store owner to give your account delete access to Metaobjects in Settings › Users.",
          },
        },
        { ok: true },
      ];
      const el = await show(Promise.resolve({ rows: ROWS, limit: null }));
      const modal = await open(el, "Women's tops");
      Object.assign(modal, { hideOverlay: vi.fn() });
      await act(async () => button(modal, "Delete").click());
      await act(() => new Promise((r) => setTimeout(r, 10)));
      const banner = modal.querySelector("s-banner");
      expect(banner?.getAttribute("heading")).toBe(
        "Your account can't delete charts",
      );
      expect(banner?.textContent).toContain(
        "Shopify refused, so the chart is still in your store and on its products.",
      );
      expect(banner?.textContent).toContain(
        "Ask the store owner to give your account delete access to Metaobjects in Settings › Users.",
      );
      await act(async () => button(modal, "Try again").click());
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(posted).toHaveLength(2);
    });

    it("opens fresh after a failure, for another chart or the same one", async () => {
      answers = [{ error: { code: "shopify", message: "No answer." } }];
      const el = await show(Promise.resolve({ rows: ROWS, limit: null }));
      let modal = await open(el, "Women's tops");
      await act(async () => button(modal, "Delete").click());
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(modal.querySelector("s-banner")).not.toBeNull();
      for (const name of ["Women's tops", "Kids' outerwear"]) {
        modal = await open(el, name);
        expect(modal.querySelector("s-banner")).toBeNull();
        expect(button(modal, "Delete")).toBeDefined();
      }
    });

    it("shows Delete loading and Cancel disabled while it deletes", async () => {
      answers = [new Promise(() => {})];
      const el = await show(Promise.resolve({ rows: ROWS, limit: null }));
      const modal = await open(el, "Women's tops");
      expect(button(modal, "Cancel").hasAttribute("disabled")).toBe(false);
      await act(async () => button(modal, "Delete").click());
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(button(modal, "Delete").hasAttribute("loading")).toBe(true);
      expect(button(modal, "Cancel").hasAttribute("disabled")).toBe(true);
    });

    it("shows a refused id's message from the action", async () => {
      answers = [{ fieldErrors: { id: "Reload the page and try again." } }];
      const el = await show(Promise.resolve({ rows: ROWS, limit: null }));
      const modal = await open(el, "Kids' outerwear");
      await act(async () => button(modal, "Delete").click());
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(modal.querySelector("s-banner")?.textContent).toBe(
        "Reload the page and try again.",
      );
    });
  });

  describe("export", () => {
    const FILE = "fitted-charts-2026-11-19.csv";
    // The export's bytes: a UTF-8 BOM, then the CSV.
    const BYTES = [0xef, 0xbb, 0xbf, ...new TextEncoder().encode("Fitted,1\n")];
    const csv = () =>
      new Response(new Uint8Array(BYTES), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${FILE}"`,
        },
      });
    let fetched: string[];
    let saved: { blob: Blob; name: string }[];
    let answer: () => Promise<Response>;
    beforeEach(() => {
      fetched = [];
      saved = [];
      vi.stubGlobal("fetch", (url: string) => {
        fetched.push(url);
        return answer();
      });
      const blobs = new Map<string, Blob>();
      URL.createObjectURL = (b: Blob) => {
        blobs.set(`blob:${blobs.size}`, b);
        return `blob:${blobs.size - 1}`;
      };
      URL.revokeObjectURL = () => {};
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
        function (this: HTMLAnchorElement) {
          saved.push({ blob: blobs.get(this.href)!, name: this.download });
        },
      );
    });
    afterEach(() => vi.unstubAllGlobals());
    const exportCsv = async (el: Element, label = "Export CSV") => {
      await act(async () => button(el, label).click());
      await act(() => new Promise((r) => setTimeout(r, 10)));
    };

    it("offers Export CSV only over a list of charts", async () => {
      const loaded = await show(Promise.resolve({ rows: ROWS, limit: null }));
      expect(button(loaded, "Export CSV").slot).toBe("secondary-actions");
      for (const list of [
        new Promise<List>(() => {}),
        Promise.resolve({ rows: [], limit: null }),
        Promise.resolve({ error: { code: "shopify", message: "x" } }),
      ]) {
        const el = await show(list as Promise<List>);
        expect(button(el, "Export CSV")).toBeUndefined();
      }
    });

    it("downloads every chart's CSV, BOM included, and warns about spreadsheets", async () => {
      answer = async () => csv();
      const el = await show(Promise.resolve({ rows: ROWS, limit: null }));
      await exportCsv(el);
      expect(fetched).toEqual(["/app/export"]);
      expect(saved).toHaveLength(1);
      expect(saved[0].name).toBe(FILE);
      expect([...new Uint8Array(await saved[0].blob.arrayBuffer())]).toEqual(
        BYTES,
      );
      const banner = el.querySelector("s-banner");
      expect(banner?.getAttribute("tone")).toBe("info");
      expect(banner?.getAttribute("heading")).toBe(
        `Exported 3 charts to ${FILE}`,
      );
      expect(banner?.textContent).toBe(
        "It's in your downloads. If you save it from Excel or Google Sheets, check your sizes before importing it again, since they can turn 10-12 into a date or 00 into 0.",
      );
      expect(button(el, "Export CSV")).toBeDefined();
    });

    it("shows Exporting while the file builds, and ignores a second click", async () => {
      let finish: (r: Response) => void = () => {};
      answer = () => new Promise((r) => (finish = r));
      const el = await show(Promise.resolve({ rows: ROWS, limit: null }));
      const status = el.querySelector('[role="status"]');
      expect(status?.textContent).toBe("");
      // Two clicks before React renders again start one export.
      await act(async () => {
        button(el, "Export CSV").click();
        button(el, "Export CSV").click();
      });
      await act(() => new Promise((r) => setTimeout(r, 10)));
      const busy = button(el, "Exporting");
      expect(busy.hasAttribute("loading")).toBe(true);
      expect(status?.textContent).toBe("Exporting 3 charts to CSV");
      await exportCsv(el, "Exporting");
      expect(fetched).toHaveLength(1);
      await act(async () => finish(csv()));
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(saved).toHaveLength(1);
      expect(el.querySelector('[role="status"]')).toBe(status);
      expect(status?.textContent).toBe("");
    });

    it.each([
      [
        "Shopify failed (502)",
        async () =>
          Response.json(
            { error: { code: "shopify", message: "x" } },
            { status: 502 },
          ),
      ],
      ["the network failed", () => Promise.reject(new TypeError("offline"))],
      [
        "a page came back instead of the file",
        async () =>
          new Response("<html></html>", {
            headers: { "Content-Type": "text/html" },
          }),
      ],
    ])("saves nothing when %s, and Try again exports", async (_, failed) => {
      answer = failed;
      const el = await show(Promise.resolve({ rows: ROWS, limit: null }));
      await exportCsv(el);
      expect(saved).toHaveLength(0);
      const banner = el.querySelector("s-banner");
      expect(banner?.getAttribute("tone")).toBe("critical");
      expect(banner?.getAttribute("heading")).toBe("Charts didn't export");
      expect(banner?.querySelector("s-paragraph")?.textContent).toBe(
        "Shopify didn't respond, so no file was downloaded. Your charts haven't changed.",
      );

      answer = async () => csv();
      await exportCsv(banner!, "Try again");
      expect(saved).toHaveLength(1);
      expect(el.querySelector("s-banner")?.getAttribute("heading")).toBe(
        `Exported 3 charts to ${FILE}`,
      );
    });
  });
});

// Regression (#171): a plan the database couldn't give failed the list's load,
// so it showed its error state. The shell and the list on their real loaders
// and the real plan read.
describe("when the database can't give the plan", () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(() => act(() => root?.unmount()));

  it("lists the charts on Free under the plan banner, through Try again", async () => {
    const billing = await vi.importActual<
      typeof import("../models/billing.server")
    >("../models/billing.server");
    m.getPlan.mockImplementation(billing.getPlan);
    m.lastConfirmedPlan.mockImplementation(billing.lastConfirmedPlan);
    m.findUnique.mockRejectedValue(new Error("Can't reach database server"));
    m.chartPages.mockImplementation(() =>
      pages(
        [1, 2, 3].map((n) => stored(n, "ACTIVE", `2026-11-1${n}T10:00:00Z`)),
      ),
    );
    const Stub = createRoutesStub([
      {
        path: "/app",
        Component: shell.default,
        HydrateFallback: () => null,
        loader: (args) => shell.loader(args as LoaderFunctionArgs),
        action: (args) => shell.action(args as ActionFunctionArgs),
        shouldRevalidate: shell.shouldRevalidate,
        children: [
          {
            path: "charts",
            Component: SizeCharts,
            loader: (args) => loader(args as LoaderFunctionArgs),
          },
        ],
      },
    ]);
    const el = document.createElement("div");
    document.body.replaceChildren(el);
    root = createRoot(el);
    await act(async () =>
      root!.render(<Stub initialEntries={["/app/charts"]} />),
    );
    await act(() => new Promise((r) => setTimeout(r, 10)));
    const headings = () =>
      [...el.querySelectorAll("s-banner")]
        .map((b) => b.getAttribute("heading"))
        .sort();
    const shown = [
      "Couldn't check your plan",
      "Free plan: 3 of 3 Active charts",
    ];
    expect(headings()).toEqual(shown);
    expect(el.textContent).toContain(
      "Fitted's database didn't answer. Until it does, you keep Free and nothing is switched off.",
    );
    expect(el.querySelectorAll("s-table-row")).toHaveLength(3);

    const retry = el.querySelector(
      's-banner[heading="Couldn\'t check your plan"] s-button',
    ) as HTMLElement;
    const reads = m.getPlan.mock.calls.length;
    const listReads = m.lastConfirmedPlan.mock.calls.length;
    await act(async () => retry.click());
    await act(() => new Promise((r) => setTimeout(r, 10)));
    // The re-check, then the shell's check and the list's load again: the
    // list reads the last confirmed plan; the shell reads no date for the
    // database line.
    expect(m.getPlan.mock.calls.slice(reads)).toEqual([
      [SHOP, { recheck: true }],
      [SHOP],
    ]);
    expect(m.lastConfirmedPlan.mock.calls.slice(listReads)).toEqual([[SHOP]]);
    expect(headings()).toEqual(shown);
    expect(el.querySelectorAll("s-table-row")).toHaveLength(3);
  });
});

// What React Router does at entry.server.tsx's streamTimeout: whatever a
// loader streams that's still pending then is rejected, so its Await shows
// the error.
const STREAM_LIMIT = 5_000;
const streamed = async (loaded: Promise<object>) =>
  Object.fromEntries(
    Object.entries(await loaded).map(([key, value]) => [
      key,
      value instanceof Promise
        ? Promise.race([
            value,
            new Promise((_, reject) =>
              setTimeout(
                () => reject(new Error("Server Timeout")),
                STREAM_LIMIT,
              ),
            ),
          ])
        : value,
    ]),
  );

// Regression (#193): a plan check slower than the stream (a slow Partner API,
// or a welcome-link re-check waiting out the 10-second gap) held the list past
// it, so it showed its load error.
describe("when the plan check outlasts the stream", () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("lists the charts on the last confirmed plan, then on the plan the check settles on", async () => {
    // Only setTimeout: React schedules on setImmediate.
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
    m.chartPages.mockImplementation(() =>
      pages(
        [1, 2, 3].map((n) => stored(n, "ACTIVE", `2026-11-1${n}T10:00:00Z`)),
      ),
    );
    // Shopify answers after 6 seconds; the plan is cached from then on.
    const standard = { plan: "standard", yearly: false, checkFailed: false };
    m.getPlan.mockReturnValue(
      new Promise((resolve) =>
        setTimeout(() => {
          m.getPlan.mockResolvedValue(standard);
          m.lastConfirmedPlan.mockResolvedValue({
            ...standard,
            at: new Date(),
          });
          resolve(standard);
        }, 6_000),
      ),
    );
    // The shell's follow-up, through App Bridge's fetch.
    vi.stubGlobal("fetch", async (url: string) =>
      followUp.loader({
        request: new Request(new URL(url, "https://fitted.test")),
      } as LoaderFunctionArgs),
    );
    const Stub = createRoutesStub([
      {
        path: "/app",
        Component: shell.default,
        HydrateFallback: () => null,
        loader: (args) => streamed(shell.loader(args as LoaderFunctionArgs)),
        action: (args) => shell.action(args as ActionFunctionArgs),
        shouldRevalidate: shell.shouldRevalidate,
        children: [
          {
            path: "charts",
            Component: SizeCharts,
            loader: (args) => streamed(loader(args as LoaderFunctionArgs)),
          },
        ],
      },
    ]);
    const el = document.createElement("div");
    document.body.replaceChildren(el);
    root = createRoot(el);
    await act(async () =>
      root!.render(<Stub initialEntries={["/app/charts"]} />),
    );
    const headings = () =>
      [...el.querySelectorAll("s-banner")].map((b) =>
        b.getAttribute("heading"),
      );

    await act(() => vi.advanceTimersByTimeAsync(STREAM_LIMIT));
    expect(headings()).toEqual(["Free plan: 3 of 3 Active charts"]);
    expect(el.querySelectorAll("s-table-row")).toHaveLength(3);

    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(headings()).toEqual([]);
    expect(el.querySelectorAll("s-table-row")).toHaveLength(3);
  });
});
