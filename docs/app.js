"use strict";

/* ======================================================================
   SpendGate app shell — sidebar UI over the live Aevum Testnet contract.
   Data strategy: read everything from chain (totals, policy, payments,
   DecisionRecorded events, evidence IDs). If the RPC is unreachable the
   page falls back to the verified 2026-12-08 demo snapshot below and
   says so in the header chip.
   ====================================================================== */

const RPC_OVERRIDE = new URLSearchParams(location.search).get("rpc");
const CONFIG = {
  chainId: 44005,
  chainIdHex: "0xABE5",
  chainName: "QDay Aevum Testnet",
  rpc: RPC_OVERRIDE || "https://rpc-test.qday.info",
  explorer: "https://explorer-test.qday.info",
  token: "0x456569838f1d43009A91ebA4263147Afd7233483",
  spendGate: "0x0C2ce5EC0908090289F9a8c24e25c4785C9D6d3c",
  deployBlock: 5166794,
  repo: "https://github.com/bearbaba/SpendGate",
  owner: "0x5ca25dEE4373049BC99767Ea64644FC97a2b9CF0",
  demoAgent: "0xFC9eD9C21195177759Ff17cf8B89E16C8599401b",
  demoPayee: "0x1d60F820e7A7466648C0CBCDBA1C037008D1581f",
};

const DECISIONS = ["NONE", "ALLOW", "REVIEW", "BLOCK"];
const REASONS = [
  "NONE", "OK", "INSUFFICIENT_EVIDENCE", "OWNER_APPROVAL_REQUIRED", "DAILY_CAP_REVIEW",
  "PAYEE_NOT_ALLOWLISTED", "EVIDENCE_CONTRADICTION", "NO_EVIDENCE", "EVIDENCE_DIGEST_MISMATCH",
  "DUPLICATE_EVIDENCE", "EVIDENCE_REUSED", "OVER_TX_CAP", "OVER_PURCHASE_CAP",
  "OWNER_APPROVED", "OWNER_REJECTED", "REVIEW_EXPIRED",
];
const STATUS = ["NONE", "ESCROWED", "RELEASED", "REFUNDED"];

const REASON_TEXT = {
  OK: "Evidence and budgets passed every rule. Funds released to the payee.",
  INSUFFICIENT_EVIDENCE: "Fewer distinct evidence IDs than the policy minimum. Funds held in escrow — the agent can add evidence and the payment re-evaluates automatically.",
  OWNER_APPROVAL_REQUIRED: "Amount is at or above the owner-approval threshold. Funds held in escrow for a human decision.",
  DAILY_CAP_REVIEW: "The agent's rolling 24h released total would pass its daily cap. Routed to human review.",
  PAYEE_NOT_ALLOWLISTED: "Payee is not on the agent's allowlist. Routed to human review.",
  EVIDENCE_CONTRADICTION: "A verifier flagged contradictory evidence. Held until the owner clears the flag.",
  NO_EVIDENCE: "The payment carried no evidence at all. Hard rule — refunded instantly.",
  EVIDENCE_DIGEST_MISMATCH: "The evidence bundle does not hash to the claimed digest. Hard rule — refunded instantly.",
  DUPLICATE_EVIDENCE: "The same evidence ID appeared twice in one bundle. Hard rule — refunded instantly.",
  EVIDENCE_REUSED: "Evidence already spent by another payment. Hard rule — refunded instantly.",
  OVER_TX_CAP: "Amount above the per-transaction cap. Hard rule — refunded instantly.",
  OVER_PURCHASE_CAP: "Cumulative spend for this purchase would pass the purchase cap. Splitting a payment into halves does not bypass it. Hard rule — refunded instantly.",
  OWNER_APPROVED: "The owner reviewed the evidence bundle and approved. Escrow released to the payee.",
  OWNER_REJECTED: "The owner reviewed and rejected. Escrow refunded to the agent, evidence freed.",
  REVIEW_EXPIRED: "The review timed out with no owner decision. Escrow refunded to the agent.",
};

const GATE_ABI = [
  "function createPayment(address payee, uint256 amount, bytes32 purchaseId, bytes32[] evidenceIds, bytes32 evidenceDigest) returns (uint256)",
  "function approve(uint256 paymentId)",
  "function reject(uint256 paymentId)",
  "function getPayment(uint256 paymentId) view returns (tuple(uint256 id, address agent, address payee, uint256 amount, bytes32 purchaseId, bytes32 evidenceDigest, uint256 evidenceCount, uint8 decision, uint8 reason, uint8 status, bool contradictionFlagged, uint256 createdAt, uint256 decidedAt, bytes32 prevReceiptHash, bytes32 receiptHash))",
  "function getEvidenceIds(uint256 paymentId) view returns (bytes32[])",
  "function nextPaymentId() view returns (uint256)",
  "function totalEscrowed() view returns (uint256)",
  "function totalReleased() view returns (uint256)",
  "function totalRefunded() view returns (uint256)",
  "function lastReceiptHash() view returns (bytes32)",
  "function owner() view returns (address)",
  "function paused() view returns (bool)",
  "function reviewTimeout() view returns (uint256)",
  "function policies(address agent) view returns (bool registered, uint256 perTxCap, uint256 purchaseCap, uint256 dailyCap, uint256 approvalThreshold, uint8 minEvidence, bool allowlistEnabled)",
  "function currentWindowReleased(address agent) view returns (uint256)",
  "function computeReceiptHash(bytes32 prevReceiptHash, uint256 paymentId, uint8 decision, uint8 reason, bytes32 evidenceDigest, uint256 amount, address payee, address agent, uint256 decidedAt) pure returns (bytes32)",
  "event PaymentCreated(uint256 indexed paymentId, address indexed agent, address indexed payee, uint256 amount, bytes32 purchaseId, bytes32 evidenceDigest, uint256 evidenceCount)",
  "event DecisionRecorded(uint256 indexed paymentId, uint8 decision, uint8 reason, uint8 status, bytes32 evidenceDigest, bytes32 prevReceiptHash, bytes32 receiptHash, uint256 timestamp)",
];
const TOKEN_ABI = [
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
];

/* Friendly labels for the six verified demo payments (matched by id when
   the agent is the demo agent; live data always wins for amounts/verdicts). */
const DEMO_LABELS = {
  1: { title: "Clean invoice payment", purchase: "invoice-1042" },
  2: { title: "Split purchase — part 1", purchase: "split-order" },
  3: { title: "Split purchase — part 2 (blocked)", purchase: "split-order" },
  4: { title: "Duplicate evidence attempt", purchase: "duplicate-evidence" },
  5: { title: "Large order — owner approved", purchase: "big-order" },
  6: { title: "Thin evidence — topped up", purchase: "thin-evidence" },
};

