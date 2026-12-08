"use strict";

/* ------------------------------------------------------------------ config
 * Deployment values are filled in by scripts/deploy.js (see
 * deployments/aevum.json). Until the contract is live, the page runs in
 * simulation + read-only mode and says so.
 */
const CONFIG = {
  chainId: 44005,
  chainIdHex: "0xABE5",
  chainName: "QDay Aevum Testnet",
  rpc: "https://rpc-test.qday.info",
  explorer: "https://explorer-test.qday.info",
  token: "0x456569838f1d43009A91ebA4263147Afd7233483",
  spendGate: "0x0000000000000000000000000000000000000000", // replaced after deploy
  deployBlock: 0, // replaced after deploy
  repo: "https://github.com/bearbaba/SpendGate",
};

const DECISIONS = ["NONE", "ALLOW", "REVIEW", "BLOCK"];
const REASONS = [
  "NONE", "OK", "INSUFFICIENT_EVIDENCE", "OWNER_APPROVAL_REQUIRED", "DAILY_CAP_REVIEW",
  "PAYEE_NOT_ALLOWLISTED", "EVIDENCE_CONTRADICTION", "NO_EVIDENCE", "EVIDENCE_DIGEST_MISMATCH",
  "DUPLICATE_EVIDENCE", "EVIDENCE_REUSED", "OVER_TX_CAP", "OVER_PURCHASE_CAP",
  "OWNER_APPROVED", "OWNER_REJECTED", "REVIEW_EXPIRED",
];
const STATUS = ["NONE", "ESCROWED", "RELEASED", "REFUNDED"];

const GATE_ABI = [
  "function createPayment(address payee, uint256 amount, bytes32 purchaseId, bytes32[] evidenceIds, bytes32 evidenceDigest) returns (uint256)",
  "function approve(uint256 paymentId)",
  "function reject(uint256 paymentId)",
  "function getPayment(uint256 paymentId) view returns (tuple(uint256 id, address agent, address payee, uint256 amount, bytes32 purchaseId, bytes32 evidenceDigest, uint256 evidenceCount, uint8 decision, uint8 reason, uint8 status, bool contradictionFlagged, uint256 createdAt, uint256 decidedAt, bytes32 prevReceiptHash, bytes32 receiptHash))",
  "function nextPaymentId() view returns (uint256)",
  "function owner() view returns (address)",
  "function computeEvidenceDigest(bytes32[] evidenceIds) pure returns (bytes32)",
  "event PaymentCreated(uint256 indexed paymentId, address indexed agent, address indexed payee, uint256 amount, bytes32 purchaseId, bytes32 evidenceDigest, uint256 evidenceCount)",
  "event DecisionRecorded(uint256 indexed paymentId, uint8 decision, uint8 reason, uint8 status, bytes32 evidenceDigest, bytes32 prevReceiptHash, bytes32 receiptHash, uint256 timestamp)",
];
const TOKEN_ABI = [
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
];

const deployed = CONFIG.spendGate !== "0x0000000000000000000000000000000000000000";
const readProvider = new ethers.JsonRpcProvider(CONFIG.rpc);
let walletProvider = null;
let signer = null;
let account = null;

const $ = (id) => document.getElementById(id);
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const fmt = (n) => ethers.formatUnits(n, 6);

function logLine(el, text, cls = "") {
  const span = document.createElement("span");
  if (cls) span.className = cls;
  span.textContent = text + "\n";
  el.appendChild(span);
  el.scrollTop = el.scrollHeight;
}

/* ------------------------------------------------------------ header links */
$("repoLink").href = CONFIG.repo;
$("contractLine").innerHTML = deployed
  ? `<span>SpendGate: <a href="${CONFIG.explorer}/address/${CONFIG.spendGate}" target="_blank" rel="noopener"><code>${CONFIG.spendGate}</code></a></span>
     <span>tUSD8: <a href="${CONFIG.explorer}/address/${CONFIG.token}" target="_blank" rel="noopener"><code>${short(CONFIG.token)}</code></a></span>
     <span><a href="${CONFIG.repo}" target="_blank" rel="noopener">Source &amp; tests on GitHub</a></span>`
  : `<span>Contract deployment pending faucet funding — simulation and policy below are final; live receipts appear here after <code>npm run deploy:aevum</code>.</span>`;

/* ------------------------------------------------------- simulation engine
 * A faithful mirror of SpendGate._evaluate for the demo policy. The contract
 * is the source of truth; this exists so anyone can see the three decisions
 * without a wallet.
 */
