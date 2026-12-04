import { useState, type ReactNode } from "react";
import { NavLink, Link } from "react-router-dom";
import { PM_AMM_PROGRAM_ID, SETTLER_PROGRAM_ID } from "@ballastline/engine";
import { CONFIG } from "../lib/config";
import { explorerAddr, shortAddr } from "../lib/format";
import { WalletButton } from "./WalletButton";

const LINKS: { to: string; label: string }[] = [
  { to: "/exposure", label: "Exposure" },
  { to: "/hedge", label: "Hedge" },
  { to: "/perp", label: "Perp lens" },
  { to: "/markets", label: "Markets" },
  { to: "/court", label: "Court" },
  { to: "/portfolio", label: "Portfolio" },
  { to: "/underwrite", label: "Underwrite" },
  { to: "/agents", label: "Agents" },
];

/** A small ballast weight: the brand mark. */
function Mark() {
  return (
    <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="mk" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6cc7ff" />
          <stop offset="1" stopColor="#6df0c2" />
        </linearGradient>
      </defs>
      <path d="M11 6h10l5 20H6z" fill="url(#mk)" />
      <circle cx="16" cy="9" r="3" fill="none" stroke="#141414" strokeWidth="2" />
    </svg>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const base = `${CONFIG.repo}/blob/main`;
  return (
    <div className="app">
      <div className="devnet-banner" role="note">
        <div className="container">
          <strong>Devnet · mock USDC</strong>
          <span>
            Nothing here uses real money. Live prices come from Phoenix and Pyth; every number shows
            its source and time.
          </span>
        </div>
      </div>
      <header className="nav">
        <div className="container">
          <Link to="/" className="brand" onClick={() => setOpen(false)}>
            <Mark />
            <span>
              Ballast<span>line</span>
            </span>
          </Link>
          <nav className={`nav-links ${open ? "open" : ""}`} aria-label="Main">
            {LINKS.map((l) => (
              <NavLink
                key={l.to}
                to={l.to}
                onClick={() => setOpen(false)}
                className={({ isActive }) => (isActive ? "active" : "")}
              >
                {l.label}
              </NavLink>
            ))}
          </nav>
          <div className="nav-right">
            <WalletButton />
            <button
              className="nav-toggle"
              aria-expanded={open}
              aria-label="Open navigation menu"
              title="Navigation menu"
              onClick={() => setOpen((o) => !o)}
            >
              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                <path
                  d={open ? "M4 4l12 12M16 4L4 16" : "M3 6h14M3 10h14M3 14h14"}
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  fill="none"
                />
              </svg>
            </button>
          </div>
        </div>
      </header>
      <main>
        <div className="container fade-in">{children}</div>
      </main>
      <footer className="footer">
        <div className="container">
          <div>
            <strong style={{ color: "var(--color-text)" }}>Ballastline</strong>
            <p className="small" style={{ maxWidth: "40ch", marginTop: "var(--space-2)" }}>
              Protection with the most you can lose fixed up front. Devnet demonstration with mock
              USDC; not financial advice. Event contracts may be regulated in your country.
            </p>
          </div>
          <div>
            <h4>Code and docs</h4>
            <ul>
              <li>
                <a href={CONFIG.repo} target="_blank" rel="noreferrer">
                  Source code
                </a>
              </li>
              <li>
                <a href={`${base}/README.md`} target="_blank" rel="noreferrer">
                  README
                </a>
              </li>
              <li>
                <a href={`${base}/docs/settler.md`} target="_blank" rel="noreferrer">
                  How settlement works
                </a>
              </li>
              <li>
                <a href={`${base}/AUDIT.md`} target="_blank" rel="noreferrer">
                  Self-audit
                </a>
              </li>
              <li>
                <a href={`${base}/LICENSE`} target="_blank" rel="noreferrer">
                  MIT licence
                </a>
              </li>
            </ul>
          </div>
          <div>
            <h4>On chain (devnet)</h4>
            <ul>
              <li>
                Settler{" "}
                <a
                  className="mono"
                  href={explorerAddr(SETTLER_PROGRAM_ID.toBase58())}
                  target="_blank"
                  rel="noreferrer"
                >
                  {shortAddr(SETTLER_PROGRAM_ID.toBase58(), 5)}
                </a>
              </li>
              <li>
                pm-AMM{" "}
                <a
                  className="mono"
                  href={explorerAddr(PM_AMM_PROGRAM_ID.toBase58())}
                  target="_blank"
                  rel="noreferrer"
                >
                  {shortAddr(PM_AMM_PROGRAM_ID.toBase58(), 5)}
                </a>
              </li>
              <li>
                <a href={`${base}/docs/lifecycle.md`} target="_blank" rel="noreferrer">
                  Recorded devnet lifecycle
                </a>
              </li>
            </ul>
          </div>
          <div>
            <h4>Agents and data</h4>
            <ul>
              <li>
                MCP{" "}
                <a
                  className="mono"
                  href={`${CONFIG.api}/api/health`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {CONFIG.api.replace("https://", "")}/mcp
                </a>
              </li>
              <li>
                <a href={`${base}/docs/mcp.md`} target="_blank" rel="noreferrer">
                  MCP and x402 docs
                </a>
              </li>
              <li>
                Prices:{" "}
                <a href="https://docs.phoenix.trade" target="_blank" rel="noreferrer">
                  Phoenix
                </a>
                ,{" "}
                <a href="https://pyth.network" target="_blank" rel="noreferrer">
                  Pyth
                </a>
              </li>
              <li>
                Markets:{" "}
                <a href="https://predict-pm-amm.dev" target="_blank" rel="noreferrer">
                  PREDICT pm-AMM
                </a>
              </li>
            </ul>
          </div>
        </div>
      </footer>
    </div>
  );
}
