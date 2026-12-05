import { useEffect, useState } from "react";

/** 一定間隔で再描画し、サーバー時刻を返す */
export function useServerNow(serverNow: () => number, intervalMs = 200): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const t = setInterval(() => setNow(serverNow()), intervalMs);
    return () => clearInterval(t);
  }, [serverNow, intervalMs]);
  return now;
}

export function secondsLeft(deadline: number | null, now: number): number {
  if (deadline === null) return 0;
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function newOrderId(): string {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
