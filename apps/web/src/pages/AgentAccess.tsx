import { useState } from "react";
import { Badge, Button, Card, ErrorState, Notice, Spinner, PageHeader } from "../components/ui";
import { CONFIG } from "../lib/config";
import { explorerTx, shortAddr } from "../lib/format";
import { useAsync } from "../lib/hooks";

const TOOLS: { name: string; paid: boolean; what: string }[] = [
  {
    name: "profile_exposure",
    paid: false,
    what: "Litres, grams or kilos into market units, dollars at the live price, a typical swing from real history, and the basis-risk caveat.",
  },
  {
    name: "list_ladders",
    paid: false,
    what: "Live strike ladders with each strike's market-implied chance and pool depth. Says plainly when none is live.",
  },
  {
    name: "quote_hedge",
    paid: true,
    what: "The priced hedge: which tickets, the exact on-chain cost (the most you can lose), payout, price impact and a payoff table.",
  },
  {
    name: "implied_distribution",
    paid: true,
    what: "The probability the markets put on each price band at expiry, next to the live spot.",
  },
  {
    name: "build_hedge_tx",
    paid: false,
    what: "Unsigned v0 transactions that buy the hedge for a wallet. Never signs or sends.",
  },
  {
    name: "get_positions",
    paid: false,
    what: "A wallet's tickets: open, awaiting settlement, won or lost, with mark-to-market and claimable winnings.",
  },
  {
    name: "get_settlement_status",
    paid: false,
    what: "Where each recent market is in settlement, with both price sources, freshness and the evidence hash.",
  },
  {
    name: "compare_with_perp",
    paid: false,
    what: "The same exposure as a Phoenix perp: liquidation price, funding, historical liquidation frequency.",
  },
];

/** Real paid calls made against the live deployment (devnet, 0.01 mock USDC each). */
const PROOF = [
  {
    when: "local, first paid call",
    tx: "2e97YBSTPg9Tf4EEarc5YnkFTkupYu3qSiCDaNPmRXiuFVxb3e4YZ3xP4NyTeBCoHudSoRW36WktWJtbtAWibj2h",
  },
  {
    when: "Vercel deployment, paid MCP call",
    tx: "3R1hDZMXdt7qmaAH3UmFYWFekoCKgqiyv1betD7zKPire3KeMsFy8sp6qn97c1Bb3ZLJ2vKJGzAF6Wh8MjAxDmBi",
  },
];

interface Health {
  ok: boolean;
  payments: string;
  priceMockUsdc: number;
  payTo: string;
  feePayer: string | null;
  tools: string[];
}

