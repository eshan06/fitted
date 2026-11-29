import { describe, expect, it, vi } from "vitest";

const groupBy = vi.hoisted(() => vi.fn());
vi.mock("../db.server", () => ({ default: { event: { groupBy } } }));
const { opensByChart, StatsError } = await import("./stats.server");

// The query itself runs on Postgres in app/db.server.test.ts.
describe("opensByChart", () => {
  it("reads only the shop's opens from the 30 days before now", async () => {
    groupBy.mockResolvedValue([
      { chartId: "gid://shopify/Metaobject/1301", _count: { _all: 3 } },
    ]);
    const now = Date.parse("2026-11-28T12:00:00Z");
    expect(await opensByChart("fitted-dev.myshopify.com", now)).toEqual(
      new Map([["gid://shopify/Metaobject/1301", 3]]),
    );
    expect(groupBy).toHaveBeenCalledWith({
      by: ["chartId"],
      where: {
        shop: "fitted-dev.myshopify.com",
        type: "open",
        createdAt: { gte: new Date("2026-10-29T12:00:00Z") },
      },
      _count: { _all: true },
    });
  });

  it("fails with only the database error's name, which can't echo query values (§15)", async () => {
    class PrismaClientKnownRequestError extends Error {
      name = "PrismaClientKnownRequestError";
    }
    groupBy.mockRejectedValue(
      new PrismaClientKnownRequestError("shop = fitted-dev.myshopify.com"),
    );
    const err = await opensByChart("fitted-dev.myshopify.com").catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(StatsError);
    expect(err).toMatchObject({
      message: "Stats didn't load",
      detail: "PrismaClientKnownRequestError",
    });
  });
});