/* Verified snapshot of the 2026-12-08 demo run (fallback if RPC is down). */
const SNAPSHOT = {
  block: 5169484,
  totals: { released: 4.2, escrowed: 0, refunded: 2.15 },
  head: "0xc8491155f04863dd99f9f38af385396ca780c3cb6bbeee15d77a65fd86d7aace",
  policy: { perTxCap: 3.0, purchaseCap: 2.5, dailyCap: 10.0, approvalThreshold: 1.5, minEvidence: 2, allowlistEnabled: false },
  windowReleased: 4.2,
  payments: [
    { id: 1, amount: 0.5, decision: "ALLOW", reason: "OK", status: "RELEASED", evidenceCount: 3, createdAt: 1796702930, tx: "0x839b465cdfc434290eaa144804a7076da6e4c80804a94740a7e2cb9a2a03b3a5" },
    { id: 2, amount: 1.4, decision: "ALLOW", reason: "OK", status: "RELEASED", evidenceCount: 3, createdAt: 1796702935, tx: "0x86b650a47949e30d60663890e1f3de91d7c9a2fe2ff63815dd6feddd86f26f85" },
    { id: 3, amount: 1.4, decision: "BLOCK", reason: "OVER_PURCHASE_CAP", status: "REFUNDED", evidenceCount: 3, createdAt: 1796702939, tx: "0x61e639c8f6b0f85d3c2afb84a9e54c5adc12d85ea2cff50a1f0f50b571f5bf5f" },
    { id: 4, amount: 0.75, decision: "BLOCK", reason: "DUPLICATE_EVIDENCE", status: "REFUNDED", evidenceCount: 2, createdAt: 1796702945, tx: "0x1e8cd5c4bc939de165ec087440178210edd91718fc136de9d3222757e5de0cb0" },
    { id: 5, amount: 2.0, decision: "ALLOW", reason: "OWNER_APPROVED", status: "RELEASED", evidenceCount: 3, createdAt: 1796702949, tx: "0x497e80ec8f89021cd1f629f4d22ec03e81ef8bf463b04fe62206f07b2e66a7e1" },
    { id: 6, amount: 0.3, decision: "ALLOW", reason: "OK", status: "RELEASED", evidenceCount: 3, createdAt: 1796702958, tx: "0x8140b0da3b1fa14e4d03d9130769e57e187e86e7be6073374aa98d5cb268525d" },
  ],
  receipts: [
    { paymentId: 1, decision: "ALLOW", reason: "OK", status: "RELEASED", ts: 1796702930, prev: "0x0000000000000000000000000000000000000000000000000000000000000000", hash: "0xbf4c0bfcf07e4891a80d14b63664eaf889822e8050ea3aa8adc328e061cc0955", tx: "0x839b465cdfc434290eaa144804a7076da6e4c80804a94740a7e2cb9a2a03b3a5" },
    { paymentId: 2, decision: "ALLOW", reason: "OK", status: "RELEASED", ts: 1796702935, prev: "0xbf4c0bfcf07e4891a80d14b63664eaf889822e8050ea3aa8adc328e061cc0955", hash: "0xbeb953a6ba6ca44315eaeb999665dcace22d02ddebd857c948fd574e5f9ec383", tx: "0x86b650a47949e30d60663890e1f3de91d7c9a2fe2ff63815dd6feddd86f26f85" },
    { paymentId: 3, decision: "BLOCK", reason: "OVER_PURCHASE_CAP", status: "REFUNDED", ts: 1796702939, prev: "0xbeb953a6ba6ca44315eaeb999665dcace22d02ddebd857c948fd574e5f9ec383", hash: "0x3ebea6d9139af8ff67c233c269def34168ac59c7a167f6f847885680151695a1", tx: "0x61e639c8f6b0f85d3c2afb84a9e54c5adc12d85ea2cff50a1f0f50b571f5bf5f" },
    { paymentId: 4, decision: "BLOCK", reason: "DUPLICATE_EVIDENCE", status: "REFUNDED", ts: 1796702945, prev: "0x3ebea6d9139af8ff67c233c269def34168ac59c7a167f6f847885680151695a1", hash: "0x917678b10b1157816697f48c9f6a72e2d411785c81c9526f9fe68bc244dd4b8e", tx: "0x1e8cd5c4bc939de165ec087440178210edd91718fc136de9d3222757e5de0cb0" },
    { paymentId: 5, decision: "REVIEW", reason: "OWNER_APPROVAL_REQUIRED", status: "ESCROWED", ts: 1796702949, prev: "0x917678b10b1157816697f48c9f6a72e2d411785c81c9526f9fe68bc244dd4b8e", hash: "0x2b67db62d6038f2aff3c2c9b413da0232671ba9dc77d9d6f95c56427412a2664", tx: "0x497e80ec8f89021cd1f629f4d22ec03e81ef8bf463b04fe62206f07b2e66a7e1" },
    { paymentId: 5, decision: "ALLOW", reason: "OWNER_APPROVED", status: "RELEASED", ts: 1796702954, prev: "0x2b67db62d6038f2aff3c2c9b413da0232671ba9dc77d9d6f95c56427412a2664", hash: "0x3bf44f1d22152f0d1b9c56bd825ec138cbf55f855d23690e19a9185d49abcdf0", tx: "0x2faae12f4618b72e725fc5dab401cf88d981e2b4933e2c31aabcad8d38cf1192" },
    { paymentId: 6, decision: "REVIEW", reason: "INSUFFICIENT_EVIDENCE", status: "ESCROWED", ts: 1796702958, prev: "0x3bf44f1d22152f0d1b9c56bd825ec138cbf55f855d23690e19a9185d49abcdf0", hash: "0x33e86cb37206f30261713e7f71be49a41c8c7234cee494fb18c225fb65097b18", tx: "0x8140b0da3b1fa14e4d03d9130769e57e187e86e7be6073374aa98d5cb268525d" },
    { paymentId: 6, decision: "ALLOW", reason: "OK", status: "RELEASED", ts: 1796702963, prev: "0x33e86cb37206f30261713e7f71be49a41c8c7234cee494fb18c225fb65097b18", hash: "0xc8491155f04863dd99f9f38af385396ca780c3cb6bbeee15d77a65fd86d7aace", tx: "0xa34590f84ce349aabfd5318924b2583d91108547795bdd905487f17495537077" },
  ],
};

/* ---------------------------------------------------------------- state */
const state = {
  live: false,
  block: null,
  payments: [],        // normalized payment objects
  receipts: [],        // normalized DecisionRecorded entries (chain order)
  totals: { released: 0, escrowed: 0, refunded: 0 },
  head: null,
  policy: null,
  windowReleased: 0,
  reviewTimeout: 259200,
  filter: "ALL",
  evidenceCache: {},
};

const readProvider = new ethers.JsonRpcProvider(CONFIG.rpc);
let walletProvider = null;
let signer = null;
let account = null;

