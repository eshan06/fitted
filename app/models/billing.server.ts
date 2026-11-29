import db from "../db.server";
import { unauthenticated } from "../shopify.server";

// Plans and gating, ARCHITECTURE §8. The plan comes from Shopify App Pricing
// through the Partner API, is cached on the Shop row, and is copied to the
// `$app.plan` shop metafield for the storefront after every confirmed read.

const PLANS = ["free", "standard", "pro"] as const;
export type Plan = (typeof PLANS)[number];
/**
 * `yearly`: billed yearly, from the read that confirmed `plan`; null when no
 * read said, so a price is never guessed.
 * `checkFailed`: the plan couldn't be confirmed, so `plan` is the last confirmed one (Free if none).
 * `databaseFailed`: Fitted's own database failed the check, not Shopify.
 */
export type PlanState = {
  plan: Plan;
  yearly: boolean | null;
  checkFailed: boolean;
  databaseFailed?: true;
};

// Gates block new actions only: nothing already live is taken down after a downgrade.
export const FREE_ACTIVE_CHARTS = 3;
/** `activeCharts`: how many charts are Active now, not counting the one being published. */
export const canPublishChart = (plan: Plan, activeCharts: number) =>
  plan !== "free" || activeCharts < FREE_ACTIVE_CHARTS;
const FREE_RULE_FIELDS = ["all", "product", "collection"];
/** `field`: a display rule condition's field (§6). */
export const canUseRuleField = (plan: Plan, field: string) =>
  plan !== "free" || FREE_RULE_FIELDS.includes(field);
export const canShowFitFinder = (plan: Plan) => plan === "pro";
export const canUseTranslationTools = (plan: Plan) => plan === "pro";
export const canShowFitFinderStats = (plan: Plan) => plan === "pro";

const FRESH_MS = 5 * 60_000; // a confirmed plan is re-checked after this
const GAP_MS = 10_000; // between the starts of one shop's checks, failed or not
// Every shop waits this long after a 429: the Partner API's limit is shared.
// ponytail: a fixed pause with no jitter; spread the retries if many shops 429 together.
const BACKOFF_MS = 2_000;
const TIMEOUT_MS = 5_000; // per call to Shopify; a check joined by every load must not hang
const PARTNER_API_VERSION = "2026-07";

type Check = {
  startedAt: number;
  done: boolean;
  failed: boolean;
  result: Promise<PlanState>;
};
// One app instance (§17), so the throttle lives in memory.
// ponytail: one entry per shop that ever opened Fitted; prune old entries if that reaches the millions.
const lastCheck = new Map<string, Check>();
let backoffUntil = 0;
// Each shop's last confirmed plan as last read or checked, for when the
// database can't be read. ponytail: one entry per shop, as lastCheck.
const known = new Map<string, Omit<PlanState, "checkFailed">>();

/**
 * The shop's plan for gating. `shop` must come from an authenticated session.
 * `recheck` (the welcome link's `plan_handle`) skips the cache; inside the gap
 * after the shop's last check it waits for the gap, never skipping the check.
 * Never rejects: a plan it can't read or check comes back with `checkFailed`.
 */
export async function getPlan(
  shop: string,
  { recheck = false } = {},
): Promise<PlanState> {
  const read = recheck
    ? null
    : await readRow(shop).catch((error: unknown) => ({ error }));
  // A failed read is a failed check, so no screen errors over it.
  if (read && "error" in read)
    return unconfirmed(shop, read.error, { database: true });
  const row = read;
  // No await from here on, so two calls can't both start a check.
  const last = lastCheck.get(shop);
  // Join a check in flight. A re-check joins only one that hasn't started, so its read comes after the request.
  if (last && !last.done && (!recheck || last.startedAt === Infinity))
    return last.result;
  // A failed check, such as a welcome link's, leaves the cached plan in doubt until one succeeds.
  const fresh =
    row?.planCheckedAt && Date.now() - row.planCheckedAt.getTime() < FRESH_MS;
  if (fresh && !last?.failed)
    return {
      plan: toPlan(row.plan),
      yearly: row.planYearly,
      checkFailed: false,
    };
  if (!recheck && last && Date.now() - last.startedAt < GAP_MS)
    return last.result;

  const next = { startedAt: Infinity, done: false, failed: false } as Check;
  next.result = (async () => {
    if (last) {
      await last.result; // one check per shop at a time, so an older read never lands last
      const gap = last.startedAt + GAP_MS - Date.now();
      if (gap > 0) await sleep(gap);
    }
    next.startedAt = Date.now();
    try {
      const state = await check(shop);
      next.failed = state.checkFailed;
      return state;
    } finally {
      next.done = true;
    }
  })();
  lastCheck.set(shop, next);
  return next.result;
}

