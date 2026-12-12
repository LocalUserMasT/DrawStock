# DRAW STOCK（仮称）

設計書 `DRAW_STOCK_design_v0.5.md` に基づくブラウザ用パーティーゲームの実装（P1〜P5 相当）。

通貨の表示単位は円（¥）だが、実際の日本円ではない無償のゲーム内仮想資金で、購入・換金・譲渡はできない。

変更履歴は `log.md` を参照。

## 構成

| パス | 内容 |
|---|---|
| `src/shared/` | ルール定数（暫定値はすべて `rules.ts`）、価格式 `market.ts`、株式精算・ドボン・累進課税の計算 `settlement.ts`、損益計算 `pnl.ts`、表記ゆれ正規化 `normalize.ts`、通信型 `protocol.ts` |
| `src/worker/game.ts` | ゲーム進行・市場・判定・精算の純粋ロジック（時刻と乱数は外部から注入） |
| `src/worker/room.ts` | Durable Object（1ルーム1インスタンス）。WebSocket Hibernation、SQLite 永続化、Alarm による締切 |
| `src/worker/index.ts` | Worker。`POST /api/rooms`・`POST /api/rooms/{code}/join`・`GET /api/rooms/{code}/ws` |
| `src/worker/prompts.ts` | お題（サーバー専用。クライアントには配布されない） |
| `src/client/` | React UI（Canvas + Pointer Events、市場、Chart.js、再接続） |

## 開発

```sh
npm install
npm run dev        # http://localhost:5173 （Worker + DO もローカルで起動）
npm test           # 単体テスト（vitest）
npm run typecheck
npm run deploy     # Cloudflare へデプロイ（wrangler login が必要）
```

参加トークンはタブ単位（sessionStorage）で保持するため、同じブラウザの別タブで別プレイヤーとして試遊できる。

## 設計書からの補足・実装判断

- 参加トークンは Cookie ではなく `Sec-WebSocket-Protocol` で送る（URL に載せず、タブごとに別プレイヤーで試せるため）。サーバーは SHA-256 ハッシュのみ保存。
- 永続化は SQLite に「ゲーム状態 JSON 1 行」＋「描画イベントテーブル」。9.2 節の論理テーブルは状態 JSON 内の構造として保持。
- 設計書に規定のない時間：準備 45 秒（超過で初期銘柄なしで開始）、判定 45 秒（超過でラウンド無効・残高復元）、結果表示 15 秒。
- 描画担当の切断：10 秒猶予後ラウンド中止・ロールバックし、次の担当へ進む。
- 銘柄が 0 の場合は判定を省略して「正解なし」で精算。
- 全員の総資産・ラウンド損益・累計損益をライブランキングで公開（銘柄別保有・原価・現金内訳は非公開）。描画担当者にはプレイ中・判定中は配信しない。
- 注文は届いた時点の価格でそのまま約定する（価格ずれの許容額は扱わない）。
- 未実装：通報導線、異議申し立て・再判定、ランクマッチ等（設計書で初期版対象外または未確定のもの）。
