import { useState } from "react";
import { CURRENCY_NOTICE, RULES, formatYen } from "../../shared/rules";
import { ApiError, createRoom } from "../api";
import { navigate } from "../router";

export function Home() {
  const [nickname, setNickname] = useState(() => localStorage.getItem("drawstock:nickname") ?? "");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      localStorage.setItem("drawstock:nickname", nickname);
      const s = await createRoom(nickname);
      navigate(`/r/${s.code}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "ルームを作成できませんでした");
    } finally {
      setBusy(false);
    }
  };

  const join = (e: React.FormEvent) => {
    e.preventDefault();
    const c = code.trim().toUpperCase();
    if (c) navigate(`/r/${c}`);
  };

  return (
    <main className="home">
      <header className="hero">
        <h1>
          DRAW <span>STOCK</span>
        </h1>
        <p className="tagline">正解がわかる前に、買え。</p>
      </header>

      <div className="home-grid">
        <form className="panel pad" onSubmit={create}>
          <h2>ルームを作る</h2>
          <label className="field">
            ニックネーム
            <input value={nickname} onChange={(e) => setNickname(e.target.value)} maxLength={RULES.maxNicknameLength} required autoComplete="nickname" />
          </label>
          <button className="btn primary wide" disabled={busy || !nickname.trim()}>
            ルーム作成
          </button>
          {error && <p className="error-text">{error}</p>}
        </form>

        <form className="panel pad" onSubmit={join}>
          <h2>招待コードで参加</h2>
          <label className="field">
            ルームコード
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              maxLength={6}
              placeholder="ABC234"
              autoCapitalize="characters"
              className="code-input"
            />
          </label>
          <button className="btn wide" disabled={code.trim().length !== 6}>
            参加する
          </button>
        </form>
      </div>

      <section className="panel pad rules">
        <h2>あそびかた</h2>
        <ol>
          <li>描画担当がお題を{RULES.drawMs / 1000}秒で描き、ほかの人は絵を見ながら「答え」の株を売買します。</li>
          <li>答えだと思う言葉は手数料{formatYen(RULES.listingFee)}で自由に上場できます。買われるほど株価は上がり、売られると下がります。</li>
          <li>
            {RULES.marketCloseBeforeEndMs > 0
              ? `描画終了の${RULES.marketCloseBeforeEndMs / 1000}秒前に市場が閉鎖。`
              : `回答時間は${RULES.drawMs / 1000}秒。終了と同時に売買も締め切り。`}
            描画担当が正解を判定します。
          </li>
          <li>正解株は閉鎖時株価の<strong>1.5倍</strong>、それ以外の株は<strong>1.0倍</strong>で精算。同じ意味の銘柄は最も早く上場されたものだけが正解です。</li>
          <li>描画担当は正解があれば、正解株の終値×{RULES.rewardBaseShares}株分（描画順が1人遅くなるごとに+{RULES.rewardSharesPerTurn}株分）を報酬として受け取ります。全員が1回ずつ描いたら、現金が最も多い人の勝ち。</li>
        </ol>
        <p className="fine">
          {RULES.minPlayers}〜{RULES.maxPlayers}人・初期資金 {formatYen(RULES.initialCash)}。{CURRENCY_NOTICE}
        </p>
      </section>
    </main>
  );
}
