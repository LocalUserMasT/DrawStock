import { describe, expect, it } from "vitest";
import {
  allocateProportional,
  dobonPenalty,
  dobonReason,
  dobonRedistribution,
  progressiveTax,
  settleUnit,
  taxRedistribution,
} from "./settlement";

const YEN = 100;
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

describe("株式精算（2章）", () => {
  it("正解は 1.5 倍、不正解・後発同義語・ドボンは 1.0 倍", () => {
    expect(settleUnit(200 * YEN, "correct")).toBe(300 * YEN);
    expect(settleUnit(150 * YEN, "incorrect")).toBe(150 * YEN);
    expect(settleUnit(100 * YEN, "synonym")).toBe(100 * YEN);
    expect(settleUnit(160 * YEN, "dobon")).toBe(160 * YEN);
  });

  it("仕様書 2.4 の例：精算額合計 2,790円、現金 500円なら 3,290円", () => {
    const lines = [
      5 * settleUnit(200 * YEN, "correct"),
      3 * settleUnit(150 * YEN, "incorrect"),
      2 * settleUnit(100 * YEN, "incorrect"),
      4 * settleUnit(160 * YEN, "dobon"),
    ];
    expect(sum(lines)).toBe(2790 * YEN);
    expect(500 * YEN + sum(lines)).toBe(3290 * YEN);
  });
});

