// 設計書 v0.2 第2・3・4章の暫定値。試遊で調整する値はここに集約する。

/** 1 C = 100 単位（4.2節） */
export const MINOR_PER_COIN = 100;

export const RULES = {
  minPlayers: 3,
  maxPlayers: 6,
  initialCash: 1000 * MINOR_PER_COIN,

  /** 描画時間 60 秒、市場は描画終了 10 秒前に閉鎖 */
  drawMs: 60_000,
  marketCloseBeforeEndMs: 10_000,
  /** 準備（初期銘柄設定）の制限時間。設計書に規定なし（実装上の暫定値） */
  prepareMs: 45_000,
  /** 判定の制限時間。超過時はラウンド無効・開始時残高へ復元（3.4節 暫定案） */
  judgeMs: 45_000,
  /** ラウンド結果の表示時間 */
  resultMs: 15_000,
  /** 描画担当の切断猶予（9.3節） */
  drawerGraceMs: 10_000,

  maxInitialStocks: 5,
  initialPrice: 10 * MINOR_PER_COIN,
  priceStep: 1 * MINOR_PER_COIN,
  priceMin: 1 * MINOR_PER_COIN,
  priceMax: 100 * MINOR_PER_COIN,
  maxOrderQty: 10,

  listingFee: 5 * MINOR_PER_COIN,
  maxListingBuyQty: 10,
  maxListingsPerPlayer: 3,
  maxStocksPerRound: 15,
  maxLabelLength: 20,
  listingIntervalMs: 2_000,

  /** 正解株は閉鎖時株価の 1.5 倍（分子/分母で整数演算） */
  settleNumerator: 3,
  settleDenominator: 2,
  /** 描画報酬は正解株の利益合計の 30% */
  rewardNumerator: 3,
  rewardDenominator: 10,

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

export function formatCoins(minor: number, opts: { sign?: boolean } = {}): string {
  const sign = minor < 0 ? "−" : opts.sign && minor > 0 ? "+" : "";
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / MINOR_PER_COIN);
  const frac = abs % MINOR_PER_COIN;
  const body = whole.toLocaleString("ja-JP") + (frac ? "." + String(frac).padStart(2, "0").replace(/0$/, "") : "");
  return `${sign}${body} C`;
}
