import { describe, expect, it } from "vitest";
import { buyCost, costRemovedOnSell, drawerReward, priceAt, sellProceeds, settlePrice } from "./market";
import { canonicalLabel, validateLabel } from "./normalize";
import { RULES } from "./rules";

const YEN = 100;

describe("価格 p(q)", () => {
  it("初期 10円、1 株ごとに ±10円、上限 100円・下限 1円", () => {
    expect(RULES.priceStep).toBe(10 * YEN);
    expect(priceAt(0)).toBe(10 * YEN);
    expect(priceAt(1)).toBe(20 * YEN);
    expect(priceAt(8)).toBe(90 * YEN);
    expect(priceAt(9)).toBe(100 * YEN);
    expect(priceAt(500)).toBe(100 * YEN);
    expect(priceAt(-1)).toBe(1 * YEN);
    expect(priceAt(-50)).toBe(1 * YEN);
  });

  it("10円で 5 株購入すると 10+20+30+40+50 = 150円、購入後 60円。直後に 5 株売却で 150円", () => {
    expect(buyCost(0, 5)).toBe(150 * YEN);
    expect(priceAt(5)).toBe(60 * YEN);
    expect(sellProceeds(5, 5)).toBe(150 * YEN);
  });

  it("価格上限付近での往復売買は対称（利益が生じない）", () => {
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

  it("報酬は正の利益合計の 30%（負の利益は 0 として扱う）", () => {
    expect(drawerReward([1050 * YEN, 400 * YEN, 90 * YEN])).toBe(462 * YEN);
    expect(drawerReward([100 * YEN, -500 * YEN])).toBe(30 * YEN);
    expect(drawerReward([])).toBe(0);
    expect(drawerReward([333])).toBe(99); // 切捨て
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
