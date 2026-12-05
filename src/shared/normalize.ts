// 3.3節：表記ゆれの正規化。正規化キーが同一なら同一銘柄とみなす。

/** 正規化キー：NFKC → 空白除去 → 英字小文字化 → カタカナをひらがなへ */
export function canonicalLabel(input: string): string {
  const nfkc = input.normalize("NFKC");
  const noSpace = nfkc.replace(/\s+/gu, "");
  const lower = noSpace.toLowerCase();
  // ァ(U+30A1)〜ヶ(U+30F6) をひらがなへ（ヷ〜ヺ等の対応がない文字はそのまま）
  return lower.replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

/** 表示名：前後空白を除き、連続空白を 1 つにまとめる。元の表記は保持する */
export function displayLabel(input: string): string {
  return input.normalize("NFC").trim().replace(/\s+/gu, " ");
}

export type LabelProblem = "EMPTY" | "TOO_LONG" | "INVALID_CHARS";

/** 空文字・長すぎる入力・制御文字等を拒否する */
export function validateLabel(input: unknown, maxLength: number): LabelProblem | null {
  if (typeof input !== "string") return "INVALID_CHARS";
  const shown = displayLabel(input);
  if (!shown || !canonicalLabel(shown)) return "EMPTY";
  if ([...shown].length > maxLength) return "TOO_LONG";
  // 制御文字・書式文字・私用領域・サロゲート単体を拒否
  if (/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/u.test(shown)) return "INVALID_CHARS";
  return null;
}