const $ = (id) => document.getElementById(id);
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const shortHash = (h) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : "—");
const fmtAmt = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtTime = (ts) => new Date(ts * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const DECISION_ICON = { ALLOW: "✓", REVIEW: "◐", BLOCK: "✕" };

function paymentLabel(p) {
  const demo = p.agent && p.agent.toLowerCase() === CONFIG.demoAgent.toLowerCase() ? DEMO_LABELS[p.id] : null;
  return demo || { title: `Payment #${p.id}`, purchase: p.purchaseId ? shortHash(p.purchaseId) : "—" };
}
function pill(decision) {
  return `<span class="pill pill-${decision}">${DECISION_ICON[decision] || ""} ${decision}</span>`;
}
function statusTag(status) {
  const cls = status === "RELEASED" ? "released" : status === "REFUNDED" ? "refunded" : "escrowed";
  const text = status === "RELEASED" ? "Released" : status === "REFUNDED" ? "Refunded" : "In escrow";
  return `<span class="status-tag ${cls}">${text}</span>`;
}
function evidenceDots(count, max = 4) {
  let dots = "";
  for (let i = 0; i < max; i++) dots += `<i class="${i < count ? "" : "off"}"></i>`;
  return `<span class="evidence-dots">${dots}<em>${count} ID${count === 1 ? "" : "s"}</em></span>`;
}
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._h);
  toast._h = setTimeout(() => { t.hidden = true; }, 3400);
}
function countUp(el, target, decimals = 2, dur = 900) {
  const start = performance.now();
  const from = 0;
  function tick(now) {
    const k = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - k, 3);
    el.textContent = (from + (target - from) * eased).toFixed(decimals);
    if (k < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

/* ---------------------------------------------------------------- routing */
const VIEW_META = {
  overview: ["Overview", "Live gate activity on Aevum Testnet"],
  payments: ["Payments", "Every payment the gate has evaluated — click one for its evidence file"],
  policy: ["Policy & Limits", "The rules the gate enforces, read live from the contract"],
  agents: ["Agents", "Registered agents, owners and the roles around the gate"],
  receipts: ["Evidence & Receipts", "The hash-chained audit log — verify it yourself"],
  demo: ["Demo Runner", "Run the gate: simulation scenarios and real testnet payments"],
};
function showView(name) {
  if (!VIEW_META[name]) name = "overview";
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
  document.querySelectorAll(".nav-item").forEach((n) => n.classList.toggle("active", n.dataset.view === name));
  $("viewTitle").textContent = VIEW_META[name][0];
  $("viewSubtitle").textContent = VIEW_META[name][1];
  closeSidebar();
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (name === "overview") animateOverview();
  if (name === "policy") animateGauges();
}
window.addEventListener("hashchange", () => showView(location.hash.replace("#", "") || "overview"));

function closeSidebar() {
  $("sidebar").classList.remove("open");
  $("scrim").classList.remove("open");
}
$("burgerBtn").addEventListener("click", () => {
  $("sidebar").classList.add("open");
  $("scrim").classList.add("open");
});
$("scrim").addEventListener("click", closeSidebar);

/* ---------------------------------------------------------------- static links */
$("sideContract").textContent = short(CONFIG.spendGate);
$("sideContract").href = `${CONFIG.explorer}/address/${CONFIG.spendGate}`;
$("sideExplorer").href = CONFIG.explorer;
$("sideRepo").href = CONFIG.repo;
$("footerRepo").href = CONFIG.repo;

/* ---------------------------------------------------------------- data load */
async function fetchEventsChunked(contract, filter, fromBlock) {
  const latest = await readProvider.getBlockNumber();
  const events = [];
  for (let start = fromBlock; start <= latest; start += 1000) {
    const end = Math.min(start + 999, latest);
    events.push(...(await contract.queryFilter(filter, start, end)));
  }
  return events;
}

async function loadChainData() {
  const gate = new ethers.Contract(CONFIG.spendGate, GATE_ABI, readProvider);
  const [block, nextId, escrowed, released, refunded, head, policy, windowReleased, reviewTimeout] = await Promise.all([
    readProvider.getBlockNumber(),
    gate.nextPaymentId(),
    gate.totalEscrowed(),
    gate.totalReleased(),
    gate.totalRefunded(),
    gate.lastReceiptHash(),
    gate.policies(CONFIG.demoAgent),
    gate.currentWindowReleased(CONFIG.demoAgent),
    gate.reviewTimeout(),
  ]);

  const [created, decisions] = await Promise.all([
    fetchEventsChunked(gate, gate.filters.PaymentCreated(), CONFIG.deployBlock),
    fetchEventsChunked(gate, gate.filters.DecisionRecorded(), CONFIG.deployBlock),
  ]);

  const createTxById = {};
  for (const ev of created) createTxById[ev.args.paymentId.toString()] = ev.transactionHash;

  const payments = [];
  const n = Number(nextId);
  for (let id = 1; id < n; id++) {
    const p = await gate.getPayment(id);
    payments.push({
      id,
      agent: p.agent,
      payee: p.payee,
      amount: Number(ethers.formatUnits(p.amount, 6)),
      amountRaw: p.amount,
      purchaseId: p.purchaseId,
      evidenceDigest: p.evidenceDigest,
      evidenceCount: Number(p.evidenceCount),
      decision: DECISIONS[Number(p.decision)],
      reason: REASONS[Number(p.reason)],
      status: STATUS[Number(p.status)],
      contradictionFlagged: p.contradictionFlagged,
      createdAt: Number(p.createdAt),
      decidedAt: Number(p.decidedAt),
      prevReceiptHash: p.prevReceiptHash,
      receiptHash: p.receiptHash,
      tx: createTxById[id.toString()] || null,
    });
  }

  const receipts = decisions.map((ev) => ({
    paymentId: Number(ev.args.paymentId),
    decision: DECISIONS[Number(ev.args.decision)],
    reason: REASONS[Number(ev.args.reason)],
    status: STATUS[Number(ev.args.status)],
    evidenceDigest: ev.args.evidenceDigest,
    prev: ev.args.prevReceiptHash,
    hash: ev.args.receiptHash,
    ts: Number(ev.args.timestamp),
    tx: ev.transactionHash,
  }));

  state.live = true;
  state.block = block;
  state.payments = payments;
  state.receipts = receipts;
  state.totals = {
    released: Number(ethers.formatUnits(released, 6)),
    escrowed: Number(ethers.formatUnits(escrowed, 6)),
    refunded: Number(ethers.formatUnits(refunded, 6)),
  };
  state.head = head;
  state.policy = {
    perTxCap: Number(ethers.formatUnits(policy.perTxCap, 6)),
    purchaseCap: Number(ethers.formatUnits(policy.purchaseCap, 6)),
    dailyCap: Number(ethers.formatUnits(policy.dailyCap, 6)),
    approvalThreshold: Number(ethers.formatUnits(policy.approvalThreshold, 6)),
    minEvidence: Number(policy.minEvidence),
    allowlistEnabled: policy.allowlistEnabled,
  };
  state.windowReleased = Number(ethers.formatUnits(windowReleased, 6));
  state.reviewTimeout = Number(reviewTimeout);
  state.evidenceCache = {};
}

function applySnapshot() {
  state.live = false;
  state.block = SNAPSHOT.block;
  state.totals = { ...SNAPSHOT.totals };
  state.head = SNAPSHOT.head;
  state.policy = { ...SNAPSHOT.policy };
  state.windowReleased = SNAPSHOT.windowReleased;
  state.payments = SNAPSHOT.payments.map((p) => ({
    ...p,
    agent: CONFIG.demoAgent,
    payee: CONFIG.demoPayee,
    purchaseId: null,
    evidenceDigest: null,
    contradictionFlagged: false,
    decidedAt: p.createdAt,
    prevReceiptHash: null,
    receiptHash: null,
  }));
  state.receipts = SNAPSHOT.receipts.map((r) => ({ ...r, evidenceDigest: null }));
}

function setSourceChip() {
  const dot = $("sourceChip").querySelector(".live-dot");
  if (state.live) {
    dot.classList.remove("off");
    $("sourceChipText").textContent = `Live · block ${state.block.toLocaleString()}`;
    $("sideLiveDot").classList.remove("off");
    $("chainBanner").hidden = true;
  } else {
    dot.classList.add("off");
    $("sourceChipText").textContent = "Snapshot · 2026-12-08 demo run";
    $("sideLiveDot").classList.add("off");
    $("chainBanner").hidden = false;
    $("chainBannerText").textContent = "Could not reach the Aevum RPC — showing the verified 2026-12-08 demo snapshot. Amounts and receipts below are real on-chain records.";
  }
  $("sideBlock").textContent = state.block ? state.block.toLocaleString() : "—";
  $("sideHead").textContent = state.head ? `${state.head.slice(0, 8)}…${state.head.slice(-4)}` : "—";
  $("sideHead").title = state.head || "";
}

async function refresh() {
  const btn = $("refreshBtn");
  btn.disabled = true;
  try {
    await loadChainData();
    toast("Live data refreshed from Aevum Testnet");
  } catch (err) {
    if (!state.payments.length) applySnapshot();
    else state.live = false;
    toast("RPC unreachable — showing last known data");
  } finally {
    btn.disabled = false;
    setSourceChip();
    renderAll();
    loadReviewQueue();
  }
}
$("refreshBtn").addEventListener("click", refresh);
$("bannerRetry").addEventListener("click", refresh);

/* ---------------------------------------------------------------- render: overview */
function decisionCounts() {
  const c = { ALLOW: 0, REVIEW: 0, BLOCK: 0 };
  for (const r of state.receipts) if (c[r.decision] !== undefined) c[r.decision] += 1;
  return c;
}

function renderOverview() {
  countUp($("kpiReleased"), state.totals.released);
  countUp($("kpiEscrowed"), state.totals.escrowed);
  countUp($("kpiRefunded"), state.totals.refunded);
  countUp($("kpiPayments"), state.payments.length, 0);
  const escrowedCount = state.payments.filter((p) => p.status === "ESCROWED").length;
  $("kpiEscrowedSub").textContent = escrowedCount ? `${escrowedCount} payment(s) waiting on the owner` : "no payment is waiting right now";
  $("kpiReleasedSub").textContent = `${state.payments.filter((p) => p.status === "RELEASED").length} payments paid out`;
  $("kpiRefundedSub").textContent = `${state.payments.filter((p) => p.status === "REFUNDED").length} payments refunded by BLOCK`;
  $("kpiPaymentsSub").textContent = `${state.receipts.length} receipts in the chain`;

  // Donut
  const counts = decisionCounts();
  const total = state.receipts.length || 1;
  const C = 2 * Math.PI * 48;
  const segs = [
    ["seg-allow", counts.ALLOW],
    ["seg-review", counts.REVIEW],
    ["seg-block", counts.BLOCK],
  ];
  let offset = 0;
  for (const [cls, n] of segs) {
    const el = document.querySelector(`.${cls}`);
    const len = (n / total) * C;
    el.style.strokeDasharray = `${Math.max(0, len - 2)} ${C}`;
    el.style.strokeDashoffset = -offset;
    offset += len;
  }
  $("donutTotal").textContent = state.receipts.length;
  $("donutLegend").innerHTML = ["ALLOW", "REVIEW", "BLOCK"].map((d) => {
    const amt = state.receipts.filter((r) => r.decision === d).length;
    return `<li><span class="dot dot-${d.toLowerCase()}"></span>${d} receipts<strong>${amt}</strong></li>`;
  }).join("");

  // Amount bars
  const maxAmt = Math.max(...state.payments.map((p) => p.amount), 0.01);
  $("amountBars").innerHTML = state.payments.map((p) => {
    const label = paymentLabel(p);
    return `<div class="bar-row" data-open-payment="${p.id}" style="cursor:pointer" title="Open payment #${p.id}">
      <span class="bar-label">#${p.id} ${esc(label.purchase)}</span>
      <span class="bar-track"><span class="bar-fill ${p.decision}" data-w="${(p.amount / maxAmt) * 100}"></span></span>
      <span class="bar-value">${fmtAmt(p.amount)}</span>
    </div>`;
  }).join("");
  const biggest = state.payments.reduce((a, p) => (p.amount > (a?.amount || 0) ? p : a), null);
  $("amountNote").textContent = biggest
    ? `Largest payment: #${biggest.id} at ${fmtAmt(biggest.amount)} tUSD8 (${biggest.decision} · ${biggest.reason}). Click a bar for its evidence file.`
    : "";

  // Recent payments
  const recent = [...state.payments].slice(-4).reverse();
  $("recentPayments").innerHTML = recent.map((p) => {
    const label = paymentLabel(p);
    return `<div class="recent-row" data-open-payment="${p.id}">
      <span class="recent-id">#${p.id}</span>
      <div class="recent-main"><strong>${esc(label.title)}</strong><span>${esc(p.reason)} · ${fmtTime(p.createdAt)}</span></div>
      ${pill(p.decision)}
      <span class="recent-amount">${fmtAmt(p.amount)} tUSD8</span>
    </div>`;
  }).join("");
  bindPaymentOpeners($("recentPayments"));
  bindPaymentOpeners($("amountBars"));

  $("navPaymentsBadge").textContent = state.payments.length;
  $("navReceiptsBadge").textContent = state.receipts.length;
}

function animateOverview() {
  requestAnimationFrame(() => {
    document.querySelectorAll(".bar-fill").forEach((b) => { b.style.width = `${b.dataset.w}%`; });
  });
}

/* ---------------------------------------------------------------- render: payments */
function renderPayments() {
  const f = state.filter;
  const rows = state.payments.filter((p) => {
    if (f === "ALL") return true;
    if (f === "ESCROWED") return p.status === "ESCROWED";
    return p.decision === f;
  });
  $("paymentsNote").textContent = state.live
    ? `${rows.length} of ${state.payments.length} payments · live from contract ${short(CONFIG.spendGate)}`
    : `${rows.length} of ${state.payments.length} payments · verified snapshot`;
  $("paymentsEmpty").hidden = rows.length > 0;
  $("paymentsBody").innerHTML = rows.map((p) => {
    const label = paymentLabel(p);
    return `<tr class="clickable" data-open-payment="${p.id}">
      <td class="pay-name"><strong>#${p.id} · ${esc(label.title)}</strong><span>purchase: ${esc(label.purchase)}</span></td>
      <td>${pill(p.decision)}</td>
      <td><span class="reason-code">${esc(p.reason)}</span></td>
      <td class="num">${fmtAmt(p.amount)} <span class="muted">tUSD8</span></td>
      <td>${evidenceDots(p.evidenceCount)}</td>
      <td>${statusTag(p.status)}</td>
      <td class="muted">${fmtTime(p.createdAt)}</td>
      <td><span class="row-arrow">→</span></td>
    </tr>`;
  }).join("");
  bindPaymentOpeners($("paymentsBody"));
}
$("paymentFilters").addEventListener("click", (e) => {
  const chip = e.target.closest("[data-filter]");
  if (!chip) return;
  state.filter = chip.dataset.filter;
  document.querySelectorAll("#paymentFilters .chip").forEach((c) => c.classList.toggle("chip-active", c === chip));
  renderPayments();
});

function bindPaymentOpeners(root) {
  if (!root) return;
  root.querySelectorAll("[data-open-payment]").forEach((el) => {
    el.addEventListener("click", () => openPayment(Number(el.dataset.openPayment)));
  });
}

/* ---------------------------------------------------------------- payment drawer */
async function openPayment(id) {
  const p = state.payments.find((x) => x.id === id);
  if (!p) return;
  const label = paymentLabel(p);
  const history = state.receipts.filter((r) => r.paymentId === id);
  const finalReceipt = history[history.length - 1];

  $("drawerEyebrow").textContent = `Payment #${p.id} · ${label.purchase}`;
  $("drawerTitle").textContent = label.title;

  const timeline = [
    { dot: "●", cls: "", title: "Payment created — funds escrowed", sub: `${fmtAmt(p.amount)} tUSD8 locked with ${p.evidenceCount} evidence ID(s) · ${fmtTime(p.createdAt)}`, tx: p.tx },
    ...history.map((r) => ({
      dot: DECISION_ICON[r.decision],
      cls: r.decision,
      title: `${r.decision} · ${r.reason}`,
      sub: `${REASON_TEXT[r.reason] || ""} · ${fmtTime(r.ts)}`,
      tx: r.tx,
    })),
  ];

  $("drawerBody").innerHTML = `
    <div class="drawer-verdict dv-${p.decision}">
      <span class="dv-icon">${DECISION_ICON[p.decision]}</span>
      <div>
        <strong>${p.decision} — ${esc(p.reason)}</strong>
        <p>${esc(REASON_TEXT[p.reason] || "")}</p>
      </div>
    </div>

    <section class="drawer-section">
      <h4>Payment</h4>
      <div class="kv">
        <div><span>Amount</span><strong>${fmtAmt(p.amount)} tUSD8</strong></div>
        <div><span>Status</span>${statusTag(p.status)}</div>
        <div><span>Agent</span><a class="mono" href="${CONFIG.explorer}/address/${p.agent}" target="_blank" rel="noopener">${p.agent}</a></div>
        <div><span>Payee</span><a class="mono" href="${CONFIG.explorer}/address/${p.payee}" target="_blank" rel="noopener">${p.payee}</a></div>
        <div><span>Purchase ID</span><strong class="mono">${p.purchaseId ? esc(p.purchaseId) : "—"}</strong></div>
        <div><span>Created</span><strong>${fmtTime(p.createdAt)}</strong></div>
        <div><span>Decided</span><strong>${fmtTime(p.decidedAt)}</strong></div>
        ${p.contradictionFlagged ? `<div><span>Contradiction</span><strong style="color:var(--review)">Flagged by verifier</strong></div>` : ""}
      </div>
    </section>

    <section class="drawer-section">
      <h4>Decision timeline</h4>
      <div class="timeline">
        ${timeline.map((t) => `
          <div class="tl-item">
            <span class="tl-dot ${t.cls}">${t.dot}</span>
            <div class="tl-body">
              <strong>${esc(t.title)}</strong>
              <span>${esc(t.sub)}</span>
              ${t.tx ? `<a href="${CONFIG.explorer}/tx/${t.tx}" target="_blank" rel="noopener">tx ↗</a>` : ""}
            </div>
          </div>`).join("")}
      </div>
    </section>

    <section class="drawer-section">
      <h4>Evidence bundle</h4>
      <div class="kv" style="margin-bottom:11px">
        <div><span>Evidence IDs</span><strong>${p.evidenceCount} distinct</strong></div>
        <div><span>Bundle digest</span><strong class="mono">${p.evidenceDigest ? esc(p.evidenceDigest) : "—"}</strong></div>
      </div>
      <div class="evidence-list" id="drawerEvidence"><div class="skel" style="height:36px"></div></div>
    </section>

    <section class="drawer-section">
      <h4>Receipt chain link</h4>
      <div class="hash-chain-mini">
        <div class="hc-row"><span class="hc-tag">Previous</span><span class="mono">${finalReceipt ? esc(finalReceipt.prev) : "—"}</span></div>
        <div class="hc-row"><span class="hc-tag">This receipt</span><span class="mono hc-cur">${finalReceipt ? esc(finalReceipt.hash) : "—"}</span></div>
      </div>
      <p class="muted" style="font-size:12.5px;margin:10px 0 0">This receipt commits to the previous receipt hash. Change any earlier decision and every later hash breaks.</p>
    </section>

    <div class="drawer-actions">
      ${p.tx ? `<a class="btn btn-ghost" href="${CONFIG.explorer}/tx/${p.tx}" target="_blank" rel="noopener">Creation tx ↗</a>` : ""}
      <a class="btn btn-ghost" href="${CONFIG.explorer}/address/${CONFIG.spendGate}" target="_blank" rel="noopener">Contract ↗</a>
      <a class="btn btn-primary" href="#receipts" id="drawerToChain">See full chain</a>
    </div>`;

  $("paymentDrawer").classList.add("open");
  $("paymentDrawer").setAttribute("aria-hidden", "false");
  $("drawerScrim").classList.add("open");
  $("drawerToChain").addEventListener("click", closeDrawer);

  // Evidence IDs (live when possible)
  const evBox = $("drawerEvidence");
  if (state.live) {
    try {
      if (!state.evidenceCache[id]) {
        const gate = new ethers.Contract(CONFIG.spendGate, GATE_ABI, readProvider);
        state.evidenceCache[id] = await gate.getEvidenceIds(id);
      }
      const ids = state.evidenceCache[id];
      evBox.innerHTML = ids.length
        ? ids.map((eid, i) => `<div class="evidence-item"><span class="ev-idx">E${i + 1}</span><span class="mono">${esc(eid)}</span></div>`).join("")
        : `<p class="muted" style="font-size:13px;margin:0">No evidence IDs were attached to this payment.</p>`;
    } catch {
      evBox.innerHTML = `<p class="muted" style="font-size:13px;margin:0">Could not load evidence IDs from the RPC right now.</p>`;
    }
  } else {
    evBox.innerHTML = `<p class="muted" style="font-size:13px;margin:0">${p.evidenceCount} evidence ID(s) were recorded on-chain for this payment. Reconnect to the RPC to list the raw IDs.</p>`;
  }
}
function closeDrawer() {
  $("paymentDrawer").classList.remove("open");
  $("paymentDrawer").setAttribute("aria-hidden", "true");
  $("drawerScrim").classList.remove("open");
}
$("drawerClose").addEventListener("click", closeDrawer);
$("drawerScrim").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeDrawer(); closeSidebar(); } });

