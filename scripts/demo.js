const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

/**
 * SpendGate live demo on Aevum Testnet — six payments that exercise every
 * decision path, sized to fit the Discord faucet budget (5 tUSD8 total):
 *
 *   1. ALLOW   0.50  clean evidence, under all caps
 *   2. ALLOW   1.40  first half of a split purchase
 *   3. BLOCK   1.40  second half: cumulative 2.80 > 2.50 purchase cap
 *   4. BLOCK   0.75  duplicate evidence IDs
 *   5. REVIEW  2.00  above the 1.50 approval threshold -> owner approves
 *   6. REVIEW  0.30  only 1 evidence ID -> agent adds evidence -> auto ALLOW
 *
 * Total released: 4.60 tUSD8. The owner funds the agent with 4.80 tUSD8
 * and 0.10 tQDAY first (skipped if the agent is already funded).
 *
 *   npm run demo:aevum
 *
 * Writes DEMO_EVIDENCE.md with every tx hash and explorer link.
 */

const EXPLORER = "https://explorer-test.qday.info";
const U = (n) => ethers.parseUnits(String(n), 6);
const F = (n) => ethers.formatUnits(n, 6);

let counter = 0;
function evidenceIds(count, label) {
  const ids = [];
  for (let i = 0; i < count; i++) {
    counter += 1;
    ids.push(ethers.keccak256(ethers.toUtf8Bytes(`spendgate-demo-${label}-${counter}-${Date.now()}`)));
  }
  return ids.sort();
}
function digestOf(ids) {
  return ethers.keccak256(ethers.solidityPacked(["bytes32[]"], [ids]));
}
function purchaseId(label) {
  return ethers.keccak256(ethers.toUtf8Bytes(`spendgate-demo-purchase-${label}-${Date.now()}`));
}

const DECISIONS = ["NONE", "ALLOW", "REVIEW", "BLOCK"];
const REASONS = [
  "NONE", "OK", "INSUFFICIENT_EVIDENCE", "OWNER_APPROVAL_REQUIRED", "DAILY_CAP_REVIEW",
  "PAYEE_NOT_ALLOWLISTED", "EVIDENCE_CONTRADICTION", "NO_EVIDENCE", "EVIDENCE_DIGEST_MISMATCH",
  "DUPLICATE_EVIDENCE", "EVIDENCE_REUSED", "OVER_TX_CAP", "OVER_PURCHASE_CAP",
  "OWNER_APPROVED", "OWNER_REJECTED", "REVIEW_EXPIRED",
];