export function AgentAccess() {
  const mcp = `${CONFIG.api}/mcp`;
  const health = useAsync<Health>(async () => {
    const r = await fetch(`${CONFIG.api}/api/health`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()) as Health;
  }, []);

  const [free, setFree] = useState<string | null>(null);
  const [required, setRequired] = useState<string | null>(null);
  const [busy, setBusy] = useState<"free" | "paid" | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const tryFree = async () => {
    setBusy("free");
    setErr(null);
    try {
      const r = await fetch(
        `${CONFIG.api}/api/exposure?asset=WTI&quantity=5000&unit=L&direction=cost-rises`,
      );
      setFree(JSON.stringify(await r.json(), null, 2));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const tryPaid = async () => {
    setBusy("paid");
    setErr(null);
    try {
      const r = await fetch(
        `${CONFIG.api}/api/quote?asset=SOL&quantity=5&unit=SOL&direction=value-falls`,
      );
      setRequired(`HTTP ${r.status}\n` + JSON.stringify(await r.json(), null, 2));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const config = JSON.stringify(
    { mcpServers: { ballastline: { command: "npx", args: ["-y", "mcp-remote", mcp] } } },
    null,
    2,
  );

  return (
    <div className="stack">
      <>
        <PageHeader eyebrow="For agents" title="Agent access">
          Everything the app does is also available to software agents through an MCP server. An
          agent can profile an exposure, read the live ladders, price a hedge, build the unsigned
          transactions and check settlement, and it pays for the two priced answers per call with
          x402. Devnet only, mock USDC.
        </PageHeader>
      </>

      <Card>
        <h2>Connect</h2>
        <p className="muted small">MCP server (streamable HTTP, no sign-in):</p>
        <pre className="code">{mcp}</pre>
        <p className="muted small">
          For clients that only speak stdio, such as Claude Desktop, bridge it with mcp-remote:
        </p>
        <pre className="code">{config}</pre>
        <div className="row">
          {health.loading && !health.data && <Spinner label="Checking the service…" />}
          {health.data && (
            <>
              <Badge tone={health.data.payments === "enabled" ? "success" : "warning"}>
                payments {health.data.payments}
              </Badge>
              <span className="small muted">
                {health.data.priceMockUsdc} mock USDC per paid call, paid to{" "}
                {shortAddr(health.data.payTo)}; fees sponsored by{" "}
                {health.data.feePayer ? shortAddr(health.data.feePayer) : "n/a"}
              </span>
            </>
          )}
        </div>
        {health.error && (
          <ErrorState
            message={`Could not reach the API: ${health.error}`}
            onRetry={health.reload}
          />
        )}
      </Card>

      <Card>
        <h2>Tools</h2>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Tool</th>
                <th>Cost</th>
                <th>What it returns</th>
              </tr>
            </thead>
            <tbody>
              {TOOLS.map((t) => (
                <tr key={t.name}>
                  <td>
                    <code>{t.name}</code>
                  </td>
                  <td>{t.paid ? <Badge tone="info">0.01 mock USDC</Badge> : "free"}</td>
                  <td>{t.what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <h2>How a paid call works</h2>
        <ol className="small">
          <li>
            The agent calls <code>quote_hedge</code>. With no payment attached it gets the
            requirements back (amount, asset, who to pay).
          </li>
          <li>
            It builds a token transfer of 0.01 mock USDC, signs it, and retries the call with the
            payment in <code>_meta["x402/payment"]</code>. The same works over plain HTTP:{" "}
            <code>GET /api/quote</code> answers 402 and takes a <code>PAYMENT-SIGNATURE</code>{" "}
            header.
          </li>
          <li>
            The server checks the transaction, runs the quote, and only if the quote succeeds does
            it add its fee-payer signature and submit the payment. A failed call, for example when
            no ladder is live, costs nothing.
          </li>
        </ol>
        <p className="small muted">
          Real paid calls on devnet:{" "}
          {PROOF.map((p, i) => (
            <span key={p.tx}>
              {i > 0 && ", "}
              <a href={explorerTx(p.tx)} target="_blank" rel="noreferrer">
                {p.when}
              </a>
            </span>
          ))}
          . A runnable agent is in{" "}
          <a
            href={`${CONFIG.repo}/blob/main/scripts/src/agent-demo.ts`}
            target="_blank"
            rel="noreferrer"
          >
            scripts/src/agent-demo.ts
          </a>
          .
        </p>
      </Card>

      <div className="grid cols-2" style={{ alignItems: "start" }}>
        <Card>
          <h2>Try a free call</h2>
          <p className="muted small">Profile 5,000 litres of diesel, straight from your browser.</p>
          <Button onClick={() => void tryFree()} disabled={busy !== null}>
            {busy === "free" ? "Calling…" : "Call /api/exposure"}
          </Button>
          {free && <pre className="code">{free}</pre>}
        </Card>
        <Card>
          <h2>See a payment request</h2>
          <p className="muted small">
            Ask for a priced quote without paying. The server answers 402 with what it wants.
          </p>
          <Button variant="secondary" onClick={() => void tryPaid()} disabled={busy !== null}>
            {busy === "paid" ? "Calling…" : "Call /api/quote"}
          </Button>
          {required && <pre className="code">{required}</pre>}
        </Card>
      </div>
      {err && <Notice tone="warning">{err}</Notice>}

      <Notice tone="info" title="What this is not.">
        The x402 payments here are mock USDC on devnet. Nothing in the agent layer signs or sends a
        transaction for a user: <code>build_hedge_tx</code> returns unsigned transactions that the
        agent's own wallet must sign.
      </Notice>
    </div>
  );
}
