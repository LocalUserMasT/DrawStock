// 4.1節：独立価格市場。内部の純発行株数 q から価格 p(q) を決める。
import { RULES } from "./rules";

/** p(q) = min(100, max(1, 10 + 10q)) 円（変動幅は RULES.priceStep。minor 単位で返す） */
export function priceAt(q: number): number {
  const p = RULES.initialPrice + q * RULES.priceStep;
  return Math.min(RULES.priceMax, Math.max(RULES.priceMin, p));
}

/** 購入 k 株の費用 Σ[j=0..k−1] p(q+j) */
export function buyCost(q: number, k: number): number {
  let total = 0;
  for (let j = 0; j < k; j++) total += priceAt(q + j);
  return total;
}

/** 売却 k 株の受取額 Σ[j=1..k] p(q−j)。q−k < 0 は呼び出し側で禁止（空売りなし） */
export function sellProceeds(q: number, k: number): number {
  let total = 0;
  for (let j = 1; j <= k; j++) total += priceAt(q - j);
  return total;
}

/** 正解株の精算単価：1.5 × P_close（切捨て）。取引時の上限・下限は適用しない */
export function settlePrice(closePrice: number): number {
  return Math.floor((closePrice * RULES.settleNumerator) / RULES.settleDenominator);
}

/** 描画報酬 R = 0.3 × Σ max(0, G_i)（切捨て） */
export function drawerReward(gains: number[]): number {
  const sum = gains.reduce((s, g) => s + Math.max(0, g), 0);
  return Math.floor((sum * RULES.rewardNumerator) / RULES.rewardDenominator);
}

/** 平均取得原価方式で k 株売却したときに取り除く原価。全株売却なら残差ごと取り除く */
export function costRemovedOnSell(qty: number, cost: number, k: number): number {
  if (k >= qty) return cost;
  return Math.floor((cost * k) / qty);
}