/**
 * The shop's last confirmed plan and when, Free and null if never, without
 * waiting on a check: what a screen loads with, and the plan-check banner's
 * date. Never rejects: without the database, the plan last read or confirmed.
 */
export async function lastConfirmedPlan(
  shop: string,
): Promise<Omit<PlanState, "checkFailed"> & { at: Date | null }> {
  try {
    const row = await readRow(shop);
    const at = row?.planCheckedAt ?? null;
    return { plan: toPlan(row?.plan), yearly: row?.planYearly ?? null, at };
  } catch (error) {
    const { plan, yearly } = unconfirmed(shop, error, {
      msg: "Plan read failed",
    });
    return { plan, yearly, at: null };
  }
}

/**
 * For app/uninstalled: the shop starts over on Free, unconfirmed and not on the
 * store, so a reinstall checks at once and writes `$app.plan` again, and reads
 * as Free, not the plan from before the uninstall, if that check fails.
 */
export async function resetCachedPlan(shop: string) {
  await db.shop.updateMany({
    where: { shop },
    data: {
      plan: "free",
      planYearly: null,
      planCheckedAt: null,
      planOnStore: null,
    },
  });
  known.delete(shop); // after the reset, so no read from before it lands later
}

// The cached plan, also kept in `known` unless that changed during the read:
// a check or an uninstall that wrote meanwhile is newer than this read.
async function readRow(shop: string) {
  const before = known.get(shop);
  const row = await db.shop.findUnique({ where: { shop } });
  if (row && known.get(shop) === before)
    known.set(shop, { plan: toPlan(row.plan), yearly: row.planYearly });
  return row;
}

// The last confirmed plan stands, Free if none. The store only ever gets a
// confirmed plan, and the next check repeats a write this one didn't record.
// `database`: Fitted's database failed, not Shopify, and the banner says so.
function unconfirmed(
  shop: string,
  error: unknown,
  { database = false, msg = "Plan check failed" } = {},
): PlanState {
  console.log(
    JSON.stringify({
      level: "error",
      msg,
      shop,
      route: "billing",
      error: String(error),
    }),
  );
  return {
    plan: "free",
    yearly: null,
    ...known.get(shop),
    checkFailed: true,
    ...(database && { databaseFailed: true }),
  };
}

async function check(shop: string): Promise<PlanState> {
  // Whose call failed: Fitted's database before and after Shopify's part.
  // The offline session's load counts as Shopify's: it can refresh the token.
  let database = true;
  try {
    const row = await readRow(shop);
    database = false;
    // The offline session: a staff member's own access may not allow the metafield write.
    const { admin } = await unauthenticated.admin(shop);
    const shopId = await readShopId(admin);
    const { plan, yearly } = await fetchPlan(shopId);
    if (yearly === null)
      console.log(
        JSON.stringify({
          level: "warn",
          msg: "Partner API gave no known billing period",
          shop,
          route: "billing",
        }),
      );
    if (plan !== row?.planOnStore) await writeStorePlan(admin, shopId, plan);
    database = true;
    const data = {
      plan,
      planYearly: yearly,
      planCheckedAt: new Date(),
      planOnStore: plan,
    };
    await db.shop.upsert({
      where: { shop },
      create: { shop, ...data },
      update: data,
    });
    known.set(shop, { plan, yearly });
    return { plan, yearly, checkFailed: false };
  } catch (error) {
    return unconfirmed(shop, error, { database });
  }
}