const POLICY = { perTxCap: 3.0, purchaseCap: 2.5, dailyCap: 10.0, approvalThreshold: 1.5, minEvidence: 2 };
const simState = { purchaseSpent: {}, windowReleased: 0, usedEvidence: new Set(), receipts: [], lastHash: ethers.ZeroHash };
let simCounter = 0;

function simEvidence(count, { duplicate = false } = {}) {
  const ids = [];
  for (let i = 0; i < count; i++) {
    simCounter += 1;
    ids.push(ethers.keccak256(ethers.toUtf8Bytes(`sim-evidence-${simCounter}`)));
  }
  if (duplicate && ids.length > 1) ids[1] = ids[0];
  return ids.sort();
}

function simEvaluate({ amount, purchase, ids }) {
  const digest = ethers.keccak256(ethers.solidityPacked(["bytes32[]"], [ids]));
  if (ids.length === 0) return { decision: "BLOCK", reason: "NO_EVIDENCE", digest };
  for (let i = 1; i < ids.length; i++) if (ids[i] <= ids[i - 1]) return { decision: "BLOCK", reason: "DUPLICATE_EVIDENCE", digest };
  for (const id of ids) if (simState.usedEvidence.has(id)) return { decision: "BLOCK", reason: "EVIDENCE_REUSED", digest };
  if (amount > POLICY.perTxCap) return { decision: "BLOCK", reason: "OVER_TX_CAP", digest };
  const committed = simState.purchaseSpent[purchase] || 0;
  if (committed + amount > POLICY.purchaseCap) return { decision: "BLOCK", reason: "OVER_PURCHASE_CAP", digest };
  if (ids.length < POLICY.minEvidence) return { decision: "REVIEW", reason: "INSUFFICIENT_EVIDENCE", digest };
  if (amount >= POLICY.approvalThreshold) return { decision: "REVIEW", reason: "OWNER_APPROVAL_REQUIRED", digest };
  if (simState.windowReleased + amount > POLICY.dailyCap) return { decision: "REVIEW", reason: "DAILY_CAP_REVIEW", digest };
  return { decision: "ALLOW", reason: "OK", digest };
}

function simRun(el, title, amount, purchase, ids) {
  const { decision, reason, digest } = simEvaluate({ amount, purchase, ids });
  const receiptHash = ethers.keccak256(
    ethers.solidityPacked(
      ["bytes32", "string", "string", "bytes32"],
      [simState.lastHash, decision, reason, digest]
    )
  );
  logLine(el, `▶ ${title}`, "dim");
  logLine(el, `  escrow ${amount.toFixed(2)} tUSD8 · purchase "${purchase}" · ${ids.length} evidence IDs`);
  logLine(el, `  evidence digest ${digest.slice(0, 18)}…`);
  if (decision === "ALLOW") {
    ids.forEach((id) => simState.usedEvidence.add(id));
    simState.purchaseSpent[purchase] = (simState.purchaseSpent[purchase] || 0) + amount;
    simState.windowReleased += amount;
    logLine(el, `  → ALLOW (OK): released to payee`, "ok");
  } else if (decision === "REVIEW") {
    ids.forEach((id) => simState.usedEvidence.add(id));
    simState.purchaseSpent[purchase] = (simState.purchaseSpent[purchase] || 0) + amount;
    logLine(el, `  → REVIEW (${reason}): funds stay in escrow for the owner`, "warn");
  } else {
    logLine(el, `  → BLOCK (${reason}): refunded to the agent in the same tx`, "bad");
  }
  logLine(el, `  receipt ${receiptHash.slice(0, 18)}… ← prev ${simState.lastHash.slice(0, 18)}…`, "dim");
  simState.lastHash = receiptHash;
  return decision;
}

document.querySelectorAll("[data-scenario]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const el = $("simLog");
    const kind = btn.dataset.scenario;
    if (kind === "allow") {
      simRun(el, "Clean invoice payment", 0.5, "invoice-1042", simEvidence(3));
    } else if (kind === "review") {
      simRun(el, "Large order, thin approval", 2.0, "big-order", simEvidence(3));
      logLine(el, "  owner reviews the evidence bundle, then approves → ALLOW (OWNER_APPROVED), 2.00 tUSD8 released", "ok");
    } else if (kind === "block") {
      simRun(el, "Split purchase, first half", 1.4, "split-order", simEvidence(3));
      simRun(el, "Split purchase, second half", 1.4, "split-order", simEvidence(3));
      logLine(el, "  each half is under the per-tx cap, but 1.40 + 1.40 = 2.80 > 2.50 cumulative purchase cap", "dim");
    }
    logLine(el, "", "");
  });
});

/* ------------------------------------------------------------ live receipts
 * Aevum's RPC rejects eth_getLogs ranges wider than 1,000 blocks, so events
 * are fetched in chunks from the deploy block.
 */
