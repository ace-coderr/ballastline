import { Link } from "react-router-dom";
import { Card } from "../components/ui";

export function Home() {
  return (
    <div className="stack">
      <section className="hero">
        <h1>Protect against price swings. Know your worst case up front.</h1>
        <p className="lead">
          Fuel, gold, copper or SOL: tell us what you carry, and Ballastline builds a small set of
          protection tickets. What you pay is the most you can lose. Nothing can be liquidated.
        </p>
        <div className="row">
          <Link className="btn" to="/exposure">
            Work out your exposure
          </Link>
          <Link className="btn secondary" to="/hedge">
            Build a hedge
          </Link>
          <Link className="btn secondary" to="/markets">
            See live markets
          </Link>
        </div>
      </section>

      <div className="grid cols-2">
        <Card>
          <h2>The problem</h2>
          <p>
            Small businesses feel fuel and metal price swings straight in their margins, and the
            usual tool, a leveraged futures position, can wipe out the account on a bad day even
            when the business was right about the long run.
          </p>
          <ul className="small">
            <li>
              On 10 October 2025 about <strong>$19.16 billion</strong> of leveraged crypto positions
              were liquidated across roughly <strong>1.63 million traders</strong> in a single event
              (source: CoinGlass).
            </li>
            <li>
              In a study of Indian firms, <strong>38%</strong> of small and medium enterprises
              hedged foreign exchange risk, against <strong>68%</strong> of large firms (source:
              Goel, SenGupta and Das, 2025).
            </li>
          </ul>
          <p className="src-line">
            Both figures are quoted from the sources named. We do not show any statistic we cannot
            attribute.
          </p>
        </Card>
        <Card>
          <h2>What is different here</h2>
          <ul>
            <li>
              <strong>Capped loss.</strong> The cost of the tickets, shown before you buy, is the
              most you can lose.
            </li>
            <li>
              <strong>No liquidation.</strong> There is no margin to run out of.
            </li>
            <li>
              <strong>Plain units.</strong> Litres, grams and tonnes, not "notional".
            </li>
            <li>
              <strong>Honest settlement.</strong> Outcomes go through a bonded, disputable process
              with published evidence, not one admin key.
            </li>
            <li>
              <strong>Every number has a source and a time.</strong>
            </li>
          </ul>
        </Card>
      </div>

      <Card>
        <h2>How it works</h2>
        <ol className="steps">
          <li>
            <strong>Describe what you carry.</strong> For example 5,000 litres of diesel a month, or
            500 grams of gold.
          </li>
          <li>
            <strong>See your hedge.</strong> We pick a few price levels from a live ladder of yes/no
            markets and size the tickets so they pay more the further the price moves against you.
            You see the maximum cost, where it pays off, and what stays uncovered.
          </li>
          <li>
            <strong>Buy with one approval.</strong> The tickets are shares in PREDICT pm-AMM markets
            on Solana. After the market ends, the outcome is settled through the settlement court,
            and winning tickets pay 1 mock USDC each.
          </li>
        </ol>
      </Card>

      <Card>
        <h2>Why not just use a perp?</h2>
        <p>
          A leveraged perpetual can be liquidated before your view plays out and charges funding
          while you hold it. A ticket cannot be liquidated and its cost is fixed. A ladder is a
          rougher fit to your exposure than a perp, with steps in the payout, and a thin market can
          cost more than the quoted chance. The Hedge builder shows these trade-offs for your
          numbers.
        </p>
        <Link className="btn" to="/hedge">
          Try it with your numbers
        </Link>
      </Card>

      <p className="muted small">
        This is a devnet demonstration with mock USDC. It is not financial advice and not a
        regulated product. Event contracts may be restricted in your country.
      </p>
    </div>
  );
}
