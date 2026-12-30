/**
 * Panel 1 — live two-agent race on Testnet.
 *
 * Deploys a fresh vault from throwaway keys made in this tab and lets two
 * agents pay the same invoice at once. The steps, result and explorer links
 * come from the SDK's live run; the panel only renders what it reports.
 */

import { useRef, useState } from "react";
import { runLiveRace } from "@aegispq/sdk";
import type { RaceResult, RaceStep } from "@aegispq/sdk";
import { explorerContract, explorerTransaction } from "../data";
import { formatUnits, shorten } from "../format";
import { Banner, Chip, ExternalLink, Mono, Panel, Stat } from "../ui";

function elapsedSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

export function LiveRace() {
  const [steps, setSteps] = useState<RaceStep[]>([]);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<RaceResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const runId = useRef(0);

  async function start() {
    const id = runId.current + 1;
    runId.current = id;
    setSteps([]);
    setResult(null);
    setError(null);
    setRunning(true);
    try {
      const next = await runLiveRace({
        onStep: (step) => {
          if (id !== runId.current) return;
          setSteps((current) => {
            const index = current.findIndex((item) => item.id === step.id);
            if (index === -1) return [...current, step];
            const copy = current.slice();
            const previous = current[index];
            copy[index] = previous ? { ...previous, ...step } : step;
            return copy;
          });
        },
      });
      if (id !== runId.current) return;
      setResult(next);
    } catch (cause) {
      if (id !== runId.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (id === runId.current) setRunning(false);
    }
  }

  return (
    <Panel
      index="01"
      title="Race two agents on Testnet"
      kicker="Deploys your own vault, then two agents pay the same invoice at the same moment. One payment lands. The other is refused on the ledger."
    >
      <div className="row row--wrap">
        <button
          type="button"
          className="primary"
          disabled={running}
          onClick={() => {
            void start();
          }}
        >
          {running ? "Racing on Testnet..." : "Deploy a vault and race"}
        </button>
        <span className="note">
          About a minute. No wallet: throwaway Testnet keys are made in this tab and funded by
          Friendbot.
        </span>
      </div>

      {error ? (
        <Banner tone="bad" title="Race failed">
          {error}
        </Banner>
      ) : null}

      {result ? (
        <div className="readout">
          <div className="race-cards">
            <div className="callout ok race-card">
              <div className="row row--between row--wrap">
                <span className="callout__head">Agent {result.winner.worker}</span>
                <Chip tone="ok">PAID</Chip>
              </div>
              <p className="callout__body">
                ledger <Mono>{result.winner.ledger}</Mono> · fee{" "}
                <Mono>{result.winner.feeStroops}</Mono> stroops
              </p>
              <ExternalLink href={explorerTransaction(result.winner.txHash)}>
                transaction
              </ExternalLink>
            </div>
            <div className="callout no race-card">
              <div className="row row--between row--wrap">
                <span className="callout__head">Agent {result.loser.worker}</span>
                <Chip tone="bad">REFUSED</Chip>
              </div>
              <p className="callout__body">
                {result.loser.contractError === 22
                  ? "AlreadyPaid (#22)"
                  : "Refused on the ledger"}
              </p>
              <p className="callout__body">
                ledger <Mono>{result.loser.ledger}</Mono> · fee{" "}
                <Mono>{result.loser.feeStroops}</Mono> stroops
              </p>
              <ExternalLink href={explorerTransaction(result.loser.txHash)}>
                transaction
              </ExternalLink>
            </div>
          </div>

          <div className="stats stats--four">
            <Stat
              label="Vault spent"
              value={<Mono>{formatUnits(BigInt(result.spentStroops))} XLM</Mono>}
            />
            <Stat
              label="Merchant received"
              value={<Mono>{formatUnits(BigInt(result.merchantBalanceStroops))} XLM</Mono>}
            />
            <Stat
              label={`Agent ${result.loser.worker} recovered the receipt`}
              value={result.recovered ? "yes" : "no"}
              tone={result.recovered ? "ok" : "bad"}
            />
            <Stat
              label="Elapsed"
              value={<Mono>{elapsedSeconds(result.elapsedMs)}</Mono>}
            />
          </div>

          <span className="note">
            vault{" "}
            <ExternalLink href={explorerContract(result.vault)}>
              <Mono>{result.vault}</Mono>
            </ExternalLink>
          </span>
        </div>
      ) : null}

      {steps.length > 0 ? (
        <ol className="race-steps" aria-live="polite">
          {steps.map((step) => (
            <li key={step.id} className="race-step">
              <Chip tone={step.status === "done" ? "ok" : running ? "info" : "bad"}>
                {step.status === "done" ? "done" : running ? "running" : "stopped"}
              </Chip>
              <div className="race-step__body">
                <span className="race-step__label">{step.label}</span>
                {step.detail ? (
                  <span className="note break">
                    <Mono>{step.detail}</Mono>
                  </span>
                ) : null}
                {step.txHash ? (
                  <span className="note">
                    tx{" "}
                    <ExternalLink href={explorerTransaction(step.txHash)}>
                      <Mono>{shorten(step.txHash, 10, 6)}</Mono>
                    </ExternalLink>
                    {step.ledger ? (
                      <>
                        {" "}· ledger <Mono>{step.ledger}</Mono>
                      </>
                    ) : null}
                  </span>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </Panel>
  );
}