/* ---------------------------------------------------------------- render: policy */
function renderPolicy() {
  const pol = state.policy || SNAPSHOT.policy;
  const rows = [
    ["Per-transaction cap", "Hard cap for one payment — above it, BLOCK", `${fmtAmt(pol.perTxCap)} <small>tUSD8</small>`, ""],
    ["Purchase cap (cumulative)", "All payments for one purchase add up — splitting does not bypass it", `${fmtAmt(pol.purchaseCap)} <small>tUSD8</small>`, "gold"],
    ["Daily cap (rolling 24h)", "Released total per window — past it, payments route to REVIEW", `${fmtAmt(pol.dailyCap)} <small>tUSD8</small>`, ""],
    ["Owner-approval threshold", "At or above this amount, a human must approve", `${fmtAmt(pol.approvalThreshold)} <small>tUSD8</small>`, ""],
    ["Minimum evidence", "Distinct evidence IDs required to ALLOW", `${pol.minEvidence} <small>IDs</small>`, ""],
    ["Payee allowlist", "When on, unlisted payees route to REVIEW", pol.allowlistEnabled ? "On" : "Off", ""],
    ["Review timeout", "Escrowed reviews expire back to the agent after", `${Math.round(state.reviewTimeout / 86400)} <small>days</small>`, ""],
  ];
  $("policyList").innerHTML = rows.map(([name, desc, value, cls]) => `
    <div class="policy-row">
      <div><div class="p-name">${name}</div><div class="p-desc">${desc}</div></div>
      <div class="p-value ${cls}">${value}</div>
    </div>`).join("");
  $("gaugeDailyVal").textContent = fmtAmt(state.windowReleased);
  $("gaugeDailyCap").textContent = fmtAmt(pol.dailyCap);
  $("gaugeEscrowVal").textContent = `${fmtAmt(state.totals.escrowed)} tUSD8`;
}
function animateGauges() {
  const pol = state.policy || SNAPSHOT.policy;
  requestAnimationFrame(() => {
    $("gaugeDailyBar").style.width = `${Math.min(100, (state.windowReleased / pol.dailyCap) * 100)}%`;
  });
}