async function main() {
  const deployment = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", "aevum.json"), "utf8"));
  const [owner, agent] = await ethers.getSigners();
  if (!owner || !agent) throw new Error("Need owner + agent signers (see hardhat.config.js).");

  const token = new ethers.Contract(
    deployment.token.address,
    [
      "function balanceOf(address) view returns (uint256)",
      "function approve(address,uint256) returns (bool)",
      "function transfer(address,uint256) returns (bool)",
      "function allowance(address,address) view returns (uint256)",
    ],
    ethers.provider
  );
  const gate = await ethers.getContractAt("SpendGate", deployment.spendGate, owner);

  // Fresh payee per run: a receive-only address for the demo.
  const payee = ethers.Wallet.createRandom().address;
  console.log(`SpendGate: ${deployment.spendGate}`);
  console.log(`Owner: ${owner.address}\nAgent: ${agent.address}\nPayee (fresh): ${payee}`);

  const evidence = [];
  const log = (title, txHash, detail) => {
    console.log(`\n== ${title}\n   tx: ${txHash}\n   ${detail}`);
    evidence.push({ title, txHash, detail });
  };

  // ---- fund the agent if needed
  const agentTusd8 = await token.balanceOf(agent.address);
  const agentGas = await ethers.provider.getBalance(agent.address);
  console.log(`Agent balances: ${F(agentTusd8)} tUSD8, ${ethers.formatEther(agentGas)} tQDAY`);
  if (agentTusd8 < U(4.8)) {
    const need = U(4.8) - agentTusd8;
    const ownerBal = await token.balanceOf(owner.address);
    if (ownerBal < need) {
      throw new Error(
        `Owner holds ${F(ownerBal)} tUSD8 but the demo needs ${F(need)} more for the agent. Claim tUSD8 from the Discord faucet (/faucet gives 5 tUSD8), then re-run.`
      );
    }
    const tx = await token.connect(owner).transfer(agent.address, need);
    await tx.wait();
    log("Fund agent with tUSD8", tx.hash, `Owner -> agent ${F(need)} tUSD8`);
  }
  if (agentGas < ethers.parseEther("0.05")) {
    const tx = await owner.sendTransaction({ to: agent.address, value: ethers.parseEther("0.1") });
    await tx.wait();
    log("Fund agent with gas", tx.hash, "Owner -> agent 0.10 tQDAY");
  }

  const allowance = await token.allowance(agent.address, deployment.spendGate);
  if (allowance < U(4.8)) {
    const tx = await token.connect(agent).approve(deployment.spendGate, ethers.MaxUint256);
    await tx.wait();
    log("Agent approves SpendGate", tx.hash, "Max tUSD8 allowance for escrow pulls");
  }

  async function pay(title, amount, purchase, ids) {
    const tx = await gate.connect(agent).createPayment(payee, U(amount), purchase, ids, digestOf(ids));
    await tx.wait();
    const id = (await gate.nextPaymentId()) - 1n;
    const p = await gate.getPayment(id);
    log(
      title,
      tx.hash,
      `payment #${id}: ${DECISIONS[Number(p.decision)]} (${REASONS[Number(p.reason)]}) — ${amount} tUSD8, ${ids.length} evidence IDs, receipt ${p.receiptHash}`
    );
    return { id, p };
  }

  // 1. ALLOW
  await pay("1. ALLOW — clean payment", 0.5, purchaseId("invoice-1042"), evidenceIds(3, "allow"));

  // 2+3. Split-payment BLOCK
  const splitPurchase = purchaseId("split-order");
  await pay("2. ALLOW — split purchase, first half", 1.4, splitPurchase, evidenceIds(3, "split-a"));
  await pay("3. BLOCK — split purchase, second half busts the cumulative cap", 1.4, splitPurchase, evidenceIds(3, "split-b"));

  // 4. Duplicate evidence BLOCK
  const dup = evidenceIds(1, "dup");
  await pay("4. BLOCK — duplicate evidence IDs", 0.75, purchaseId("dup-evidence"), [dup[0], dup[0]]);

  // 5. REVIEW -> owner approve
  const review = await pay("5a. REVIEW — above the owner-approval threshold", 2.0, purchaseId("big-order"), evidenceIds(3, "review"));
  const approveTx = await gate.connect(owner).approve(review.id);
  await approveTx.wait();
  const approved = await gate.getPayment(review.id);
  log("5b. Owner approves -> ALLOW", approveTx.hash, `payment #${review.id}: ${DECISIONS[Number(approved.decision)]} (${REASONS[Number(approved.reason)]}) — 2.00 tUSD8 released to payee`);

  // 6. REVIEW (insufficient evidence) -> addEvidence -> auto ALLOW
  const thin = evidenceIds(1, "thin");
  const insufficient = await pay("6a. REVIEW — only 1 evidence ID (minimum is 2)", 0.3, purchaseId("thin-evidence"), thin);
  const merged = [...thin, ...evidenceIds(2, "thin-more")].sort();
  const addTx = await gate.connect(agent).addEvidence(insufficient.id, merged, digestOf(merged));
  await addTx.wait();
  const healed = await gate.getPayment(insufficient.id);
  log("6b. Agent adds evidence -> auto ALLOW", addTx.hash, `payment #${insufficient.id}: ${DECISIONS[Number(healed.decision)]} (${REASONS[Number(healed.reason)]}) — 0.30 tUSD8 released to payee`);

  // ---- final balances + evidence file
  const payeeBal = await token.balanceOf(payee);
  const gateBal = await token.balanceOf(deployment.spendGate);
  console.log(`\nPayee received: ${F(payeeBal)} tUSD8 (expected 4.60)`);
  console.log(`SpendGate escrow balance: ${F(gateBal)} tUSD8 (expected 0)`);
  console.log(`Totals — released: ${F(await gate.totalReleased())}, refunded: ${F(await gate.totalRefunded())}, escrowed: ${F(await gate.totalEscrowed())}`);
  console.log(`Receipt chain head: ${await gate.lastReceiptHash()}`);

  const lines = [
    "# SpendGate — Aevum Testnet demo evidence",
    "",
    `Run: ${new Date().toISOString()} · Chain: QDay Aevum Testnet (44005)`,
    "",
    `- SpendGate: [\`${deployment.spendGate}\`](${EXPLORER}/address/${deployment.spendGate})`,
    `- Deploy tx: [\`${deployment.deployTx}\`](${EXPLORER}/tx/${deployment.deployTx})`,
    `- tUSD8: [\`${deployment.token.address}\`](${EXPLORER}/address/${deployment.token.address})`,
    `- Owner: \`${owner.address}\` · Agent: \`${agent.address}\` · Payee: \`${payee}\``,
    "",
    "| Step | Tx | Result |",
    "|---|---|---|",
    ...evidence.map((e) => `| ${e.title} | [\`${e.txHash.slice(0, 18)}…\`](${EXPLORER}/tx/${e.txHash}) | ${e.detail} |`),
    "",
    `Payee received **${F(payeeBal)} tUSD8** across the ALLOW paths; escrow ended at **${F(gateBal)} tUSD8**; every BLOCK refunded the agent in the same transaction.`,
    "",
    `Receipt chain head (lastReceiptHash): \`${await gate.lastReceiptHash()}\``,
    "",
  ];
  fs.writeFileSync(path.join(__dirname, "..", "DEMO_EVIDENCE.md"), lines.join("\n"));
  console.log("Wrote DEMO_EVIDENCE.md");

  deployment.payee = payee;
  deployment.demoRunAt = new Date().toISOString();
  fs.writeFileSync(path.join(__dirname, "..", "deployments", "aevum.json"), JSON.stringify(deployment, null, 2));
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
