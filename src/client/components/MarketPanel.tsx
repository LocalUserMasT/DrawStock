import { useEffect, useMemo, useState } from "react";
import { buyCost, sellProceeds } from "../../shared/market";
import type { MarketPublic, MeView, StockPublic } from "../../shared/protocol";
import { RULES, formatCoins } from "../../shared/rules";
import { seriesColor } from "./PriceChart";

export function changeText(diff: number): string {
  if (diff > 0) return `▲ ${formatCoins(diff, { sign: true })}`;
  if (diff < 0) return `▼ ${formatCoins(diff)}`;
  return "― ±0 C";
}

const SLIPPAGE = [
  { label: "0%", pct: 0 },
  { label: "10%", pct: 10 },
  { label: "30%", pct: 30 },
];

interface Props {
  market: MarketPublic | null;
  me: MeView | null;
  canTrade: boolean;
  isDrawer: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onTrade: (stockId: string, side: "buy" | "sell", qty: number, limitTotal: number) => void;
  onList: (label: string, qty: number, limitTotal: number) => void;
  closedReason: string | null;
}

export function MarketPanel(props: Props) {
  const { market, me, canTrade, isDrawer, selectedId, onSelect, closedReason } = props;
  const holdings = useMemo(() => new Map(me?.holdings.map((h) => [h.stockId, h]) ?? []), [me]);
  const stocks = market?.stocks ?? [];
  const selected = stocks.find((s) => s.id === selectedId) ?? null;

  return (
    <section className="panel market" aria-label="市場">
      <header className="panel-head">
        <h2>市場</h2>
        {closedReason && <span className="badge closed">{closedReason}</span>}
      </header>
      {stocks.length === 0 ? (
        <p className="muted pad">まだ銘柄がありません。{canTrade ? "下の「新規上場」から答えを上場できます。" : ""}</p>
      ) : (
        <table className="stock-table">
          <thead>
            <tr>
              <th scope="col">上場</th>
              <th scope="col">銘柄</th>
              <th scope="col" className="num">株価</th>
              <th scope="col" className="num">初値比</th>
              <th scope="col" className="num">保有</th>
            </tr>
          </thead>
          <tbody>
            {stocks.map((s) => {
              const h = holdings.get(s.id);
              const diff = s.price - RULES.initialPrice;
              return (
                <tr
                  key={s.id}
                  className={`${s.id === selectedId ? "selected" : ""} ${diff > 0 ? "up" : diff < 0 ? "down" : ""}`}
                  onClick={() => onSelect(s.id === selectedId ? null : s.id)}
                  tabIndex={0}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onSelect(s.id === selectedId ? null : s.id)}
                  aria-selected={s.id === selectedId}
                >
                  <td>
                    <span className="dot" style={{ background: seriesColor(s.listingSeq) }} aria-hidden />#{s.listingSeq}
                  </td>
                  <td className="label-cell">
                    <span className="stock-label">{s.label}</span>
                    <span className="sub">{s.initial ? "初期銘柄" : `${s.listedByName} 上場`}</span>
                  </td>
                  <td className="num strong">{formatCoins(s.closePrice ?? s.price)}</td>
                  <td className="num change">{changeText(diff)}</td>
                  <td className="num">{h ? `${h.qty}株` : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {!isDrawer && (
        <div className="order-dock">
          {selected ? (
            <OrderPanel key={selected.id} stock={selected} me={me} canTrade={canTrade} onTrade={props.onTrade} onClose={() => onSelect(null)} />
          ) : (
            canTrade && <ListingForm me={me} stockCount={stocks.length} onList={props.onList} />
          )}
        </div>
      )}
    </section>
  );
}

function OrderPanel({
  stock,
  me,
  canTrade,
  onTrade,
  onClose,
}: {
  stock: StockPublic;
  me: MeView | null;
  canTrade: boolean;
  onTrade: Props["onTrade"];
  onClose: () => void;
}) {
  const [qty, setQty] = useState(1);
  const [slip, setSlip] = useState(10);
  const held = me?.holdings.find((h) => h.stockId === stock.id)?.qty ?? 0;
  const q = stock.netShares;
  const buy = buyCost(q, qty);
  const sell = qty <= held ? sellProceeds(q, qty) : null;
  const cash = me?.cash ?? 0;
  const buyLimit = Math.ceil((buy * (100 + slip)) / 100);
  const sellLimit = sell === null ? 0 : Math.floor((sell * (100 - slip)) / 100);

  return (
    <div className="order-panel" aria-label={`${stock.label} の注文`}>
      <div className="order-head">
        <strong>
          #{stock.listingSeq} {stock.label}
        </strong>
        <span className="muted">現在 {formatCoins(stock.price)}・保有 {held}株</span>
        <button className="btn ghost small" onClick={onClose} aria-label="閉じる">
          ×
        </button>
      </div>
      <div className="qty-row">
        <span>数量</span>
        <button className="btn small" onClick={() => setQty(Math.max(1, qty - 1))} disabled={qty <= 1} aria-label="1株減らす">
          −
        </button>
        <output className="qty">{qty}株</output>
        <button className="btn small" onClick={() => setQty(Math.min(RULES.maxOrderQty, qty + 1))} disabled={qty >= RULES.maxOrderQty} aria-label="1株増やす">
          ＋
        </button>
        <button className="btn small ghost" onClick={() => setQty(RULES.maxOrderQty)}>
          最大
        </button>
        <label className="slip">
          許容
          <select value={slip} onChange={(e) => setSlip(Number(e.target.value))}>
            {SLIPPAGE.map((s) => (
              <option key={s.pct} value={s.pct}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="trade-buttons">
        <button className="btn buy" disabled={!canTrade || buy > cash} onClick={() => onTrade(stock.id, "buy", qty, buyLimit)}>
          <span>買う</span>
          <small>見積 {formatCoins(buy)}</small>
        </button>
        <button className="btn sell" disabled={!canTrade || sell === null} onClick={() => sell !== null && onTrade(stock.id, "sell", qty, sellLimit)}>
          <span>売る</span>
          <small>{sell === null ? "保有不足" : `見積 ${formatCoins(sell)}`}</small>
        </button>
      </div>
      <p className="fine">
        1株ごとに価格が1 C動きます。購入後 {formatCoins(Math.min(RULES.priceMax, stock.price + qty * RULES.priceStep))}
        {buy > cash && canTrade ? "・現金不足" : ""}
      </p>
    </div>
  );
}

function ListingForm({ me, stockCount, onList }: { me: MeView | null; stockCount: number; onList: Props["onList"] }) {
  const [label, setLabel] = useState("");
  const [qty, setQty] = useState(3);
  const used = me?.listingsThisRound ?? 0;
  const left = RULES.maxListingsPerPlayer - used;
  const total = RULES.listingFee + buyCost(0, qty);
  const cash = me?.cash ?? 0;
  const full = stockCount >= RULES.maxStocksPerRound;
  const [cooldown, setCooldown] = useState(false);
  useEffect(() => {
    if (!cooldown) return;
    const t = setTimeout(() => setCooldown(false), RULES.listingIntervalMs);
    return () => clearTimeout(t);
  }, [cooldown]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    onList(label, qty, total);
    setLabel("");
    setCooldown(true);
  };

  return (
    <form className="listing-form" onSubmit={submit}>
      <div className="order-head">
        <strong>新規上場</strong>
        <span className="muted">
          手数料 {formatCoins(RULES.listingFee)}・あと {left} 銘柄
        </span>
      </div>
      <input
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        maxLength={RULES.maxLabelLength}
        placeholder="答えだと思う言葉（20文字まで）"
        aria-label="上場する答え"
        disabled={left <= 0 || full}
        enterKeyHint="done"
      />
      <div className="qty-row">
        <span>同時購入</span>
        <button type="button" className="btn small" onClick={() => setQty(Math.max(0, qty - 1))} disabled={qty <= 0} aria-label="1株減らす">
          −
        </button>
        <output className="qty">{qty}株</output>
        <button
          type="button"
          className="btn small"
          onClick={() => setQty(Math.min(RULES.maxListingBuyQty, qty + 1))}
          disabled={qty >= RULES.maxListingBuyQty}
          aria-label="1株増やす"
        >
          ＋
        </button>
      </div>
      <button className="btn primary wide" disabled={!label.trim() || left <= 0 || full || total > cash || cooldown}>
        上場する（合計 {formatCoins(total)}）
      </button>
      <p className="fine">
        {full
          ? "銘柄数が上限に達しています"
          : left <= 0
            ? "このラウンドの上場枠を使い切りました"
            : "表記ゆれ（ネコ／ねこ／ﾈｺ）は同じ銘柄とみなされます。銘柄を選ぶと売買できます。"}
      </p>
    </form>
  );
}

export function HoldingsPanel({ market, me }: { market: MarketPublic | null; me: MeView | null }) {
  if (!me) return null;
  const rows = me.holdings
    .map((h) => ({ h, s: market?.stocks.find((s) => s.id === h.stockId) }))
    .filter((r): r is { h: (typeof me.holdings)[number]; s: StockPublic } => !!r.s);
  const value = rows.reduce((sum, { h, s }) => sum + h.qty * (s.closePrice ?? s.price), 0);
  return (
    <section className="panel holdings" aria-label="資産">
      <header className="panel-head">
        <h2>保有株</h2>
        <span className="muted">評価資産（参考） {formatCoins(me.cash + value)}</span>
      </header>
      {rows.length === 0 ? (
        <p className="muted pad">保有株はありません</p>
      ) : (
        <table className="stock-table compact">
          <thead>
            <tr>
              <th scope="col">銘柄</th>
              <th scope="col" className="num">数量</th>
              <th scope="col" className="num">平均取得</th>
              <th scope="col" className="num">現在値</th>
              <th scope="col" className="num">含み損益</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ h, s }) => {
              const price = s.closePrice ?? s.price;
              const pnl = h.qty * price - h.cost;
              return (
                <tr key={s.id} className={pnl > 0 ? "up" : pnl < 0 ? "down" : ""}>
                  <td>{s.label}</td>
                  <td className="num">{h.qty}</td>
                  <td className="num">{formatCoins(Math.round(h.cost / h.qty))}</td>
                  <td className="num">{formatCoins(price)}</td>
                  <td className="num change">{pnl === 0 ? "±0 C" : formatCoins(pnl, { sign: true })}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="fine pad">評価資産は現金＋保有数×現在値。全株を売った場合の受取額とは異なります。</p>
    </section>
  );
}