/* ---------------------------------------------------------------- render: agents */
function renderAgents() {
  const agentPayments = state.payments.filter((p) => p.agent && p.agent.toLowerCase() === CONFIG.demoAgent.toLowerCase());
  const released = agentPayments.filter((p) => p.status === "RELEASED").reduce((s, p) => s + p.amount, 0);
  const blocked = agentPayments.filter((p) => p.decision === "BLOCK").length;
  const pol = state.policy || SNAPSHOT.policy;

  $("agentsGrid").innerHTML = `
    <article class="card agent-card">
      <div class="agent-head">
        <span class="agent-avatar">🤖</span>
        <div>
          <h3>Demo Agent <span class="pill pill-live">● Registered</span></h3>
          <p class="mono">${CONFIG.demoAgent}</p>
        </div>
      </div>
      <div class="agent-stats">
        <div class="agent-stat"><strong>${agentPayments.length}</strong><span>Payments</span></div>
        <div class="agent-stat"><strong>${fmtAmt(released)}</strong><span>tUSD8 released</span></div>
        <div class="agent-stat"><strong>${blocked}</strong><span>BLOCKed</span></div>
      </div>
      <div class="agent-rows">
        <div><span>24h window released</span><strong>${fmtAmt(state.windowReleased)} / ${fmtAmt(pol.dailyCap)} tUSD8</strong></div>
        <div><span>Per-tx cap</span><strong>${fmtAmt(pol.perTxCap)} tUSD8</strong></div>
        <div><span>Purchase cap</span><strong>${fmtAmt(pol.purchaseCap)} tUSD8 cumulative</strong></div>
        <div><span>Approval threshold</span><strong>≥ ${fmtAmt(pol.approvalThreshold)} tUSD8</strong></div>
        <div><span>Explorer</span><a href="${CONFIG.explorer}/address/${CONFIG.demoAgent}" target="_blank" rel="noopener">View address ↗</a></div>
      </div>
    </article>

    <article class="card agent-card">
      <div class="agent-head">
        <span class="agent-avatar">👤</span>
        <div>
          <h3>Gate Owner</h3>
          <p class="mono">${CONFIG.owner}</p>
        </div>
      </div>
      <div class="agent-stats">
        <div class="agent-stat"><strong>${fmtAmt(state.totals.escrowed)}</strong><span>In escrow</span></div>
        <div class="agent-stat"><strong>${state.payments.filter((p) => p.status === "ESCROWED").length}</strong><span>Awaiting review</span></div>
        <div class="agent-stat"><strong>${Math.round(state.reviewTimeout / 86400)}d</strong><span>Review timeout</span></div>
      </div>
      <div class="agent-rows">
        <div><span>Can do</span><strong>Register agents · set policy · approve / reject</strong></div>
        <div><span>Can never do</span><strong>Redirect escrow anywhere except payee or agent</strong></div>
        <div><span>Withdrawal function</span><strong>None — by design</strong></div>
        <div><span>Demo payee</span><a class="mono" href="${CONFIG.explorer}/address/${CONFIG.demoPayee}" target="_blank" rel="noopener">${short(CONFIG.demoPayee)} ↗</a></div>
        <div><span>Explorer</span><a href="${CONFIG.explorer}/address/${CONFIG.owner}" target="_blank" rel="noopener">View address ↗</a></div>
      </div>
    </article>`;
}

