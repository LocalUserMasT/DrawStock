import { useState } from "react";
import { CURRENCY_NOTICE, RULES, formatYen } from "../../shared/rules";
import type { Session } from "../api";
import type { RoomApi } from "../useRoom";

export function Lobby({ api, session }: { api: RoomApi; session: Session }) {
  const room = api.state.room!;
  const isHost = room.hostId === session.playerId;
  const url = `${location.origin}/r/${room.code}`;
  const [copied, setCopied] = useState(false);
  const enough = room.players.length >= RULES.minPlayers;

  const copy = async () => {
    try {
      if (navigator.share && matchMedia("(pointer: coarse)").matches) {
        await navigator.share({ title: "DRAW STOCK", text: "DRAW STOCK で遊ぼう", url });
      } else {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      /* 共有キャンセル */
    }
  };

  return (
    <main className="lobby">
      <header className="lobby-head">
        <h1 className="logo-small">
          DRAW <span>STOCK</span>
        </h1>
        <div className="room-code">
          ルームコード <strong className="code">{room.code}</strong>
        </div>
      </header>

      <section className="panel pad">
        <h2>招待URL</h2>
        <div className="invite">
          <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-label="招待URL" />
          <button className="btn" onClick={copy}>
            {copied ? "コピーしました" : "共有／コピー"}
          </button>
        </div>
      </section>

      <section className="panel pad">
        <h2>
          参加者 {room.players.length}/{RULES.maxPlayers}
        </h2>
        <ul className="player-list">
          {room.players.map((p) => (
            <li key={p.id}>
              <span className={`conn-dot ${p.connected ? "on" : "off"}`} aria-label={p.connected ? "接続中" : "未接続"} />
              <span className="name">{p.nickname}</span>
              {p.isHost && <span className="badge">ホスト</span>}
              {p.id === session.playerId && <span className="badge me">あなた</span>}
              {isHost && p.id !== session.playerId && (
                <button className="btn ghost small" onClick={() => api.send({ type: "kick", playerId: p.id })}>
                  退出させる
                </button>
              )}
            </li>
          ))}
        </ul>
        {isHost ? (
          <button className="btn primary wide" disabled={!enough} onClick={() => api.send({ type: "start_game" })}>
            {enough ? "ゲーム開始" : `あと${RULES.minPlayers - room.players.length}人で開始できます`}
          </button>
        ) : (
          <p className="muted">ホストの開始を待っています…</p>
        )}
        <button className="btn ghost wide" onClick={() => api.send({ type: "leave" })}>
          ルームを出る
        </button>
      </section>

      <section className="panel pad rules">
        <h2>ルール</h2>
        <ul>
          <li>初期資金 {formatYen(RULES.initialCash)}。ラウンド数は人数と同じで、全員が1回ずつ描きます。</li>
          <li>
            回答時間 {RULES.drawMs / 1000} 秒。
            {RULES.marketCloseBeforeEndMs > 0
              ? `市場は終了 ${RULES.marketCloseBeforeEndMs / 1000} 秒前に閉鎖。`
              : "描画と売買は終了まで同時に続きます。"}
          </li>
          <li>株価は初値 {formatYen(RULES.initialPrice)}（ゲーム中の上場は {formatYen(RULES.listedInitialPrice)}）、1株買うごとに +{formatYen(RULES.priceStep)}、売るごとに −{formatYen(RULES.priceStep)}（上限なし、1注文 {RULES.maxOrderQty} 株まで）。</li>
          <li>上場手数料 {formatYen(RULES.listingFee)}（上場と同時に {RULES.maxListingBuyQty} 株まで購入可能）。1人 {RULES.maxListingsPerPlayer} 銘柄・全体 {RULES.maxStocksPerRound} 銘柄まで。</li>
          <li>正解株は閉鎖時株価 × 1.5、それ以外の株は閉鎖時株価 × 1.0 で精算。同じ意味の銘柄は最初に上場されたものだけが正解。</li>
          <li>描画担当はお題と明らかに違う銘柄を「ドボン」に指定できます。上場者と {RULES.dobonShareThreshold} 株以上を同時に持った人は精算後資産の {RULES.dobonPenaltyPercent}% を徴収され、資産の少ない人に再分配されます。</li>
          <li>第2ラウンドからは開始時に累進課税（1,000円超の部分に5〜15%）があり、平均より資産の少ない人に再分配されます。</li>
          <li>描画担当は文字・数字で答えを書かないでください。正解があれば、正解株の終値 × {RULES.rewardBaseShares} 株分（描画順が1人遅くなるごとに +{RULES.rewardSharesPerTurn} 株分）が描画報酬になります。</li>
          <li>精算後に現金が 0 になると、以降は観戦のみになります。</li>
          <li>プレイ中は全員の総資産・損益がランキングで共有されます（保有銘柄・株数は非公開）。</li>
          <li>{CURRENCY_NOTICE}</li>
        </ul>
      </section>
    </main>
  );
}