async function fetchEventsChunked(contract, filter, fromBlock) {
  const latest = await readProvider.getBlockNumber();
  const events = [];
  for (let start = fromBlock; start <= latest; start += 1000) {
    const end = Math.min(start + 999, latest);
    const chunk = await contract.queryFilter(filter, start, end);
    events.push(...chunk);
  }
  return events;
}

async function loadReceipts() {
  const status = $("logStatus");
  const body = $("receiptsBody");
  if (!deployed) {
    status.textContent = "Contract not deployed yet — receipts will load from Aevum Testnet after deployment. The simulation above uses the identical policy.";
    return;
  }
  try {
    status.textContent = "Reading DecisionRecorded events from the Aevum RPC…";
    const gate = new ethers.Contract(CONFIG.spendGate, GATE_ABI, readProvider);
    const created = await fetchEventsChunked(gate, gate.filters.PaymentCreated(), CONFIG.deployBlock);
    const decisions = await fetchEventsChunked(gate, gate.filters.DecisionRecorded(), CONFIG.deployBlock);
    const byId = {};
    for (const ev of created) {
      byId[ev.args.paymentId.toString()] = {
        amount: ev.args.amount,
        agent: ev.args.agent,
        payee: ev.args.payee,
      };
    }
    if (decisions.length === 0) {
      body.innerHTML = `<tr><td colspan="7" class="muted">No decisions on-chain yet. Run a payment to create the first receipt.</td></tr>`;
      status.textContent = `Contract live at ${short(CONFIG.spendGate)} · deploy block ${CONFIG.deployBlock} · no payments yet.`;
      return;
    }
    body.innerHTML = "";
    for (const ev of decisions.slice().reverse()) {
      const id = ev.args.paymentId.toString();
      const meta = byId[id] || {};
      const decision = DECISIONS[Number(ev.args.decision)];
      const reason = REASONS[Number(ev.args.reason)];
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${id}</td>
        <td><span class="pill pill-${decision}">${decision}</span></td>
        <td class="mono">${reason}</td>
        <td>${meta.amount !== undefined ? fmt(meta.amount) + " tUSD8" : "—"}</td>
        <td class="mono">${short(meta.agent)} → ${short(meta.payee)}</td>
        <td class="mono" title="${ev.args.receiptHash}">${ev.args.receiptHash.slice(0, 14)}…</td>
        <td><a href="${CONFIG.explorer}/tx/${ev.transactionHash}" target="_blank" rel="noopener">tx ↗</a></td>`;
      body.appendChild(tr);
    }
    status.textContent = `${decisions.length} decision receipt(s) loaded · latest block ${await readProvider.getBlockNumber()}`;
    await loadReviewQueue(gate);
  } catch (err) {
    status.textContent = `Could not read the chain: ${err.message}. Check the RPC (https://rpc-test.qday.info) and retry.`;
  }
}

async function loadReviewQueue(gateRead) {
  if (!account || !deployed) return;
  try {
    const ownerAddr = await gateRead.owner();
    const isOwner = ownerAddr.toLowerCase() === account.toLowerCase();
    $("ownerPanel").hidden = !isOwner;
    if (!isOwner) return;
    const queue = $("reviewQueue");
    queue.innerHTML = "";
    const next = Number(await gateRead.nextPaymentId());
    let found = 0;
    for (let id = 1; id < next; id++) {
      const p = await gateRead.getPayment(id);
      if (STATUS[Number(p.status)] !== "ESCROWED") continue;
      found += 1;
      const div = document.createElement("div");
      div.className = "review-item";
      div.innerHTML = `<span>#${id} · ${fmt(p.amount)} tUSD8 · ${short(p.agent)} → ${short(p.payee)} · <span class="mono">${REASONS[Number(p.reason)]}</span></span>
        <span class="actions">
          <button class="btn btn-allow" data-approve="${id}">Approve</button>
          <button class="btn btn-block" data-reject="${id}">Reject</button>
        </span>`;
      queue.appendChild(div);
    }
    if (found === 0) queue.innerHTML = `<p class="muted">No payments waiting for review.</p>`;
    queue.querySelectorAll("[data-approve]").forEach((b) => b.addEventListener("click", () => resolveReview(Number(b.dataset.approve), true)));
    queue.querySelectorAll("[data-reject]").forEach((b) => b.addEventListener("click", () => resolveReview(Number(b.dataset.reject), false)));
  } catch {
    /* read-only queue is best-effort */
  }
}

async function resolveReview(id, approve) {
  const el = $("payLog");
  try {
    const gate = new ethers.Contract(CONFIG.spendGate, GATE_ABI, signer);
    const tx = approve ? await gate.approve(id) : await gate.reject(id);
    logLine(el, `${approve ? "Approving" : "Rejecting"} payment #${id}… tx ${tx.hash}`, "dim");
    await tx.wait();
    logLine(el, `Payment #${id} ${approve ? "approved — funds released" : "rejected — funds refunded"}.`, approve ? "ok" : "bad");
    loadReceipts();
  } catch (err) {
    logLine(el, `Failed: ${err.shortMessage || err.message}`, "bad");
  }
}

$("refreshBtn").addEventListener("click", loadReceipts);

/* ------------------------------------------------------------------- wallet */
async function connectWallet() {
  const el = $("payLog");
  if (!window.ethereum) {
    logLine(el, "No injected wallet found. Install MetaMask (or any EIP-1193 wallet) to run live payments.", "warn");
    return;
  }
  try {
    walletProvider = new ethers.BrowserProvider(window.ethereum);
    const accounts = await walletProvider.send("eth_requestAccounts", []);
    account = accounts[0];
    const network = await walletProvider.getNetwork();
    if (Number(network.chainId) !== CONFIG.chainId) {
      try {
        await walletProvider.send("wallet_addEthereumChain", [
          {
            chainId: CONFIG.chainIdHex,
            chainName: CONFIG.chainName,
            nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
            rpcUrls: [CONFIG.rpc],
            blockExplorerUrls: [CONFIG.explorer],
          },
        ]);
      } catch (err) {
        logLine(el, `Please switch your wallet to ${CONFIG.chainName} (chain ${CONFIG.chainId}).`, "warn");
        return;
      }
    }
    signer = await walletProvider.getSigner();
    $("connectBtn").textContent = short(account);
    $("walletStatus").textContent = `Connected: ${account} on ${CONFIG.chainName}.`;
    $("payBtn").disabled = !deployed;
    if (!deployed) logLine(el, "Wallet connected. Live payments unlock once the contract address is configured after deployment.", "warn");
    loadReceipts();
  } catch (err) {
    logLine(el, `Connect failed: ${err.shortMessage || err.message}`, "bad");
  }
}
$("connectBtn").addEventListener("click", connectWallet);

/* ------------------------------------------------------------- live payment */
$("payForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const el = $("payLog");
  if (!signer) {
    logLine(el, "Connect your wallet first.", "warn");
    return;
  }
  try {
    const payee = $("payeeInput").value.trim();
    if (!ethers.isAddress(payee)) throw new Error("Enter a valid payee address.");
    const amount = ethers.parseUnits($("amountInput").value || "0", 6);
    const purchase = ethers.keccak256(ethers.toUtf8Bytes($("purchaseInput").value || "purchase"));
    const count = Math.max(0, Math.min(16, Number($("evidenceInput").value || 0)));
    let ids = [];
    for (let i = 0; i < count; i++) {
      ids.push(ethers.keccak256(ethers.toUtf8Bytes(`evidence-${Date.now()}-${i}-${Math.random()}`)));
    }
    ids.sort();
    if ($("dupInput").checked && ids.length > 1) ids[1] = ids[0];
    const digest = ethers.keccak256(ethers.solidityPacked(["bytes32[]"], [ids]));

    const token = new ethers.Contract(CONFIG.token, TOKEN_ABI, signer);
    const allowance = await token.allowance(account, CONFIG.spendGate);
    if (allowance < amount) {
      logLine(el, "Approving tUSD8 for escrow…", "dim");
      await (await token.approve(CONFIG.spendGate, ethers.MaxUint256)).wait();
    }
    const gate = new ethers.Contract(CONFIG.spendGate, GATE_ABI, signer);
    logLine(el, `Escrowing ${ethers.formatUnits(amount, 6)} tUSD8 with ${ids.length} evidence IDs…`, "dim");
    const tx = await gate.createPayment(payee, amount, purchase, ids, digest);
    logLine(el, `tx ${tx.hash}`, "dim");
    await tx.wait();
    const id = (await gate.nextPaymentId()) - 1n;
    const p = await gate.getPayment(id);
    const decision = DECISIONS[Number(p.decision)];
    const cls = decision === "ALLOW" ? "ok" : decision === "REVIEW" ? "warn" : "bad";
    logLine(el, `Payment #${id}: ${decision} (${REASONS[Number(p.reason)]}) — receipt ${p.receiptHash.slice(0, 18)}…`, cls);
    logLine(el, `Explorer: ${CONFIG.explorer}/tx/${tx.hash}`, "dim");
    loadReceipts();
  } catch (err) {
    logLine(el, `Failed: ${err.shortMessage || err.message}`, "bad");
  }
});

loadReceipts();
