/**
 * Planned ladder launches. When nothing is live the app says when the next one is planned rather
 * than leaving a dead end. The plan lives in config/schedule.json in the repository and is read
 * from there, so it can be updated without redeploying the app; a copy is built in as a fallback.
 */
import { useEffect, useState } from "react";
import { CONFIG } from "./config";

export interface PlannedLadder {
  asset: "GOLD" | "WTI" | "COPPER" | "SOL";
  launchAt: string;
  expiresAt: string;
}

const FALLBACK: PlannedLadder[] = [
  { asset: "GOLD", launchAt: "2026-12-07T08:30:00Z", expiresAt: "2026-12-15T15:00:00Z" },
  { asset: "WTI", launchAt: "2026-12-07T08:40:00Z", expiresAt: "2026-12-15T15:00:00Z" },
  { asset: "COPPER", launchAt: "2026-12-07T08:50:00Z", expiresAt: "2026-12-15T15:00:00Z" },
];

const NAMES: Record<string, string> = {
  GOLD: "Gold",
  WTI: "Oil (WTI)",
  COPPER: "Copper",
  SOL: "SOL",
};

let cached: Promise<PlannedLadder[]> | undefined;
function loadPlanned(): Promise<PlannedLadder[]> {
  cached ??= fetch(`${CONFIG.repoRaw}/config/schedule.json`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((j: { planned?: PlannedLadder[] }) =>
      Array.isArray(j.planned) && j.planned.length > 0 ? j.planned : FALLBACK,
    )
    .catch(() => FALLBACK);
  return cached;
}

export function usePlanned(): PlannedLadder[] {
  const [planned, setPlanned] = useState<PlannedLadder[]>(FALLBACK);
  useEffect(() => {
    let live = true;
    void loadPlanned().then((p) => live && setPlanned(p));
    return () => {
      live = false;
    };
  }, []);
  return planned;
}

/** The soonest planned launch still in the future, optionally for one asset. */
export function nextPlanned(
  planned: PlannedLadder[],
  nowMs: number,
  asset?: string,
): PlannedLadder | null {
  return (
    planned
      .filter((p) => (asset ? p.asset === asset : true) && Date.parse(p.launchAt) > nowMs)
      .sort((a, b) => Date.parse(a.launchAt) - Date.parse(b.launchAt))[0] ?? null
  );
}

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    hour12: false,
  }) + " UTC";

/** One plain sentence for an empty state. */
export function plannedMessage(p: PlannedLadder | null): string {
  return p
    ? `Next planned: a ${NAMES[p.asset] ?? p.asset} ladder around ${when(p.launchAt)}, running until ${when(p.expiresAt)}. This is a plan, not a promise.`
    : "No new ladder is scheduled yet. They are created on demand; check back soon.";
}

/** Short form for a stat card: "Next: Gold, Mon, Dec 7, 08:30 UTC". */
export const plannedShort = (p: PlannedLadder | null): string =>
  p ? `Next planned: ${NAMES[p.asset] ?? p.asset}, ${when(p.launchAt)}` : "None scheduled yet";
