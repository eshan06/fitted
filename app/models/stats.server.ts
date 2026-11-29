// Home's size guide stats (ARCHITECTURE §12), from the shop's events in the
// app database. Chart ids come from shoppers' browsers, so Home counts only
// the shop's own charts, filtered here so made-up ids never reach Node.
import db from "../db.server";

const DAY = 86_400_000;

// The events didn't read. Its detail is only the database error's name: a
// database message can echo query values (§15).
export class StatsError extends Error {
  constructor(readonly detail: string) {
    super("Stats didn't load");
  }
}

/** Size guide opens per chart, for these chart ids, over the 30 days before now. */
// ponytail: scans the shop's last 30 days of events (600,000 at most, at the
// daily cap); an index on (shop, chartId, createdAt) if Home slows.
export async function opensByChart(
  shop: string,
  chartIds: string[],
  now = Date.now(),
) {
  try {
    const rows = await db.event.groupBy({
      by: ["chartId"],
      where: {
        shop,
        type: "open",
        chartId: { in: chartIds },
        createdAt: { gte: new Date(now - 30 * DAY) },
      },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.chartId, r._count._all]));
  } catch (err) {
    throw new StatsError(err instanceof Error ? err.name : "unknown");
  }
}
