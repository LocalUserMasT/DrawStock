// 設計書 v0.2 第2・3・4章の暫定値。試遊で調整する値はここに集約する。

/** 1円 = 100 単位（4.2節）。表示単位は円（¥）だが、実際の日本円ではない無償のゲーム内仮想資金 */
export const MINOR_PER_YEN = 100;

export const RULES = {
  minPlayers: 2,
  maxPlayers: 6,
  initialCash: 1000 * MINOR_PER_YEN,

  /** 描画時間 80 秒、市場は描画終了 5 秒前に閉鎖（取引は 75 秒） */
  drawMs: 80_000,
  marketCloseBeforeEndMs: 5_000,
  /** 準備（初期銘柄設定）の制限時間。設計書に規定なし（実装上の暫定値） */
  prepareMs: 45_000,
  /** 判定の制限時間。超過時はラウンド無効・開始時残高へ復元（3.5節 暫定案） */
  judgeMs: 45_000,
  /** ラウンド結果の表示時間（全員が「確認完了」を押せば早めに次へ進む） */
  resultMs: 60_000,
  /** 描画担当の切断猶予（9.3節） */
  drawerGraceMs: 10_000,

  /** 出題するお題の最低難易度（1=簡単・2=普通・3=難しい）。1 の簡単なお題は出さない */
  minPromptDifficulty: 2,

  maxInitialStocks: 5,
  /** 描画担当が設定する初期銘柄の初期株価（v0.3 の 10円から 20円へ変更） */
  initialPrice: 20 * MINOR_PER_YEN,
  /** ゲーム中に新規上場した銘柄の初期株価 */
  listedInitialPrice: 50 * MINOR_PER_YEN,
  /** 1 株の売買ごとの価格変動幅（v0.3 の 1円から 10円へ変更） */
  priceStep: 10 * MINOR_PER_YEN,
  /** 下限のみ。上限は撤廃した */
  priceMin: 1 * MINOR_PER_YEN,
  maxOrderQty: 10,

  /** 上場手数料。上場と同時の購入は廃止（上場時の保有は 0 株） */
  listingFee: 50 * MINOR_PER_YEN,
  /** 新規上場から購入解禁までの待機時間。市場閉鎖までこの時間以下なら上場不可 */
  listingCooldownMs: 3_000,
  maxListingsPerPlayer: 3,
  maxStocksPerRound: 15,
  maxLabelLength: 20,
  listingIntervalMs: 2_000,

  /** 正解株は閉鎖時株価の 1.5 倍（分子/分母で整数演算） */
  settleNumerator: 3,
  settleDenominator: 2,
  /** 正解以外（不正解・後発同義語・ドボン）は閉鎖時株価の 1.0 倍 */
  incorrectSettleNumerator: 1,
  incorrectSettleDenominator: 1,

  /** ドボン：精算後資産の 8% を徴収。最大同時保有がこの株数以上なら対象 */
  dobonPenaltyPercent: 8,
  dobonShareThreshold: 10,

  /** 累進課税（第 2 ラウンド以降の開始時）。各金額帯の部分に税率を掛ける */
  taxBrackets: [
    { from: 1000 * MINOR_PER_YEN, to: 4000 * MINOR_PER_YEN, percent: 5 },
    { from: 4000 * MINOR_PER_YEN, to: 7000 * MINOR_PER_YEN, percent: 10 },
    { from: 7000 * MINOR_PER_YEN, to: Infinity, percent: 15 },
  ],
  /**
   * 描画報酬（正解ありのときのみ）＝ 正解株の終値 × 株数。
   * 株数は 1 人目の描画担当が 4 株分、描画順が 1 人遅くなるごとに +1 株分。
   */
  rewardBaseShares: 4,
  rewardSharesPerTurn: 1,

  maxNicknameLength: 12,

  /** 描画バッチ（7.2節） */
  maxPointsPerBatch: 32,
  maxBatchesPerSecond: 40,
  minStrokeWidth: 1,
  maxStrokeWidth: 40,
  canvasWidth: 800,
  canvasHeight: 500,

  /** ルームの生データ保持期間（10章 暫定 24 時間） */
  roomTtlMs: 24 * 60 * 60 * 1000,
} as const;

export const PROTOCOL_VERSION = 1;

export const CURRENCY_NOTICE = "表示は円ですが、実際の日本円ではない無償のゲーム内仮想資金です。購入・換金・譲渡はできません。";

/** 金額表示（例：1,000円 / 22.5円）。sign 指定時は +／−／±0 を付ける */
export function formatYen(minor: number, opts: { sign?: boolean } = {}): string {
  if (opts.sign && minor === 0) return "±0円";
  const sign = minor < 0 ? "−" : opts.sign && minor > 0 ? "+" : "";
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / MINOR_PER_YEN);
  const frac = abs % MINOR_PER_YEN;
  const body = whole.toLocaleString("ja-JP") + (frac ? "." + String(frac).padStart(2, "0").replace(/0$/, "") : "");
  return `${sign}${body}円`;
}