/* ---------------------------------------------------------------- render: receipts */
function renderReceipts() {
  $("receiptChain").innerHTML = state.receipts.map((r, i) => {
    const p = state.payments.find((x) => x.id === r.paymentId);
    const label = p ? paymentLabel(p) : { title: `Payment #${r.paymentId}` };
    return `<div class="chain-item">
      <span class="chain-node ${r.decision}">${DECISION_ICON[r.decision]}</span>
      <div class="chain-card">
        <div class="chain-card-head">
          <strong>Receipt ${i + 1} · Payment #${r.paymentId} — ${esc(label.title)}</strong>
          ${pill(r.decision)}
          <span class="reason-code">${esc(r.reason)}</span>
          <time>${fmtTime(r.ts)}</time>
        </div>
        <div class="chain-hashes">
          <span><span class="hash-prev">prev</span> ${esc(r.prev)}</span>
          <span><span class="hash-cur">hash</span> ${esc(r.hash)}</span>
        </div>
        <div class="chain-links">
          <a href="${CONFIG.explorer}/tx/${r.tx}" target="_blank" rel="noopener">Transaction ↗</a>
          <a href="#" data-open-payment="${r.paymentId}">Payment file →</a>
        </div>
      </div>
    </div>`;
  }).join("");
  bindPaymentOpeners($("receiptChain"));

  $("receiptsBody").innerHTML = [...state.receipts].reverse().map((r, i) => `
    <tr>
      <td><strong>#${state.receipts.length - i}</strong></td>
      <td><a href="#" data-open-payment="${r.paymentId}">Payment #${r.paymentId}</a></td>
      <td>${pill(r.decision)}</td>
      <td><span class="reason-code">${esc(r.reason)}</span></td>
      <td>${statusTag(r.status)}</td>
      <td class="muted">${fmtTime(r.ts)}</td>
      <td><a href="${CONFIG.explorer}/tx/${r.tx}" target="_blank" rel="noopener">tx ↗</a></td>
    </tr>`).join("");
  bindPaymentOpeners($("receiptsBody"));
}

