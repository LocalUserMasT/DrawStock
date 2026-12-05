import { describe, expect, it } from "vitest";
import { computeAccount, rankBy } from "./pnl";

const YEN = 100;

describe("損益計算（4.7節）", () => {
  it("設計書の例：総資産 1,510円・含み損益 410円・ラウンド損益 +510円", () => {
    const acc = computeAccount(
      {
        cash: 450 * YEN,
        openingCash: 1000 * YEN,
        holdings: [
          { stockId: "smaho", qty: 10, cost: 250 * YEN },
          { stockId: "tv", qty: 5, cost: 200 * YEN },
          { stockId: "calc", qty: 10, cost: 200 * YEN },
        ],
        realizedByStock: { smaho: 105 * YEN },
        listingFees: 5 * YEN,
        drawerReward: 0,
      },
      { smaho: 65 * YEN, tv: 22 * YEN, calc: 30 * YEN },
    );
    expect(acc.holdingsValue).toBe(1060 * YEN);
    expect(acc.unrealized).toBe(410 * YEN);
    expect(acc.realized).toBe(105 * YEN);
    expect(acc.totalAssets).toBe(1510 * YEN);
    expect(acc.roundPnl).toBe(510 * YEN);
    expect(acc.roundPnl).toBe(acc.realized + acc.unrealized - acc.listingFees + acc.drawerReward);
    expect(acc.cumulativePnl).toBe(510 * YEN);
    expect(acc.cumulativeRate).toBeCloseTo(51);
  });

  it("売却済み銘柄も行として残る（保有 0・平均単価なし）", () => {
    const acc = computeAccount(
      { cash: 1000, openingCash: 1000, holdings: [], realizedByStock: { a: 300 }, listingFees: 0, drawerReward: 0 },
      { a: 1500 },
    );
    expect(acc.rows).toEqual([{ stockId: "a", qty: 0, cost: 0, avgCost: null, price: 1500, value: 0, realized: 300, unrealized: 0 }]);
  });

  it("同額は同順位", () => {
    expect(rankBy([5, 9, 5, 1], (x) => x).map((r) => r.rank)).toEqual([1, 2, 2, 4]);
  });
});
