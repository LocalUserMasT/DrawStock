// 4.7節 自分の損益表 / 4.8節 全プレイヤーのライブランキング
import { useMemo } from "react";
import { computeAccount } from "../../shared/pnl";
import type { Leaderboard, MarketPublic, MeView, PlayerPublic } from "../../shared/protocol";
import { formatYen } from "../../shared/rules";

/** 正負で色分けし、符号も必ず付ける（色だけに頼らない） */
export function Signed({ value, strong }: { value: number; strong?: boolean }) {
  const cls = value > 0 ? "pos" : value < 0 ? "neg" : "zero";
  const text = formatYen(value, { sign: true });
  return <span className={`signed ${cls}${strong ? " strong" : ""}`}>{value > 0 ? "▲ " : value < 0 ? "▼ " : ""}{text}</span>;
}

export function useAccount(market: MarketPublic | null, me: MeView | null) {
  return useMemo(() => {
    if (!me) return null;
    const prices: Record<string, number> = {};
    for (const s of market?.stocks ?? []) prices[s.id] = s.closePrice ?? s.price;
    return computeAccount(me, prices);
  }, [market, me]);
}

export function MyPnlPanel({ market, me, settled }: { market: MarketPublic | null; me: MeView | null; settled: boolean }) {
  const acc = useAccount(market, me);
  if (!acc) return null;
  const stocks = market?.stocks ?? [];
  const rows = [...acc.rows].sort(
    (a, b) => (stocks.find((s) => s.id === a.stockId)?.listingSeq ?? 0) - (stocks.find((s) => s.id === b.stockId)?.listingSeq ?? 0),
  );
  return (
    <section className="panel pnl" aria-label="自分の損益">
      <header className="panel-head">
        <h2>自分の損益</h2>
        <span className="muted">{settled ? "精算後の確定値" : market?.closed ? "市場閉鎖時の価格で固定" : "リアルタイム"}</span>
      </header>
      {/* 大事な 2 つ（総資産・今回の損益）を大きく、現金・累計は控えめに */}
      <dl className="pnl-summary">
        <div className="primary">
          <dt>評価総資産</dt>
          <dd>{formatYen(acc.totalAssets)}</dd>
        </div>
        <div className="primary">
          <dt>今回の損益</dt>
          <dd>
            <Signed value={acc.roundPnl} strong />
          </dd>
        </div>
      </dl>
      <dl className="pnl-sub">
        <div>
          <dt>現金</dt>
          <dd>{formatYen(acc.cash)}</dd>
        </div>
        <div>
          <dt>累計</dt>
          <dd>
            <Signed value={acc.cumulativePnl} />
            <span className="muted"> （{acc.cumulativeRate >= 0 ? "+" : "−"}{Math.abs(acc.cumulativeRate).toFixed(1)}%）</span>
          </dd>
        </div>
        {acc.listingFees > 0 && (
          <div>
            <dt>上場手数料</dt>
            <dd>
              <Signed value={-acc.listingFees} />
            </dd>
          </div>
        )}
        {acc.drawerReward > 0 && (
          <div>
            <dt>描画報酬</dt>
            <dd>
              <Signed value={acc.drawerReward} />
            </dd>
          </div>
        )}
      </dl>
      <div className="table-scroll">
        <table className="stock-table compact">
          <thead>
            <tr>
              <th scope="col">銘柄</th>
              <th scope="col" className="num">保有</th>
              <th scope="col" className="num">平均単価</th>
              <th scope="col" className="num">現在値</th>
              <th scope="col" className="num">評価額</th>
              <th scope="col" className="num">確定損益</th>
              <th scope="col" className="num">含み損益</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  このラウンドの取引はまだありません
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.stockId}>
                <td>{stocks.find((s) => s.id === r.stockId)?.label ?? "?"}</td>
                <td className="num">{r.qty}株</td>
                <td className="num">{r.avgCost === null ? "—" : formatYen(Math.round(r.avgCost))}</td>
                <td className="num">{formatYen(r.price)}</td>
                <td className="num">{formatYen(r.value)}</td>
                <td className="num">
                  <Signed value={r.realized} />
                </td>
                <td className="num">
                  <Signed value={r.unrealized} />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">合計</th>
              <td />
              <td />
              <td />
              <td className="num">{formatYen(acc.holdingsValue)}</td>
              <td className="num">
                <Signed value={acc.realized} />
              </td>
              <td className="num">
                <Signed value={acc.unrealized} />
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

export function RankingPanel({
  leaderboard,
  players,
  myId,
  hiddenReason,
}: {
  leaderboard: Leaderboard | null;
  players: PlayerPublic[];
  myId: string;
  hiddenReason: string | null;
}) {
  return (
    <section className="panel ranking-panel" aria-label="プレイヤーランキング">
      <header className="panel-head">
        <h2>ランキング</h2>
        {leaderboard && <span className="muted">{leaderboard.final ? "精算後の確定値" : "総資産順・リアルタイム"}</span>}
      </header>
      {hiddenReason || !leaderboard ? (
        <p className="muted pad">{hiddenReason ?? "ランキングを読み込み中…"}</p>
      ) : (
        <div className="table-scroll">
          <table className="stock-table compact">
            <thead>
              <tr>
                <th scope="col">順位</th>
                <th scope="col">プレイヤー</th>
                <th scope="col" className="num">総資産</th>
                <th scope="col" className="num">ラウンド損益</th>
                <th scope="col" className="num">累計損益</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.entries.map((e) => {
                const p = players.find((x) => x.id === e.playerId);
                return (
                  <tr key={e.playerId} className={e.playerId === myId ? "selected" : ""}>
                    <td className="strong">{e.rank}位</td>
                    <td>
                      <span className={`conn-dot inline ${p?.connected ? "on" : "off"}`} aria-label={p?.connected ? "接続中" : "切断中"} />
                      {e.nickname}
                      {e.playerId === myId && <span className="badge me">あなた</span>}
                      {e.isDrawer && <span className="badge">描画担当</span>}
                      {e.eliminated && <span className="badge closed">破産</span>}
                    </td>
                    <td className="num strong">{formatYen(e.totalAssets)}</td>
                    <td className="num">
                      <Signed value={e.roundPnl} />
                    </td>
                    <td className="num">
                      <Signed value={e.cumulativePnl} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