type Admin = Awaited<ReturnType<typeof unauthenticated.admin>>["admin"];

async function readShopId(admin: Admin): Promise<string> {
  const response = await admin.graphql(
    `#graphql
    query ShopId {
      shop {
        id
      }
    }`,
    { signal: AbortSignal.timeout(TIMEOUT_MS) },
  );
  const body = await response.json();
  const id = body.data?.shop?.id;
  if (typeof id !== "string") throw new Error("Admin API returned no shop id");
  return id;
}

const ACTIVE_SUBSCRIPTION = `query ActiveSubscription($appId: ID!, $shopId: ID!) {
  activeSubscription(appId: $appId, shopId: $shopId) {
    billingPeriod
    items {
      handle
    }
  }
}`;

async function fetchPlan(
  shopId: string,
): Promise<{ plan: Plan; yearly: boolean | null }> {
  const org = process.env.SHOPIFY_PARTNER_ORG_ID;
  const token = process.env.SHOPIFY_PARTNER_API_ACCESS_TOKEN;
  const appId = process.env.SHOPIFY_APP_GID;
  if (!org || !token || !appId)
    throw new Error("The Partner API env vars aren't set");
  // Every check waits out a 429's pause, even one that started before the 429.
  while (Date.now() < backoffUntil) await sleep(backoffUntil - Date.now());
  const response = await fetch(
    `https://partners.shopify.com/${org}/api/${PARTNER_API_VERSION}/graphql.json`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": token,
      },
      body: JSON.stringify({
        query: ACTIVE_SUBSCRIPTION,
        variables: { appId, shopId },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  ).catch((error) => {
    // Never log its message: it can quote a header value, and the token is one.
    throw new Error(
      `Partner API request failed: ${error?.cause?.code ?? error?.name}`,
    );
  });
  const body = await response.json().catch(() => null);
  const errors = body?.errors;
  if (
    response.status === 429 ||
    (Array.isArray(errors) &&
      errors.some(
        (e: { extensions?: { code?: string } }) =>
          e?.extensions?.code === "429",
      ))
  ) {
    backoffUntil = Date.now() + BACKOFF_MS;
    throw new Error("Partner API throttled the plan check");
  }
  if (!response.ok || errors)
    throw new Error(
      `Partner API returned ${response.status}: ${JSON.stringify(errors ?? null)}`,
    );
  const subscription = body?.data?.activeSubscription;
  if (subscription === null) return { plan: "free", yearly: false }; // no subscription
  if (!Array.isArray(subscription?.items))
    throw new Error("Partner API returned no subscription items");
  const handles = subscription.items.map(
    (item: { handle?: unknown }) => item?.handle,
  );
  // Never null in the schema. Only Home's price needs it, so an unknown one
  // still confirms the plan, and Home states no price rather than guess.
  const period = subscription.billingPeriod;
  const yearly =
    period === "ANNUAL" ? true : period === "EVERY_30_DAYS" ? false : null;
  // A missing or unknown handle is Free.
  if (handles.includes("pro")) return { plan: "pro", yearly };
  if (handles.includes("standard")) return { plan: "standard", yearly };
  return { plan: "free", yearly };
}

async function writeStorePlan(admin: Admin, shopId: string, plan: Plan) {
  const response = await admin.graphql(
    `#graphql
    mutation SetStorePlan($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        userErrors {
          field
          message
        }
      }
    }`,
    {
      variables: {
        metafields: [
          {
            ownerId: shopId,
            namespace: "$app",
            key: "plan",
            type: "single_line_text_field",
            value: plan,
          },
        ],
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  const body = await response.json();
  const userErrors = body.data?.metafieldsSet?.userErrors;
  if (!Array.isArray(userErrors) || userErrors.length)
    throw new Error(`metafieldsSet failed: ${JSON.stringify(userErrors)}`);
}

const toPlan = (value: unknown): Plan =>
  PLANS.includes(value as Plan) ? (value as Plan) : "free";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
