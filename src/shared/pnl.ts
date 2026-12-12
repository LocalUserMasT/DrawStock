// 4.7節：損益の定義。サーバー（ランキング）とクライアント（自分の損益表）で同じ式を使う。
import { RULES } from "./rules";

export interface AccountInput {
  cash: number;
  /** ラウンド開始時現金残高 */
  openingCash: number;
  holdings: { stockId: string; qty: number; cost: number }[];
  /** 銘柄別の確定損益（売却・精算で確定。売却済み銘柄も残る） */
  realizedByStock: Record<string, number>;
  listingFees: number;
  /** 確定後のみ計上 */
  drawerReward: number;
  /** ドボンペナルティ（支出）・ドボン資金の再分配（収入）。精算後のみ */
  dobonPenalty?: number;
  dobonBonus?: number;
}

export interface PnlRow {
  stockId: string;
  qty: number;
  /** 残存取得原価 */
  cost: number;
  /** 平均取得単価（表示用。計算には使わない）。保有 0 なら null */
  avgCost: number | null;
  price: number;
  /** 評価額 = 保有数 × 現在値 */
  value: number;
  realized: number;
  /** 含み損益 = 評価額 − 残存取得原価 */
  unrealized: number;
}

export interface Account {
  cash: number;
  openingCash: number;
  rows: PnlRow[];
  holdingsValue: number;
  realized: number;
  unrealized: number;
  listingFees: number;
  drawerReward: number;
  dobonPenalty: number;
  dobonBonus: number;
  /** 評価総資産 = 現金 + 全保有株の評価額 */
  totalAssets: number;
  /** ラウンド損益 = 評価総資産 − ラウンド開始時現金
   *  = 確定損益 + 含み損益 − 上場手数料 + 描画報酬 − ドボンペナルティ + ドボン再分配 */
  roundPnl: number;
  /** 累計損益 = 評価総資産 − ゲーム開始時資金 */
  cumulativePnl: number;
  /** 累計損益率（%） */
  cumulativeRate: number;
}

/** prices：銘柄ID → 評価に使う価格（市場閉鎖後は閉鎖時価格） */
export function computeAccount(a: AccountInput, prices: Record<string, number>): Account {
  const ids = new Set<string>([...a.holdings.map((h) => h.stockId), ...Object.keys(a.realizedByStock)]);
  const rows: PnlRow[] = [];
  for (const stockId of ids) {
    const h = a.holdings.find((x) => x.stockId === stockId);
    const qty = h?.qty ?? 0;
    const cost = h?.cost ?? 0;
    const price = prices[stockId] ?? 0;
    const value = qty * price;
    rows.push({
      stockId,
      qty,
      cost,
      avgCost: qty > 0 ? cost / qty : null,
      price,
      value,
      realized: a.realizedByStock[stockId] ?? 0,
      unrealized: value - cost,
    });
  }
  const holdingsValue = rows.reduce((s, r) => s + r.value, 0);
  const realized = rows.reduce((s, r) => s + r.realized, 0);
  const unrealized = rows.reduce((s, r) => s + r.unrealized, 0);
  const totalAssets = a.cash + holdingsValue;
  const cumulativePnl = totalAssets - RULES.initialCash;
  return {
    cash: a.cash,
    openingCash: a.openingCash,
    rows,
    holdingsValue,
    realized,
    unrealized,
    listingFees: a.listingFees,
    drawerReward: a.drawerReward,
    dobonPenalty: a.dobonPenalty ?? 0,
    dobonBonus: a.dobonBonus ?? 0,
    totalAssets,
    roundPnl: totalAssets - a.openingCash,
    cumulativePnl,
    cumulativeRate: (cumulativePnl / RULES.initialCash) * 100,
  };
}

/** 総資産降順の順位（同額は同順位：1, 1, 3 …） */
export function rankBy<T>(items: T[], key: (t: T) => number): { item: T; rank: number }[] {
  const sorted = [...items].sort((x, y) => key(y) - key(x));
  return sorted.map((item) => ({ item, rank: sorted.findIndex((o) => key(o) === key(item)) + 1 }));
}