$("verifyChainBtn").addEventListener("click", async () => {
  const box = $("verifyResult");
  box.hidden = false;
  box.className = "verify-result";
  box.textContent = "Recomputing every receipt hash from the event data…";
  try {
    const gate = new ethers.Contract(CONFIG.spendGate, GATE_ABI, readProvider);
    let prev = ethers.ZeroHash;
    let checked = 0;
    for (const r of state.receipts) {
      const p = state.payments.find((x) => x.id === r.paymentId);
      if (!p || !p.amountRaw) throw new Error("Live payment data is required for verification — refresh the chain data first.");
      if (r.prev !== prev) throw new Error(`Chain link broken at payment #${r.paymentId}: prevHash does not match the previous receipt.`);
      const recomputed = await gate.computeReceiptHash(
        r.prev, r.paymentId, DECISIONS.indexOf(r.decision), REASONS.indexOf(r.reason),
        r.evidenceDigest || p.evidenceDigest, p.amountRaw, p.payee, p.agent, r.ts
      );
      if (recomputed.toLowerCase() !== r.hash.toLowerCase()) {
        throw new Error(`Receipt for payment #${r.paymentId} does not recompute to its recorded hash.`);
      }
      prev = r.hash;
      checked += 1;
    }
    const headMatches = state.head && prev.toLowerCase() === state.head.toLowerCase();
    box.className = "verify-result verify-ok";
    box.textContent = `✓ Chain verified: ${checked} receipts recomputed in your browser, every prev-hash link intact${headMatches ? ", and the head matches lastReceiptHash on-chain" : ""}.`;
  } catch (err) {
    box.className = "verify-result verify-bad";
    box.textContent = `Verification stopped: ${err.message}`;
  }
});

function renderAll() {
  renderOverview();
  renderPayments();
  renderPolicy();
  renderAgents();
  renderReceipts();
  const active = document.querySelector(".view.active")?.id;
  if (active === "view-overview") animateOverview();
  if (active === "view-policy") animateGauges();
}

/* ---------------------------------------------------------------- simulation
   A faithful mirror of SpendGate._evaluate for the demo policy. The
   contract is the source of truth; this lets anyone see every verdict
   without a wallet. */
const POLICY = { perTxCap: 3.0, purchaseCap: 2.5, dailyCap: 10.0, approvalThreshold: 1.5, minEvidence: 2 };
let simState, simCounter;
function simReset() {
  simState = { purchaseSpent: {}, windowReleased: 0, usedEvidence: new Set(), lastHash: ethers.ZeroHash, runs: 0 };
  simCounter = 0;
  $("simLog").innerHTML = "";
  simLogLine("dim", "Simulation ready. Policy: per-tx cap 3.00 · purchase cap 2.50 · daily cap 10.00 · approval ≥ 1.50 · minimum 2 evidence IDs.");
  setGateState("idle", "GATE READY");
  renderSimState();
}
function simLogLine(cls, text) {
  const el = $("simLog");
  const span = document.createElement("span");
  if (cls) span.className = cls;
  span.textContent = text + "\n";
  el.appendChild(span);
  el.scrollTop = el.scrollHeight;
}
function renderSimState() {
  const purchases = Object.entries(simState.purchaseSpent)
    .map(([k, v]) => `<span class="sim-chip">${esc(k)}: <strong>${v.toFixed(2)}</strong></span>`).join("");
  $("simState").innerHTML = `
    <span class="sim-chip">24h released: <strong>${simState.windowReleased.toFixed(2)} / 10.00</strong></span>
    <span class="sim-chip">Evidence consumed: <strong>${simState.usedEvidence.size}</strong></span>
    ${purchases || `<span class="sim-chip">No purchases yet</span>`}`;
}
function setGateState(stateName, sign) {
  $("gateStage").dataset.state = stateName;
  $("simGateSign").textContent = sign;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function simRun(title, amount, purchase, ids) {
  simState.runs += 1;
  const { decision, reason, digest } = simEvaluate({ amount, purchase, ids });
  const receiptHash = ethers.keccak256(
    ethers.solidityPacked(["bytes32", "string", "string", "bytes32"], [simState.lastHash, decision, reason, digest])
  );
  setGateState("idle", "CHECKING EVIDENCE");
  simLogLine("dim", `▶ ${title}`);
  simLogLine("", `  escrow ${amount.toFixed(2)} tUSD8 · purchase "${purchase}" · ${ids.length} evidence ID(s)`);
  await sleep(650);
  simLogLine("dim", `  evidence digest ${digest.slice(0, 18)}… · checking hard rules, then soft rules…`);
  await sleep(650);

  if (decision === "ALLOW") {
    ids.forEach((id) => simState.usedEvidence.add(id));
    simState.purchaseSpent[purchase] = (simState.purchaseSpent[purchase] || 0) + amount;
    simState.windowReleased += amount;
    setGateState("allow", "✓ ALLOW — RELEASED");
    simLogLine("ok", `  → ALLOW (OK): gate opens, ${amount.toFixed(2)} tUSD8 released to the payee`);
  } else if (decision === "REVIEW") {
    ids.forEach((id) => simState.usedEvidence.add(id));
    simState.purchaseSpent[purchase] = (simState.purchaseSpent[purchase] || 0) + amount;
    setGateState("review", "◐ REVIEW — HELD");
    simLogLine("warn", `  → REVIEW (${reason}): gate holds, funds stay in escrow for the owner`);
  } else {
    setGateState("block", "✕ BLOCK — REFUNDED");
    simLogLine("bad", `  → BLOCK (${reason}): gate stays shut, ${amount.toFixed(2)} tUSD8 refunded to the agent in the same tx`);
  }
  simLogLine("dim", `  receipt ${receiptHash.slice(0, 18)}… ← prev ${simState.lastHash.slice(0, 18)}…`);
  simState.lastHash = receiptHash;
  renderSimState();
  await sleep(500);
  return decision;
}

let simBusy = false;
document.querySelectorAll("[data-scenario]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (simBusy) return;
    simBusy = true;
    document.querySelectorAll("[data-scenario]").forEach((b) => { b.disabled = true; });
    try {
      const kind = btn.dataset.scenario;
      if (kind === "allow") {
        await simRun("Clean invoice payment", 0.5, "invoice-1042", simEvidence(3));
      } else if (kind === "review") {
        await simRun("Large order", 2.0, "big-order", simEvidence(3));
        await sleep(700);
        simLogLine("gold", "  owner reviews the evidence bundle and approves…");
        await sleep(700);
        simState.windowReleased += 2.0;
        setGateState("allow", "✓ OWNER APPROVED");
        simLogLine("ok", "  → ALLOW (OWNER_APPROVED): 2.00 tUSD8 released to the payee");
        renderSimState();
      } else if (kind === "block") {
        await simRun("Split purchase — first half", 1.4, "split-order", simEvidence(3));
        await simRun("Split purchase — second half", 1.4, "split-order", simEvidence(3));
        simLogLine("dim", "  each half is under the per-tx cap, but 1.40 + 1.40 = 2.80 > 2.50 cumulative purchase cap");
      } else if (kind === "thin") {
        await simRun("Thin evidence payment", 0.3, "thin-evidence", simEvidence(1));
        await sleep(700);
        simLogLine("gold", "  agent adds 2 more evidence IDs — payment re-evaluates automatically…");
        await sleep(700);
        simState.windowReleased += 0.3;
        setGateState("allow", "✓ ALLOW — RELEASED");
        simLogLine("ok", "  → ALLOW (OK): evidence now sufficient, 0.30 tUSD8 released to the payee");
        renderSimState();
      }
      simLogLine("", "");
    } finally {
      simBusy = false;
      document.querySelectorAll("[data-scenario]").forEach((b) => { b.disabled = false; });
    }
  });
});
$("simResetBtn").addEventListener("click", simReset);

