import { useReducer, type ReactNode } from "react";
import { DEMO_INVOICES } from "@aegispq/sdk";
import { runStory } from "./run";
import { EMPTY, tell, xlm, type Story } from "./story";

const REPO = "https://github.com/mevlanayalcin/aegispq-stellar";
const EXPLORER = "https://stellar.expert/explorer/testnet";

function Tx({ hash }: { hash?: string }) {
  if (!hash) return null;
  return (
    <a href={`${EXPLORER}/tx/${hash}`} target="_blank" rel="noreferrer">
      transaction
    </a>
  );
}

function Line({ state, children }: { state: State; children: ReactNode }) {
  return <li className={`line line--${state}`}>{children}</li>;
}

function Invoice({
  number,
  item,
  ledger,
  attempts,
}: {
  number: bigint;
  item: string;
  ledger?: number;
  attempts: [string, string][];
}) {
  return (
    <article className="invoice" aria-label={`Invoice ${number}`}>
      <header>
        <h2>Invoice {number.toString()}</h2>
        <span>sample</span>
      </header>
      <table>
        <tbody>
          <tr>
            <td>{item}</td>
            <td>1 XLM</td>
          </tr>
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Due once</th>
            <td>1 XLM</td>
          </tr>
        </tfoot>
      </table>
      <ul className="attempts">
        {attempts.length === 0 ? <li>No payment attempts yet</li> : null}
        {attempts.map(([who, what]) => (
          <li key={who}>
            <b>{who}</b> {what}
          </li>
        ))}
      </ul>
      {ledger ? (
        <p className="stamp">
          Paid
          <small>ledger {ledger}</small>
        </p>
      ) : null}
    </article>
  );
}

function crashAttempts({ crash }: Story): [string, string][] {
  const attempts: [string, string][] = [];
  if (crash.sentTx) attempts.push(["Agent A", crash.landedIn ? "paid, then died" : "sent it, then died"]);
  if (crash.takenOver) {
    attempts.push(["Agent B", crash.receipt ? "refused" : "is trying to pay"]);
  }
  return attempts;
}

function raceAttempts({ race }: Story): [string, string][] {
  if (!race.outcome) return race.started ? [["Agents A and B", "are paying now"]] : [];
  const { winner, loser } = race.outcome;
  return [
    [`Agent ${winner.worker}`, "paid"],
    [`Agent ${loser.worker}`, "refused"],
  ];
}

const SETUP = [
  ["accounts", "Fund three throwaway accounts"],
  ["vault", "Open your vault"],
  ["merchant", "Open the supplier's account"],
  ["approve", "The owner approves both invoices"],
  ["sessions", "Each agent gets a spending limit"],
  ["fund", "Put 4 XLM in the vault"],
] as const;

type State = "ahead" | "now" | "done" | "stop";

function progress(story: Story) {
  return (done: unknown, reached: unknown): State =>
    done ? "done" : reached ? (story.phase === "failed" ? "stop" : "now") : "ahead";
}

function Setup({ story }: { story: Story }) {
  const at = progress(story);
  return (
    <div className="setup">
      <h2>Setting up on Stellar Testnet</h2>
      <ol aria-live="polite">
        {SETUP.map(([id, label]) => (
          <Line key={id} state={at(story.setup[id]?.done, story.setup[id])}>
            {label} <Tx hash={story.setup[id]?.txHash} />
          </Line>
        ))}
      </ol>
    </div>
  );
}

function CrashLog({ story }: { story: Story }) {
  const at = progress(story);
  const { crash } = story;
  return (
    <div>
      <h2>An agent dies while paying</h2>
      <ol aria-live="polite">
        <Line state={at(crash.sentTx, story.vault)}>
          Agent A sends the payment <Tx hash={crash.sentTx} />
        </Line>
        <Line state={at(crash.killed, crash.sentTx)}>We kill agent A before it hears back</Line>
        <Line state={at(crash.landedIn, crash.killed)}>
          The payment lands anyway{crash.landedIn ? `, in ledger ${crash.landedIn}` : ""}
        </Line>
        <Line state={at(crash.receipt, crash.takenOver)}>
          Agent B takes over, knows nothing about A, and tries to pay
        </Line>
        <Line state={at(crash.receipt, false)}>
          The vault answers: already paid. B reads the receipt and stops
        </Line>
      </ol>
    </div>
  );
}

