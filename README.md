# SpendGate — Evidence-Gated Stablecoin Payments for AI Agents

**Built for [Aevum Builder Challenge #1](https://qday.io/builder-challenge) (QDay) · Track: Native AI Assistants**
**Network: QDay Aevum Testnet (chain 44005) · Token: tUSD8 · Build window: 16 Nov – 11 Dec 2026**

> Your agent wants to spend. SpendGate checks the evidence first.

![SpendGate dashboard — live gate activity on Aevum Testnet](docs/screenshots/overview.png)

The live dashboard at **[bearbaba.github.io/SpendGate](https://bearbaba.github.io/SpendGate/)** is a sidebar app shell over the real contract: gate KPIs, a decision-mix chart, a payments table with a per-payment evidence file (decision timeline, evidence IDs, receipt link, explorer links), policy & budget gauges read from `policies(agent)`, the full receipt hash chain with **in-browser chain verification**, and a demo runner with an animated gate for the ALLOW / REVIEW / BLOCK scenarios plus real testnet payments via wallet.

AI agents that hold stablecoins can pay the wrong invoice, pay it twice, or split one large purchase into many small payments that slip under per-transaction limits. SpendGate is a payment gate that sits between the agent and the payee: the agent locks tUSD8 in escrow together with a bundle of evidence IDs, and the contract evaluates the bundle against the agent's policy **before** any money moves. Every payment gets one of three decisions, recorded in a hash-chained on-chain evidence log.

## The three decisions

| Decision | Meaning | Funds |
|---|---|---|
| **ALLOW** | Evidence and budgets check out | Released to the payee |
| **REVIEW** | A human should look | Held in escrow until the owner approves (release) or rejects (refund) |
| **BLOCK** | A hard rule failed | Refunded to the agent in the same transaction |

### Hard rules → BLOCK

- No evidence, an evidence digest that does not match the bundle, duplicate evidence IDs, or evidence already spent by another payment
- Amount above the agent's per-transaction cap
- **Cumulative spend for the same `purchaseId` above the purchase cap** — many small payments for one purchase still add up, which closes the split-payment bypass that per-transaction limits miss

### Soft rules → REVIEW

- Fewer distinct evidence IDs than the policy minimum (the agent can add evidence; the payment re-evaluates and releases automatically once the bundle is complete — evidence can be added but never swapped out)
- Amount at or above the owner-approval threshold
- The agent's rolling 24h released total would pass its daily cap
- Payee not on the agent's allowlist (when enabled)
- A verifier flagged contradictory evidence

### The evidence log

Every decision emits a `DecisionRecorded` event and stores a receipt whose hash chains to the previous receipt:

```
receiptHash = keccak256(prevReceiptHash, paymentId, decision, reason,
                        evidenceDigest, amount, payee, agent, decidedAt)
```

Anyone can recompute the chain from public events (`computeReceiptHash` is exposed on-chain), so the audit trail of agent spending cannot be quietly rewritten. Blocked payments do not consume evidence or purchase budget, so an agent can correct a bundle and retry. Stale reviews expire back to the agent after a timeout (default 3 days). The owner manages policies and review decisions but **can never redirect escrowed funds anywhere except the original payee or back to the agent** — there is no withdrawal function.

## Architecture

```
 AI agent ──createPayment(payee, amount, purchaseId, evidenceIds[], digest)──▶ SpendGate (Aevum Testnet)
                                                                                  │  pulls tUSD8 into escrow
                                                                                  │  evaluates evidence + budgets
                          ┌───────────────────────────────────────────────────────┤
                          ▼ ALLOW              ▼ REVIEW              ▼ BLOCK    │
                       payee              escrow held          refund agent ◀──┘
                                             │ owner approve ──▶ payee
                                             │ owner reject / timeout ──▶ agent
                                             │ agent addEvidence ──▶ re-evaluate
 Every transition ──▶ DecisionRecorded event + hash-chained receipt (evidence log)
```

- **`contracts/SpendGate.sol`** — the gate: agent policies, escrow, evidence/budget evaluation, review resolution, contradiction flags, receipt chain. Zero external Solidity dependencies; hand-rolled reentrancy guard; Shanghai-safe bytecode (no Cancun opcodes).
- **`contracts/MockUSD8.sol`** — local tUSD8 stand-in (6 decimals, open mint) for tests only.
- **`docs/`** — static frontend (no build step, self-hosted ethers + fonts): sidebar dashboard reading totals, policy, payments and the receipt chain live from the Aevum RPC, in-browser receipt-chain verification, a policy simulation anyone can run without a wallet, and live payment + owner-review flows via MetaMask. If the RPC is unreachable it falls back to the verified demo snapshot and says so.
- **`scripts/`** — `deploy.js` (deploy + register demo agent), `demo.js` (six-payment evidence run), `check.js` (read-only status).

## Deployment (Aevum Testnet)

<!-- DEPLOYMENT:BEGIN -->
| Item | Value |
|---|---|
| SpendGate | [`0x0C2ce5EC0908090289F9a8c24e25c4785C9D6d3c`](https://explorer-test.qday.info/address/0x0C2ce5EC0908090289F9a8c24e25c4785C9D6d3c) (block 5,166,794) |
| Deploy tx | [`0xb612e710…26c654`](https://explorer-test.qday.info/tx/0xb612e7103eda055a8b1f0678c38ba94996fd3ac4b9443876bb2c98793326c654) |
| Demo run | Six payments exercising every decision path — tx hashes in [`DEMO_EVIDENCE.md`](DEMO_EVIDENCE.md): 4.20 tUSD8 released, 2.15 refunded, escrow ends at 0 |
| Companion | PayeeGate (Confirmation-of-Payee escrow): [`0x1fbD28FB3611ECfe03E6B4E5769FbdCf23c83703`](https://explorer-test.qday.info/address/0x1fbD28FB3611ECfe03E6B4E5769FbdCf23c83703) |
| tUSD8 | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |
| Chain / RPC / Explorer | 44005 · `https://rpc-test.qday.info` · [explorer-test.qday.info](https://explorer-test.qday.info) |
| Live demo | https://bearbaba.github.io/SpendGate/ |
| Demo video | [spendgate-demo-v2.mp4 (2:28)](https://github.com/bearbaba/SpendGate/releases/download/v1.0.0/spendgate-demo-v2.mp4) — release [v1.0.0](https://github.com/bearbaba/SpendGate/releases/tag/v1.0.0) |
<!-- DEPLOYMENT:END -->

Explorer contract verification is not available on Aevum yet (per the starter kit), so this repo is the verified source: the deployed bytecode is compiled from `contracts/SpendGate.sol` at the commit linked in the submission, and `DEMO_EVIDENCE.md` lists the transactions that exercise every decision path.

## Run it yourself

Prerequisites: Node 20+ and npm. No funds needed for tests or the simulation.

```bash
git clone https://github.com/bearbaba/SpendGate.git
cd SpendGate
npm install
npm test          # 32 tests: ALLOW / REVIEW / BLOCK, adversarial cases, receipt chain
```

### Frontend (simulation + live receipts)

Open `docs/index.html` in a browser, or serve it:

```bash
npx serve docs    # or: python3 -m http.server -d docs 8000
```

The simulation mirrors the contract policy in the browser. The evidence log reads real `DecisionRecorded` events from the Aevum RPC in ≤1,000-block chunks (the RPC's `eth_getLogs` limit). Connect MetaMask on chain 44005 to send live payments; the contract owner additionally sees the review queue.

Docker alternative:

```bash
docker build -t spendgate . && docker run -p 8080:80 spendgate
```

### Deploy to Aevum Testnet

1. Add Aevum Testnet to your wallet (chain 44005, RPC `https://rpc-test.qday.info`).
2. Claim test tokens: QDay Discord `/faucet` (1 tQDAY + 5 tUSD8, recommended) or https://faucet.qday.info.
3. Point the scripts at a **testnet-only** key (never commit keys):

```bash
export AEVUM_OWNER_KEY=0x...   # deployer / contract owner
export AEVUM_AGENT_KEY=0x...   # demo agent
npm run deploy:aevum           # deploys SpendGate, registers the demo agent
npm run demo:aevum             # runs the six-payment evidence demo
npm run check:aevum            # read-only status
```

Key files are also supported (`AEVUM_OWNER_KEY_FILE`, `AEVUM_AGENT_KEY_FILE`) — see `hardhat.config.js`. Transactions are sent as legacy type-0 at 1 gwei, matching Aevum tooling, and the compiler targets the Shanghai EVM (`evmVersion: "shanghai"`) because Aevum rejects Cancun opcodes at runtime.

## Demo script (what `demo:aevum` proves on-chain)

Sized to fit a 5 tUSD8 testnet faucet budget; total released 4.20 tUSD8, refunded 2.15, escrow ends at 0:

1. **ALLOW** 0.50 — clean evidence, under all caps
2. **ALLOW** 1.40 — first half of a split purchase
3. **BLOCK** 1.40 — second half: cumulative 2.80 > 2.50 purchase cap (split-payment bypass closed)
4. **BLOCK** 0.75 — duplicate evidence IDs
5. **REVIEW** 2.00 — above the 1.50 approval threshold → owner approves → released
6. **REVIEW** 0.30 — only 1 evidence ID → agent adds evidence → auto ALLOW

Demo policy: per-tx cap 3.00 · purchase cap 2.50 · daily cap 10.00 · approval threshold 1.50 · minimum 2 evidence IDs · allowlist off.

## Tests

`npm test` — 32 tests, all passing. Coverage includes the adversarial cases:

- duplicate evidence, digest mismatch, evidence reuse across payments, evidence-swap attempts on `addEvidence`
- split-payment cumulative-cap block; blocked payments leave evidence and budget untouched for a corrected retry
- double-release impossibility, escrow invariant (`balance == totalEscrowed`), pause that never traps escrowed funds
- receipt hash chain recomputation from public fields
- contradiction flagging (escrowed and post-release), review expiry, access control

## Security notes

- Checks-effects-interactions with a reentrancy guard on every fund-moving entry point; escrow accounting is tracked in `totalEscrowed` and asserted in tests.
- Evidence reservations are ownership-tracked (`evidenceOwner`), so a refund can only free evidence that the refunded payment itself reserved.
- Policy evaluation is deterministic and fully on-chain: no off-chain oracle can flip a decision. Verifiers can only *flag* contradictions (forcing REVIEW); only the owner resolves reviews, and only toward the original payee or back to the agent.
- Amounts are tUSD8 base units (6 decimals) end to end; the contract reads no prices.

## Technologies

Solidity 0.8.26 (Shanghai) · Hardhat 2 + ethers v6 · tUSD8 (ERC-20, 6 decimals) on QDay Aevum Testnet · vanilla HTML/CSS/JS frontend (ethers v6 via CDN, no build step) · GitHub Pages · Docker (nginx static)

## Originality & credits

SpendGate was written from scratch during the challenge build window (16 Nov – 11 Dec 2026) for this submission. The design carries forward the author's own earlier research on evidence-gated agent spending (SpendProof), reimplemented here as a standalone on-chain product for Aevum: the evidence-bundle evaluation, cumulative purchase budget, and hash-chained receipts are new code in this repository. Third-party dependencies: Hardhat, ethers, Chai (dev-only, MIT) and the ethers v6 CDN bundle in the frontend (MIT). Network parameters follow the official [Aevum starter kit docs](https://aevum-starter-kit.vercel.app/docs).

## License

MIT — see `LICENSE`.