describe("比例配分", () => {
  it("合計が必ず一致し、剰余が同じなら先の人を優先（決定的）", () => {
    expect(allocateProportional(10, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(allocateProportional(100, [1, 2])).toEqual([33, 67]);
    for (const [t, w] of [
      [12345, [7, 0, 13, 999]],
      [1, [5, 5]],
      [999999, [1, 1, 1, 1, 1, 1]],
    ] as [number, number[]][]) {
      const out = allocateProportional(t, w);
      expect(sum(out)).toBe(t);
      w.forEach((x, i) => x === 0 && expect(out[i]).toBe(0));
    }
  });

  it("重みの合計が 0 なら配分しない（ゼロ除算なし）", () => {
    expect(allocateProportional(500, [0, 0])).toEqual([0, 0]);
    expect(allocateProportional(0, [1, 2])).toEqual([0, 0]);
  });
});

describe("ドボン（3章）", () => {
  it("上場者は保有数に関係なく対象、上場者以外は最大同時保有 10 株以上で対象、重複しても 1 回", () => {
    expect(dobonReason(true, 0)).toBe("listed");
    expect(dobonReason(false, 9)).toBeNull();
    expect(dobonReason(false, 10)).toBe("held");
    expect(dobonReason(true, 12)).toBe("listed_and_held");
  });

  it("ペナルティは精算後資産の 8%", () => {
    expect([1000, 3000, 5000, 10000, 20000].map((y) => dobonPenalty(y * YEN) / YEN)).toEqual([80, 240, 400, 800, 1600]);
    expect(dobonPenalty(0)).toBe(0);
  });

  it("仕様書 3.6 の例：A 800円徴収 → B 218.18円・C 581.82円、合計は不変", () => {
    const out = dobonRedistribution([
      { asset: 10000 * YEN, reason: "held" },
      { asset: 3000 * YEN, reason: null },
      { asset: 500 * YEN, reason: null },
    ]);
    expect(out.penalties).toEqual([800 * YEN, 0, 0]);
    expect(out.bonuses).toEqual([0, 21818, 58182]);
    expect(out.average).toBe(4500 * YEN);
    expect(out.collected).toBe(800 * YEN);
    expect(out.distributed).toBe(800 * YEN);
  });

  it("平均以上・ペナルティ対象者には配分しない。複数対象者も合算、0円の人にも配分", () => {
    const out = dobonRedistribution([
      { asset: 5000 * YEN, reason: "listed" },
      { asset: 1000 * YEN, reason: "held" }, // 平均未満でも対象者なので配分なし
      { asset: 3000 * YEN, reason: null }, // 平均以上
      { asset: 0, reason: null },
    ]);
    expect(out.penalties).toEqual([400 * YEN, 80 * YEN, 0, 0]);
    expect(out.bonuses).toEqual([0, 0, 0, 480 * YEN]);
  });

  it("配分対象者がいなければシステムが回収（ペナルティは取り消さない）", () => {
    const out = dobonRedistribution([
      { asset: 1000 * YEN, reason: "listed" },
      { asset: 1000 * YEN, reason: null },
    ]);
    expect(out.penalties).toEqual([80 * YEN, 0]);
    expect(out.bonuses).toEqual([0, 0]);
    expect(out.distributed).toBe(0);
  });
});

describe("累進課税（4章）", () => {
  it("仕様書 4.3 の表と境界値", () => {
    const table: [number, number][] = [
      [500, 0],
      [1000, 0],
      [1001, 0.05],
      [2000, 50],
      [4000, 150],
      [4001, 150.1],
      [5000, 250],
      [7000, 450],
      [7001, 450.15],
      [10000, 900],
      [20000, 2400],
    ];
    for (const [asset, tax] of table) expect(progressiveTax(asset * YEN)).toBe(Math.round(tax * YEN));
  });

  it("仕様書 4.5 の例：B 169.35円・C 880.65円、合計 14,500円は不変", () => {
    const assets = [10000 * YEN, 4000 * YEN, 500 * YEN];
    const out = taxRedistribution(assets);
    expect(out.taxes).toEqual([900 * YEN, 150 * YEN, 0]);
    expect(out.bonuses).toEqual([0, 16935, 88065]);
    expect(out.collected).toBe(1050 * YEN);
    const after = assets.map((a, i) => a - out.taxes[i] + out.bonuses[i]);
    expect(after).toEqual([9100 * YEN, 401935, 138065]);
    expect(sum(after)).toBe(sum(assets));
  });

  it("課税対象でも平均未満なら配分を受ける", () => {
    const assets = [20000 * YEN, 3000 * YEN, 2000 * YEN];
    const out = taxRedistribution(assets);
    expect(out.taxes[1]).toBeGreaterThan(0);
    expect(out.bonuses[1]).toBeGreaterThan(0);
    expect(out.bonuses[0]).toBe(0);
  });

  it("全員同額・全員 0円なら課税しない（ゼロ除算なし）", () => {
    expect(taxRedistribution([5000 * YEN, 5000 * YEN])).toMatchObject({ collected: 0, taxes: [0, 0], bonuses: [0, 0] });
    expect(taxRedistribution([0, 0, 0])).toMatchObject({ collected: 0, taxes: [0, 0, 0], bonuses: [0, 0, 0] });
  });

  it("徴収予定総額が不足額合計を超えるときは同じ割合で縮小し、資産合計は不変", () => {
    // 平均 7,450円。不足額合計は 450 + 350 + 50 = 850円、徴収予定は 450 + 465 + 510 + 645 = 2,070円
    const assets = [7000 * YEN, 7100 * YEN, 7400 * YEN, 8300 * YEN];
    const out = taxRedistribution(assets);
    expect(out.plannedTotal).toBe(2070 * YEN);
    expect(out.collected).toBe(850 * YEN);
    out.taxes.forEach((t, i) => expect(t).toBeLessThanOrEqual(out.planned[i]));
    expect(sum(out.taxes)).toBe(sum(out.bonuses));
    const after = assets.map((a, i) => a - out.taxes[i] + out.bonuses[i]);
    expect(sum(after)).toBe(sum(assets));
    after.forEach((a) => expect(a).toBeGreaterThanOrEqual(0));
  });

  it("0円のプレイヤーも配分対象", () => {
    const out = taxRedistribution([9000 * YEN, 0]);
    expect(out.bonuses[1]).toBe(out.collected);
    expect(out.collected).toBeGreaterThan(0);
  });
});
