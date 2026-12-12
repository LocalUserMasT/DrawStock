// 株式精算・ドボン・累進課税の計算（純粋関数）。
// 金額はすべて minor 単位（1円 = 100）の整数。徴収総額と配分総額は端数まで一致させる。
import { settlePrice } from "./market";
import type { StockKind } from "./protocol";
import { RULES } from "./rules";

export type { StockKind };

// ======================= 株式精算 =======================

/** 精算単価：正解は閉鎖時株価 × 1.5（切捨て）、それ以外は × 1.0 */
export function settleUnit(closePrice: number, kind: StockKind): number {
  if (kind === "correct") return settlePrice(closePrice);
  return Math.floor((closePrice * RULES.incorrectSettleNumerator) / RULES.incorrectSettleDenominator);
}

// ======================= 比例配分 =======================

/**
 * total を weights に比例して整数で配分する（最大剰余法）。
 * 合計は必ず total と一致する。剰余が同じなら添字の小さい方を優先（決定的）。
 * weights の合計が 0 なら全員 0。
 */
export function allocateProportional(total: number, weights: number[]): number[] {
  const W = weights.reduce((s, w) => s + w, 0);
  if (total <= 0 || W <= 0) return weights.map(() => 0);
  const T = BigInt(total);
  const WB = BigInt(W);
  const base = weights.map((w) => (T * BigInt(w)) / WB);
  const rem = weights.map((w, i) => ({ i, r: (T * BigInt(w)) % WB }));
  let left = total - base.reduce((s, b) => s + Number(b), 0);
  rem.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  const out = base.map(Number);
  for (const { i } of rem) {
    if (left <= 0) break;
    if (weights[i] <= 0) continue;
    out[i]++;
    left--;
  }
  return out;
}

/**
 * 平均資産からの不足額 × n（整数で扱うため n 倍する）。
 * 不足額 = max(0, 平均 − 資産) なので、n 倍すると max(0, 合計 − n × 資産)。
 */
export function scaledShortfalls(assets: number[]): number[] {
  const n = assets.length;
  const sum = assets.reduce((s, a) => s + a, 0);
  return assets.map((a) => Math.max(0, sum - n * a));
}

// ======================= ドボン =======================

export type DobonReason = "listed" | "held" | "listed_and_held";

export interface DobonInput {
  /** 通常精算後・描画報酬付与前の資産 */
  asset: number;
  reason: DobonReason | null;
}

export interface DobonOutcome {
  penalties: number[];
  bonuses: number[];
  /** 平均資産（表示用。minor 単位、小数あり） */
  average: number;
  collected: number;
  /** 配分総額。配分対象者がいなければ 0（システムが回収） */
  distributed: number;
}

/** ドボンペナルティ額：精算後資産の 8%（切捨て）。資産がマイナスになることはない */
export function dobonPenalty(asset: number): number {
  return Math.floor((Math.max(0, asset) * RULES.dobonPenaltyPercent) / 100);
}

/** ペナルティ対象の理由。上場者または最大同時保有 10 株以上。両方でも 1 回だけ */
export function dobonReason(isLister: boolean, maxHeld: number): DobonReason | null {
  const held = maxHeld >= RULES.dobonShareThreshold;
  if (isLister && held) return "listed_and_held";
  if (isLister) return "listed";
  if (held) return "held";
  return null;
}

/**
 * ドボンペナルティの徴収と再分配（3.5節）。
 * 配分対象：平均資産未満 かつ 今回のペナルティ対象外。不足額に比例して配分。
 */
export function dobonRedistribution(players: DobonInput[]): DobonOutcome {
  const assets = players.map((p) => p.asset);
  const n = players.length;
  const penalties = players.map((p) => (p.reason ? dobonPenalty(p.asset) : 0));
  const collected = penalties.reduce((s, x) => s + x, 0);
  const shortfalls = scaledShortfalls(assets).map((d, i) => (players[i].reason ? 0 : d));
  const bonuses = allocateProportional(collected, shortfalls);
  const distributed = bonuses.reduce((s, x) => s + x, 0);
  return {
    penalties,
    bonuses,
    average: n ? assets.reduce((s, a) => s + a, 0) / n : 0,
    collected,
    distributed,
  };
}

// ======================= 累進課税 =======================

/** 課税予定額：各金額帯の部分に税率を掛けた合計（切捨て） */
export function progressiveTax(asset: number): number {
  let scaled = 0; // 100 倍した税額
  for (const b of RULES.taxBrackets) {
    const part = Math.max(0, Math.min(asset, b.to) - b.from);
    scaled += part * b.percent;
  }
  return Math.floor(scaled / 100);
}

export interface TaxOutcome {
  planned: number[];
  taxes: number[];
  bonuses: number[];
  average: number;
  plannedTotal: number;
  collected: number;
}

/**
 * 累進課税と不足額比例の再分配（4.4節）。全員同一の課税前スナップショットで計算する。
 * 実際の徴収総額 = min(徴収予定総額, 不足額合計)。不足する場合は各税額を同じ割合で縮小する。
 * 徴収総額 = 配分総額なので、前後で資産合計は変わらない。
 */
export function taxRedistribution(assets: number[]): TaxOutcome {
  const n = assets.length;
  const planned = assets.map(progressiveTax);
  const plannedTotal = planned.reduce((s, x) => s + x, 0);
  const scaled = scaledShortfalls(assets);
  // 不足額合計（実額）= Σ scaled / n。端数は切捨てて徴収しすぎないようにする
  const shortfallTotal = n ? Math.floor(scaled.reduce((s, x) => s + x, 0) / n) : 0;
  const collected = Math.min(plannedTotal, shortfallTotal);
  const taxes = collected === plannedTotal ? planned : allocateProportional(collected, planned);
  const bonuses = allocateProportional(collected, scaled);
  return {
    planned,
    taxes,
    bonuses,
    average: n ? assets.reduce((s, a) => s + a, 0) / n : 0,
    plannedTotal,
    collected: taxes.reduce((s, x) => s + x, 0),
  };
}
