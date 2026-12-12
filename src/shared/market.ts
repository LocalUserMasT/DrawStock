// 4.1節：独立価格市場。内部の純発行株数 q から価格 p(q) を決める。
import { RULES } from "./rules";

/**
 * p(q) = max(1, base + 10q) 円（上限なし。minor 単位で返す）。
 * base は銘柄の初期株価：初期銘柄は RULES.initialPrice（20円）、新規上場は RULES.listedInitialPrice（50円）
 */
export function priceAt(q: number, base: number = RULES.initialPrice): number {
  const p = base + q * RULES.priceStep;
  return Math.max(RULES.priceMin, p);
}

/** 購入 k 株の費用 Σ[j=0..k−1] p(q+j) */
export function buyCost(q: number, k: number, base: number = RULES.initialPrice): number {
  let total = 0;
  for (let j = 0; j < k; j++) total += priceAt(q + j, base);
  return total;
}

/** 売却 k 株の受取額 Σ[j=1..k] p(q−j)。q−k < 0 は呼び出し側で禁止（空売りなし） */
export function sellProceeds(q: number, k: number, base: number = RULES.initialPrice): number {
  let total = 0;
  for (let j = 1; j <= k; j++) total += priceAt(q - j, base);
  return total;
}

/** 正解株の精算単価：1.5 × P_close（切捨て）。取引時の下限は適用しない */
export function settlePrice(closePrice: number): number {
  return Math.floor((closePrice * RULES.settleNumerator) / RULES.settleDenominator);
}

/** 描画順 turn（1 始まり）の描画担当が受け取る株数：4, 5, 6, … */
export function drawerRewardShares(turn: number): number {
  return RULES.rewardBaseShares + (turn - 1) * RULES.rewardSharesPerTurn;
}

/** 描画報酬 R = 正解株の終値 × 株数。正解なし（closePrice が null）なら 0 */
export function drawerReward(turn: number, closePrice: number | null): number {
  if (closePrice === null) return 0;
  return closePrice * drawerRewardShares(turn);
}

/** 平均取得原価方式で k 株売却したときに取り除く原価。全株売却なら残差ごと取り除く */
export function costRemovedOnSell(qty: number, cost: number, k: number): number {
  if (k >= qty) return cost;
  return Math.floor((cost * k) / qty);
}
