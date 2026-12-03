import { useState, type ReactNode } from "react";
import { NavLink, Link } from "react-router-dom";
import { CONFIG } from "../lib/config";
import { WalletButton } from "./WalletButton";

const LINKS: { to: string; label: string }[] = [
  { to: "/exposure", label: "Your exposure" },
  { to: "/hedge", label: "Hedge builder" },
  { to: "/perp", label: "Perp lens" },
  { to: "/markets", label: "Ladder markets" },
  { to: "/court", label: "Settlement court" },
  { to: "/portfolio", label: "Portfolio" },
  { to: "/underwrite", label: "Underwriter desk" },
  { to: "/agents", label: "Agent access" },
];

export function Layout({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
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
            Ballast<span>line</span>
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
          <WalletButton />
          <button
            className="btn secondary small nav-toggle"
            aria-expanded={open}
            aria-label="Toggle menu"
            onClick={() => setOpen((o) => !o)}
          >
            Menu
          </button>
        </div>
      </header>
      <main>
        <div className="container fade-in">{children}</div>
      </main>
      <footer className="footer">
        <div className="container">
          <div>
            <strong>Ballastline</strong>
            <p className="small" style={{ maxWidth: "46ch" }}>
              Protection with the most you can lose fixed up front. Devnet demonstration; not
              financial advice. Event contracts may be regulated in your country.
            </p>
          </div>
          <ul>
            <li>
              <a href={CONFIG.repo} target="_blank" rel="noreferrer">
                Source code
              </a>
            </li>
            <li>
              <a href={`${CONFIG.repo}/blob/main/docs/settler.md`} target="_blank" rel="noreferrer">
                How settlement works
              </a>
            </li>
            <li>
              <a
                href={`${CONFIG.repo}/blob/main/docs/lifecycle.md`}
                target="_blank"
                rel="noreferrer"
              >
                Devnet lifecycle record
              </a>
            </li>
          </ul>
          <ul>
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
      </footer>
    </div>
  );
}