/* Hero gate idle animation: cycle the verdicts so the landing feels alive. */
(function heroLoop() {
  const gate = $("heroGate");
  const sign = $("heroGateSign");
  const coin = $("heroCoin");
  const frames = [
    ["CHECKING EVIDENCE", "idle", "6%"],
    ["✓ ALLOW — RELEASED", "open", "94%"],
    ["CHECKING EVIDENCE", "idle", "6%"],
    ["◐ REVIEW — HELD", "review", "50%"],
    ["CHECKING EVIDENCE", "idle", "6%"],
    ["✕ BLOCK — REFUNDED", "block", "14%"],
  ];
  let i = 0;
  setInterval(() => {
    if (!document.getElementById("view-overview").classList.contains("active")) return;
    const [text, mode, left] = frames[i % frames.length];
    i += 1;
    sign.textContent = text;
    gate.className = "gate-door" + (mode === "open" ? " open" : "");
    gate.style.borderColor = mode === "review" ? "var(--review)" : mode === "block" ? "var(--block)" : "";
    gate.querySelectorAll(".gate-bar").forEach((b) => {
      b.style.background = mode === "review" ? "var(--review)" : mode === "block" ? "var(--block)" : "";
      b.style.transform = mode === "review" ? "scaleY(0.55)" : "";
    });
    sign.style.color = mode === "open" ? "var(--allow)" : mode === "review" ? "var(--review)" : mode === "block" ? "var(--block)" : "";
    coin.style.left = left;
  }, 2100);
})();

/* ---------------------------------------------------------------- wallet */
function payLogLine(text, cls = "") {
  const el = $("payLog");
  const span = document.createElement("span");
  if (cls) span.className = cls;
  span.textContent = text + "\n";
  el.appendChild(span);
  el.scrollTop = el.scrollHeight;
}

async function connectWallet() {
  if (!window.ethereum) {
    payLogLine("No injected wallet found. Install MetaMask (or any EIP-1193 wallet) to run live payments.", "warn");
    location.hash = "#demo";
    return;
  }
  try {
    walletProvider = new ethers.BrowserProvider(window.ethereum);
    const accounts = await walletProvider.send("eth_requestAccounts", []);
    account = accounts[0];
    const network = await walletProvider.getNetwork();
    if (Number(network.chainId) !== CONFIG.chainId) {
      try {
        await walletProvider.send("wallet_addEthereumChain", [{
          chainId: CONFIG.chainIdHex,
          chainName: CONFIG.chainName,
          nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
          rpcUrls: [CONFIG.rpc],
          blockExplorerUrls: [CONFIG.explorer],
        }]);
      } catch {
        payLogLine(`Please switch your wallet to ${CONFIG.chainName} (chain ${CONFIG.chainId}).`, "warn");
        return;
      }
    }
    signer = await walletProvider.getSigner();
    $("connectBtnText").textContent = short(account);
    $("walletStatus").innerHTML = `Connected: <span class="mono">${account}</span> on ${CONFIG.chainName}.`;
    $("payBtn").disabled = false;
    toast(`Wallet connected: ${short(account)}`);
    loadReviewQueue();
  } catch (err) {
    payLogLine(`Connect failed: ${err.shortMessage || err.message}`, "bad");
  }
}
$("connectBtn").addEventListener("click", connectWallet);

async function loadReviewQueue() {
  if (!account) return;
  try {
    const gate = new ethers.Contract(CONFIG.spendGate, GATE_ABI, readProvider);
    const ownerAddr = await gate.owner();
    const isOwner = ownerAddr.toLowerCase() === account.toLowerCase();
    $("ownerPanel").hidden = !isOwner;
    if (!isOwner) return;
    const queue = $("reviewQueue");
    const escrowed = state.payments.filter((p) => p.status === "ESCROWED");
    if (!escrowed.length) {
      queue.innerHTML = `<p class="muted">No payments waiting for review.</p>`;
      return;
    }
    queue.innerHTML = escrowed.map((p) => `
      <div class="review-item">
        <span>#${p.id} · ${fmtAmt(p.amount)} tUSD8 · ${short(p.agent)} → ${short(p.payee)} · <span class="reason-code">${esc(p.reason)}</span></span>
        <span class="actions">
          <button class="btn btn-allow btn-sm" data-approve="${p.id}">Approve</button>
          <button class="btn btn-danger btn-sm" data-reject="${p.id}">Reject</button>
        </span>
      </div>`).join("");
    queue.querySelectorAll("[data-approve]").forEach((b) => b.addEventListener("click", () => resolveReview(Number(b.dataset.approve), true)));
    queue.querySelectorAll("[data-reject]").forEach((b) => b.addEventListener("click", () => resolveReview(Number(b.dataset.reject), false)));
  } catch {
    /* review queue is best-effort */
  }
}

async function resolveReview(id, approve) {
  try {
    const gate = new ethers.Contract(CONFIG.spendGate, GATE_ABI, signer);
    const tx = approve ? await gate.approve(id) : await gate.reject(id);
    payLogLine(`${approve ? "Approving" : "Rejecting"} payment #${id}… tx ${tx.hash}`, "dim");
    await tx.wait();
    payLogLine(`Payment #${id} ${approve ? "approved — funds released" : "rejected — funds refunded"}.`, approve ? "ok" : "bad");
    refresh();
  } catch (err) {
    payLogLine(`Failed: ${err.shortMessage || err.message}`, "bad");
  }
}

$("payForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!signer) {
    payLogLine("Connect your wallet first.", "warn");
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
      payLogLine("Approving tUSD8 for escrow…", "dim");
      await (await token.approve(CONFIG.spendGate, ethers.MaxUint256)).wait();
    }
    const gate = new ethers.Contract(CONFIG.spendGate, GATE_ABI, signer);
    payLogLine(`Escrowing ${ethers.formatUnits(amount, 6)} tUSD8 with ${ids.length} evidence IDs…`, "dim");
    const tx = await gate.createPayment(payee, amount, purchase, ids, digest);
    payLogLine(`tx ${tx.hash}`, "dim");
    await tx.wait();
    const id = (await gate.nextPaymentId()) - 1n;
    const p = await gate.getPayment(id);
    const decision = DECISIONS[Number(p.decision)];
    const cls = decision === "ALLOW" ? "ok" : decision === "REVIEW" ? "warn" : "bad";
    payLogLine(`Payment #${id}: ${decision} (${REASONS[Number(p.reason)]}) — receipt ${p.receiptHash.slice(0, 18)}…`, cls);
    payLogLine(`Explorer: ${CONFIG.explorer}/tx/${tx.hash}`, "dim");
    refresh();
  } catch (err) {
    payLogLine(`Failed: ${err.shortMessage || err.message}`, "bad");
  }
});

/* ---------------------------------------------------------------- init */
function skeleton() {
  $("paymentsBody").innerHTML = Array.from({ length: 4 }, () =>
    `<tr><td colspan="8"><div class="skel" style="height:22px"></div></td></tr>`).join("");
  $("recentPayments").innerHTML = Array.from({ length: 3 }, () =>
    `<div class="skel" style="height:44px;margin:8px 0"></div>`).join("");
  $("receiptChain").innerHTML = Array.from({ length: 3 }, () =>
    `<div class="skel" style="height:86px;margin:10px 0"></div>`).join("");
}

(async function init() {
  showView(location.hash.replace("#", "") || "overview");
  skeleton();
  simReset();
  try {
    await loadChainData();
  } catch {
    applySnapshot();
  }
  setSourceChip();
  renderAll();
})();
