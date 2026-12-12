import { describe, expect, it } from "vitest";
import { buyCost, costRemovedOnSell, drawerReward, drawerRewardShares, priceAt, sellProceeds, settlePrice } from "./market";
import { canonicalLabel, validateLabel } from "./normalize";
import { RULES } from "./rules";

const YEN = 100;

describe("価格 p(q)", () => {
  it("初期 20円、1 株ごとに ±10円、上限なし・下限 1円", () => {
    expect(RULES.initialPrice).toBe(20 * YEN);
    expect(RULES.priceStep).toBe(10 * YEN);
    expect(priceAt(0)).toBe(20 * YEN);
    expect(priceAt(1)).toBe(30 * YEN);
    expect(priceAt(8)).toBe(100 * YEN);
    expect(priceAt(9)).toBe(110 * YEN);
    expect(priceAt(500)).toBe(5020 * YEN);
    expect(priceAt(-1)).toBe(10 * YEN);
    expect(priceAt(-2)).toBe(1 * YEN);
    expect(priceAt(-50)).toBe(1 * YEN);
  });

  it("20円で 5 株購入すると 20+30+40+50+60 = 200円、購入後 70円。直後に 5 株売却で 200円", () => {
    expect(buyCost(0, 5)).toBe(200 * YEN);
    expect(priceAt(5)).toBe(70 * YEN);
    expect(sellProceeds(5, 5)).toBe(200 * YEN);
  });

  it("高値域でも往復売買は対称（利益が生じない）", () => {
    for (const q of [0, 5, 8, 9, 15, 120]) {
      for (let k = 1; k <= 10; k++) {
        expect(sellProceeds(q + k, k)).toBe(buyCost(q, k));
      }
    }
  });
});

describe("精算・報酬", () => {
  it("正解株は閉鎖時株価の 1.5 倍", () => {
    expect(settlePrice(80 * YEN)).toBe(120 * YEN);
    expect(settlePrice(11 * YEN)).toBe(1650);
  });

  it("設計書の例：平均 15円で 10 株、閉鎖 80円なら利益 1,050円", () => {
    expect(10 * settlePrice(80 * YEN) - 150 * YEN).toBe(1050 * YEN);
  });

  it("報酬は正解株の終値 × 株数（1 人目 4 株分、以降 1 人ごとに +1 株分）、正解なしは 0", () => {
    expect([1, 2, 3, 6].map(drawerRewardShares)).toEqual([4, 5, 6, 9]);
    expect(drawerReward(1, 80 * YEN)).toBe(320 * YEN);
    expect(drawerReward(3, 80 * YEN)).toBe(480 * YEN);
    expect(drawerReward(2, null)).toBe(0);
  });

  it("平均取得原価：一部売却は比例配分、最終売却で残差を処理", () => {
    expect(costRemovedOnSell(3, 1000, 1)).toBe(333);
    expect(costRemovedOnSell(2, 667, 1)).toBe(333);
    expect(costRemovedOnSell(1, 334, 1)).toBe(334);
  });
});

describe("表記ゆれの正規化", () => {
  it("ネコ／ねこ／ﾈｺ は同一、猫は別", () => {
    expect(canonicalLabel("ネコ")).toBe("ねこ");
    expect(canonicalLabel("ねこ")).toBe("ねこ");
    expect(canonicalLabel("ﾈｺ")).toBe("ねこ");
    expect(canonicalLabel("猫")).not.toBe("ねこ");
  });

  it("空白差・全角英字・大文字を吸収、スマホとスマートフォンは別", () => {
    expect(canonicalLabel(" Ｉ Phone ")).toBe(canonicalLabel("iphone"));
    expect(canonicalLabel("スマホ")).not.toBe(canonicalLabel("スマートフォン"));
  });

  it("空文字・長すぎる入力・制御文字を拒否", () => {
    expect(validateLabel("   ", 20)).toBe("EMPTY");
    expect(validateLabel("あ".repeat(21), 20)).toBe("TOO_LONG");
    expect(validateLabel("ね\u0000こ", 20)).toBe("INVALID_CHARS");
    expect(validateLabel(123, 20)).toBe("INVALID_CHARS");
    expect(validateLabel("<b>ねこ</b>", 20)).toBeNull(); // 文字列として描画するので受理
  });
});