function RaceLog({ story }: { story: Story }) {
  const at = progress(story);
  const { outcome, started } = story.race;
  return (
    <div>
      <h2>Two agents pay at once</h2>
      <ol aria-live="polite">
        <Line state={at(outcome, started)}>Agents A and B both send a payment</Line>
        <Line state={at(outcome, false)}>
          {outcome ? (
            <>
              Agent {outcome.winner.worker} pays in ledger {outcome.winner.ledger}{" "}
              <Tx hash={outcome.winner.txHash} />
            </>
          ) : (
            "One of them pays"
          )}
        </Line>
        <Line state={at(outcome, false)}>
          {outcome ? (
            <>
              Agent {outcome.loser.worker} is refused in ledger {outcome.loser.ledger}{" "}
              <Tx hash={outcome.loser.txHash} />
            </>
          ) : (
            "The ledger refuses the other"
          )}
        </Line>
      </ol>
    </div>
  );
}

function Verdict({ story }: { story: Story }) {
  if (story.phase === "failed") {
    return (
      <p className="verdict" role="alert">
        The run stopped: {story.error}. Testnet is sometimes busy. Run it again.
      </p>
    );
  }
  if (!story.totals || !story.vault) return null;
  return (
    <p className="verdict" role="status">
      Four attempts, two payments. {xlm(story.totals.spent)} left{" "}
      <a href={`${EXPLORER}/contract/${story.vault}`} target="_blank" rel="noreferrer">
        your vault
      </a>{" "}
      and the supplier has {xlm(story.totals.received)}.
    </p>
  );
}

export default function App() {
  const [story, dispatch] = useReducer(tell, EMPTY);
  const { crash, race, phase } = story;
  return (
    <>
      <header className="top">
        <span>AegisPQ</span>
        <a href={REPO}>Source code</a>
      </header>
      <main>
        <section className="intro">
          <h1>Pay each invoice once</h1>
          <div>
            <p className="lede">
              An AI agent sends a payment and crashes. Did the money go out? Its replacement cannot
              know, and paying again could mean paying twice. This vault on Stellar knows, and it
              only pays an invoice once.
            </p>
            <button
              type="button"
              disabled={phase === "running"}
              onClick={() => void runStory(dispatch)}
            >
              {phase === "running"
                ? "Running on Testnet"
                : phase === "idle"
                  ? "Kill an agent mid-payment"
                  : "Run it again"}
            </button>
            {phase === "idle" || phase === "running" ? (
              <p className="aside">Takes about 40 seconds. No wallet needed.</p>
            ) : (
              <Verdict story={story} />
            )}
          </div>
          <Setup story={story} />
        </section>

        <section className="scene">
          <Invoice
            number={DEMO_INVOICES.crash}
            item="GPU hours, December"
            ledger={crash.landedIn}
            attempts={crashAttempts(story)}
          />
          <CrashLog story={story} />
        </section>
        <section className="scene">
          <Invoice
            number={DEMO_INVOICES.race}
            item="Object storage, December"
            ledger={race.outcome?.winner.ledger}
            attempts={raceAttempts(story)}
          />
          <RaceLog story={story} />
        </section>

        <section className="notes">
          <div>
            <h2>Why not check first?</h2>
            <p>
              Checking and paying are two steps, and another agent can pay in between. The vault marks
              the invoice paid and moves the money in one transaction. If either part fails, neither
              happens.
            </p>
          </div>
          <div>
            <h2>What can an agent do?</h2>
            <p>
              Pay an invoice the owner approved, to that supplier, for that amount, within its limit.
              The owner approves with two signatures, one of them ML-DSA, which is designed to hold up
              against quantum computers. An agent never has those keys.
            </p>
          </div>
          <div>
            <h2>What is missing?</h2>
            <p>
              The contracts have not been audited and run on Testnet only. Each vault holds one token,
              and only XLM has been tried. The <a href={REPO}>README</a> lists the contract addresses,
              costs and remaining limits.
            </p>
          </div>
        </section>
      </main>
    </>
  );
}
