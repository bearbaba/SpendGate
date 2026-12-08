const { expect } = require("chai");
const { ethers } = require("hardhat");

async function increaseTime(seconds) {
  await ethers.provider.send("evm_increaseTime", [seconds]);
  await ethers.provider.send("evm_mine", []);
}

// Enum mirrors (see contracts/SpendGate.sol)
const Decision = { NONE: 0, ALLOW: 1, REVIEW: 2, BLOCK: 3 };
const Status = { NONE: 0, ESCROWED: 1, RELEASED: 2, REFUNDED: 3 };
const Reason = {
  NONE: 0,
  OK: 1,
  INSUFFICIENT_EVIDENCE: 2,
  OWNER_APPROVAL_REQUIRED: 3,
  DAILY_CAP_REVIEW: 4,
  PAYEE_NOT_ALLOWLISTED: 5,
  EVIDENCE_CONTRADICTION: 6,
  NO_EVIDENCE: 7,
  EVIDENCE_DIGEST_MISMATCH: 8,
  DUPLICATE_EVIDENCE: 9,
  EVIDENCE_REUSED: 10,
  OVER_TX_CAP: 11,
  OVER_PURCHASE_CAP: 12,
  OWNER_APPROVED: 13,
  OWNER_REJECTED: 14,
  REVIEW_EXPIRED: 15,
};

const U = (n) => ethers.parseUnits(String(n), 6); // tUSD8 has 6 decimals

let evidenceCounter = 0;
function freshEvidenceIds(count) {
  const ids = [];
  for (let i = 0; i < count; i++) {
    evidenceCounter += 1;
    ids.push(ethers.keccak256(ethers.toUtf8Bytes(`evidence-${evidenceCounter}`)));
  }
  return ids.sort(); // contract requires strictly ascending order
}
function digestOf(ids) {
  return ethers.keccak256(ethers.solidityPacked(["bytes32[]"], [ids]));
}
function purchaseId(label) {
  return ethers.keccak256(ethers.toUtf8Bytes(`purchase-${label}`));
}

describe("SpendGate", function () {
  let owner, agent, payee, verifier, stranger;
  let token, gate;

  // Default demo policy: tx cap 3, purchase cap 2.5, daily cap 10,
  // approval threshold 1.5, min evidence 2, allowlist off.
  const POLICY = {
    perTxCap: U(3),
    purchaseCap: U(2.5),
    dailyCap: U(10),
    approvalThreshold: U(1.5),
    minEvidence: 2,
    allowlistEnabled: false,
  };

  async function registerAgent(overrides = {}) {
    const p = { ...POLICY, ...overrides };
    await gate
      .connect(owner)
      .registerAgent(agent.address, p.perTxCap, p.purchaseCap, p.dailyCap, p.approvalThreshold, p.minEvidence, p.allowlistEnabled);
  }

  async function create({ amount = U(0.5), purchase = purchaseId("default"), ids = freshEvidenceIds(3), digest, to = payee.address } = {}) {
    const d = digest ?? digestOf(ids);
    const tx = await gate.connect(agent).createPayment(to, amount, purchase, ids, d);
    const receipt = await tx.wait();
    const id = await gate.nextPaymentId().then((n) => n - 1n);
    return { id, tx, receipt };
  }

  beforeEach(async function () {
    [owner, agent, payee, verifier, stranger] = await ethers.getSigners();
    token = await (await ethers.getContractFactory("MockUSD8")).deploy();
    gate = await (await ethers.getContractFactory("SpendGate")).deploy(await token.getAddress(), owner.address);
    await token.mint(agent.address, U(1000));
    await token.connect(agent).approve(await gate.getAddress(), ethers.MaxUint256);
    await registerAgent();
    await gate.connect(owner).setVerifier(verifier.address, true);
  });

  describe("ALLOW path", function () {
    it("releases funds to the payee when evidence and budgets pass", async function () {
      const before = await token.balanceOf(payee.address);
      const { id } = await create({ amount: U(0.5) });
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.ALLOW);
      expect(p.reason).to.equal(Reason.OK);
      expect(p.status).to.equal(Status.RELEASED);
      expect(await token.balanceOf(payee.address)).to.equal(before + U(0.5));
      expect(await token.balanceOf(await gate.getAddress())).to.equal(0n);
      expect(await gate.totalReleased()).to.equal(U(0.5));
    });

    it("emits PaymentCreated, DecisionRecorded and FundsReleased", async function () {
      const ids = freshEvidenceIds(2);
      await expect(gate.connect(agent).createPayment(payee.address, U(0.5), purchaseId("ev"), ids, digestOf(ids)))
        .to.emit(gate, "DecisionRecorded")
        .and.to.emit(gate, "FundsReleased");
    });

    it("marks evidence as consumed after a release", async function () {
      const ids = freshEvidenceIds(2);
      await create({ ids });
      for (const id of ids) expect(await gate.evidenceUsed(id)).to.equal(true);
    });
  });

  describe("BLOCK paths (hard rules)", function () {
    it("blocks a payment with no evidence and refunds in the same tx", async function () {
      const before = await token.balanceOf(agent.address);
      const { id } = await create({ ids: [], digest: digestOf([]) });
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.BLOCK);
      expect(p.reason).to.equal(Reason.NO_EVIDENCE);
      expect(p.status).to.equal(Status.REFUNDED);
      expect(await token.balanceOf(agent.address)).to.equal(before);
    });

    it("blocks when the evidence digest does not match the bundle", async function () {
      const ids = freshEvidenceIds(3);
      const wrong = digestOf(freshEvidenceIds(3));
      const { id } = await create({ ids, digest: wrong });
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.BLOCK);
      expect(p.reason).to.equal(Reason.EVIDENCE_DIGEST_MISMATCH);
    });

    it("blocks duplicate evidence IDs inside one bundle", async function () {
      const ids = freshEvidenceIds(2);
      const dup = [ids[0], ids[0]];
      const { id } = await create({ ids: dup });
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.BLOCK);
      expect(p.reason).to.equal(Reason.DUPLICATE_EVIDENCE);
    });

    it("blocks evidence that was already spent by an earlier payment", async function () {
      const ids = freshEvidenceIds(3);
      await create({ ids, purchase: purchaseId("first") });
      const { id } = await create({ ids, purchase: purchaseId("second") });
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.BLOCK);
      expect(p.reason).to.equal(Reason.EVIDENCE_REUSED);
    });

    it("blocks amounts above the per-transaction cap", async function () {
      const { id } = await create({ amount: U(3.5) });
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.BLOCK);
      expect(p.reason).to.equal(Reason.OVER_TX_CAP);
    });

    it("blocks the split-payment bypass via the cumulative purchase cap", async function () {
      // Two payments of 1.4 for one purchase: each is under every per-tx
      // limit, but together they pass the 2.5 purchase cap.
      const purchase = purchaseId("split");
      const first = await create({ amount: U(1.4), purchase });
      expect((await gate.getPayment(first.id)).decision).to.equal(Decision.ALLOW);

      const agentBefore = await token.balanceOf(agent.address);
      const second = await create({ amount: U(1.4), purchase });
      const p = await gate.getPayment(second.id);
      expect(p.decision).to.equal(Decision.BLOCK);
      expect(p.reason).to.equal(Reason.OVER_PURCHASE_CAP);
      expect(await token.balanceOf(agent.address)).to.equal(agentBefore); // refunded
      expect(await gate.purchaseSpent(purchase)).to.equal(U(1.4));
    });

    it("does not let a blocked payment consume evidence or purchase budget", async function () {
      const ids = freshEvidenceIds(3);
      const purchase = purchaseId("blocked-budget");
      const { id } = await create({ amount: U(3.5), ids, purchase });
      expect((await gate.getPayment(id)).decision).to.equal(Decision.BLOCK);
      expect(await gate.purchaseSpent(purchase)).to.equal(0n);
      for (const e of ids) expect(await gate.evidenceUsed(e)).to.equal(false);
      // The same evidence still works on a corrected payment.
      const retry = await create({ amount: U(0.5), ids, purchase });
      expect((await gate.getPayment(retry.id)).decision).to.equal(Decision.ALLOW);
    });
  });

  describe("REVIEW paths (soft rules)", function () {
    it("escrows amounts at or above the approval threshold", async function () {
      const { id } = await create({ amount: U(2) });
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.REVIEW);
      expect(p.reason).to.equal(Reason.OWNER_APPROVAL_REQUIRED);
      expect(p.status).to.equal(Status.ESCROWED);
      expect(await token.balanceOf(await gate.getAddress())).to.equal(U(2));
      expect(await gate.totalEscrowed()).to.equal(U(2));
    });

    it("escrows when distinct evidence is below the policy minimum", async function () {
      const { id } = await create({ ids: freshEvidenceIds(1) });
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.REVIEW);
      expect(p.reason).to.equal(Reason.INSUFFICIENT_EVIDENCE);
    });

    it("escrows when the rolling daily cap would be passed", async function () {
      await registerAgent({ dailyCap: U(1), approvalThreshold: U(100) });
      await create({ amount: U(0.8), purchase: purchaseId("d1") });
      const { id } = await create({ amount: U(0.5), purchase: purchaseId("d2") });
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.REVIEW);
      expect(p.reason).to.equal(Reason.DAILY_CAP_REVIEW);
    });

    it("escrows payments to payees that are not allowlisted", async function () {
      await registerAgent({ allowlistEnabled: true });
      const { id } = await create({});
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.REVIEW);
      expect(p.reason).to.equal(Reason.PAYEE_NOT_ALLOWLISTED);

      await gate.connect(owner).setPayeeAllowlisted(agent.address, payee.address, true);
      const ok = await create({ purchase: purchaseId("allowlisted") });
      expect((await gate.getPayment(ok.id)).decision).to.equal(Decision.ALLOW);
    });

    it("releases automatically once the agent adds enough evidence", async function () {
      const firstIds = freshEvidenceIds(1);
      const { id } = await create({ ids: firstIds, amount: U(0.4) });
      expect((await gate.getPayment(id)).status).to.equal(Status.ESCROWED);

      const merged = [...firstIds, ...freshEvidenceIds(2)].sort();
      await gate.connect(agent).addEvidence(id, merged, digestOf(merged));
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.ALLOW);
      expect(p.status).to.equal(Status.RELEASED);
      expect(p.evidenceCount).to.equal(3n);
      expect(await token.balanceOf(payee.address)).to.equal(U(0.4));
    });

    it("rejects evidence swaps: the new bundle must be a superset", async function () {
      const firstIds = freshEvidenceIds(1);
      const { id } = await create({ ids: firstIds });
      const swapped = freshEvidenceIds(3);
      await expect(gate.connect(agent).addEvidence(id, swapped, digestOf(swapped))).to.be.revertedWithCustomError(
        gate,
        "EvidenceNotSuperset"
      );
    });

    it("blocks and refunds when added evidence was spent elsewhere", async function () {
      const spentIds = freshEvidenceIds(3);
      await create({ ids: spentIds, purchase: purchaseId("spender") });

      const firstIds = freshEvidenceIds(1);
      const { id } = await create({ ids: firstIds, purchase: purchaseId("adder") });
      const merged = [...firstIds, spentIds[0]].sort();
      await gate.connect(agent).addEvidence(id, merged, digestOf(merged));
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.BLOCK);
      expect(p.reason).to.equal(Reason.EVIDENCE_REUSED);
      expect(p.status).to.equal(Status.REFUNDED);
      // The other payment's evidence reservation must survive the refund.
      expect(await gate.evidenceOwner(spentIds[0])).to.not.equal(0n);
      expect(await gate.evidenceUsed(spentIds[0])).to.equal(true);
    });
  });

  describe("review resolution", function () {
    it("owner approval releases escrowed funds to the payee", async function () {
      const { id } = await create({ amount: U(2) });
      await expect(gate.connect(owner).approve(id)).to.emit(gate, "FundsReleased");
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.ALLOW);
      expect(p.reason).to.equal(Reason.OWNER_APPROVED);
      expect(p.status).to.equal(Status.RELEASED);
      expect(await token.balanceOf(payee.address)).to.equal(U(2));
      expect(await gate.totalEscrowed()).to.equal(0n);
    });

    it("owner rejection refunds the agent and frees evidence + budget", async function () {
      const ids = freshEvidenceIds(3);
      const purchase = purchaseId("rejected");
      const { id } = await create({ amount: U(2), ids, purchase });
      const before = await token.balanceOf(agent.address);
      await gate.connect(owner).reject(id);
      const p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.BLOCK);
      expect(p.reason).to.equal(Reason.OWNER_REJECTED);
      expect(p.status).to.equal(Status.REFUNDED);
      expect(await token.balanceOf(agent.address)).to.equal(before + U(2));
      expect(await gate.purchaseSpent(purchase)).to.equal(0n);
      for (const e of ids) expect(await gate.evidenceUsed(e)).to.equal(false);
    });

    it("expires stale reviews back to the agent", async function () {
      const { id } = await create({ amount: U(2) });
      await expect(gate.connect(stranger).expire(id)).to.be.revertedWithCustomError(gate, "ReviewNotExpired");
      await increaseTime(3 * 24 * 3600 + 1);
      await gate.connect(stranger).expire(id);
      const p = await gate.getPayment(id);
      expect(p.reason).to.equal(Reason.REVIEW_EXPIRED);
      expect(p.status).to.equal(Status.REFUNDED);
    });

    it("makes double release impossible", async function () {
      const { id } = await create({ amount: U(2) });
      await gate.connect(owner).approve(id);
      await expect(gate.connect(owner).approve(id)).to.be.revertedWithCustomError(gate, "PaymentNotEscrowed");
      await expect(gate.connect(owner).reject(id)).to.be.revertedWithCustomError(gate, "PaymentNotEscrowed");
      expect(await token.balanceOf(payee.address)).to.equal(U(2)); // paid exactly once
    });

    it("only the owner can approve or reject", async function () {
      const { id } = await create({ amount: U(2) });
      await expect(gate.connect(agent).approve(id)).to.be.revertedWithCustomError(gate, "NotOwner");
      await expect(gate.connect(stranger).reject(id)).to.be.revertedWithCustomError(gate, "NotOwner");
    });
  });

  describe("contradiction flags", function () {
    it("a verifier flag forces REVIEW and clearing re-evaluates to ALLOW", async function () {
      // Start in REVIEW via insufficient evidence, add evidence is not used;
      // instead flag a payment that is escrowed for approval, then clear it
      // after raising the threshold so it can auto-release.
      const { id } = await create({ amount: U(2) });
      await gate.connect(verifier).flagContradiction(id);
      let p = await gate.getPayment(id);
      expect(p.contradictionFlagged).to.equal(true);
      expect(p.reason).to.equal(Reason.EVIDENCE_CONTRADICTION);

      await registerAgent({ approvalThreshold: U(100) });
      await gate.connect(owner).clearContradiction(id);
      p = await gate.getPayment(id);
      expect(p.decision).to.equal(Decision.ALLOW);
      expect(p.status).to.equal(Status.RELEASED);
    });

    it("records a post-hoc flag on released payments without clawing back", async function () {
      const { id } = await create({ amount: U(0.5) });
      await expect(gate.connect(verifier).flagContradiction(id)).to.emit(gate, "ContradictionFlagged");
      const p = await gate.getPayment(id);
      expect(p.status).to.equal(Status.RELEASED);
      expect(p.contradictionFlagged).to.equal(true);
      expect(await token.balanceOf(payee.address)).to.equal(U(0.5));
    });

    it("strangers cannot flag contradictions", async function () {
      const { id } = await create({ amount: U(2) });
      await expect(gate.connect(stranger).flagContradiction(id)).to.be.revertedWithCustomError(gate, "NotVerifier");
    });
  });

  describe("receipt chain (evidence log)", function () {
    it("chains every receipt hash to the previous one", async function () {
      const a = await create({ purchase: purchaseId("c1") });
      const b = await create({ amount: U(2), purchase: purchaseId("c2") }); // REVIEW
      const bReview = await gate.getPayment(b.id);
      await gate.connect(owner).approve(b.id);

      const pa = await gate.getPayment(a.id);
      const pb = await gate.getPayment(b.id);
      expect(pa.prevReceiptHash).to.equal(ethers.ZeroHash);
      // Each decision transition is one link: REVIEW links to payment A's
      // receipt, the approval links to the REVIEW receipt.
      expect(bReview.prevReceiptHash).to.equal(pa.receiptHash);
      expect(pb.prevReceiptHash).to.equal(bReview.receiptHash);
      expect(await gate.lastReceiptHash()).to.equal(pb.receiptHash);

      // Anyone can recompute the hash from public fields.
      const recomputed = await gate.computeReceiptHash(
        pb.prevReceiptHash,
        pb.id,
        pb.decision,
        pb.reason,
        pb.evidenceDigest,
        pb.amount,
        pb.payee,
        pb.agent,
        pb.decidedAt
      );
      expect(recomputed).to.equal(pb.receiptHash);
    });
  });

  describe("access control & safety", function () {
    it("reverts for unregistered agents", async function () {
      await token.mint(stranger.address, U(10));
      await token.connect(stranger).approve(await gate.getAddress(), U(10));
      const ids = freshEvidenceIds(2);
      await expect(
        gate.connect(stranger).createPayment(payee.address, U(1), purchaseId("x"), ids, digestOf(ids))
      ).to.be.revertedWithCustomError(gate, "AgentNotRegistered");
    });

    it("reverts on zero amount, zero payee and oversized evidence bundles", async function () {
      const ids = freshEvidenceIds(2);
      await expect(
        gate.connect(agent).createPayment(payee.address, 0, purchaseId("z"), ids, digestOf(ids))
      ).to.be.revertedWithCustomError(gate, "ZeroAmount");
      await expect(
        gate.connect(agent).createPayment(ethers.ZeroAddress, U(1), purchaseId("z"), ids, digestOf(ids))
      ).to.be.revertedWithCustomError(gate, "ZeroAddress");
      const many = freshEvidenceIds(17);
      await expect(
        gate.connect(agent).createPayment(payee.address, U(1), purchaseId("z"), many, digestOf(many))
      ).to.be.revertedWithCustomError(gate, "TooManyEvidence");
    });

    it("pause stops new payments but never traps escrowed funds", async function () {
      const { id } = await create({ amount: U(2) });
      await gate.connect(owner).setPaused(true);
      const ids = freshEvidenceIds(2);
      await expect(
        gate.connect(agent).createPayment(payee.address, U(0.5), purchaseId("p"), ids, digestOf(ids))
      ).to.be.revertedWithCustomError(gate, "ContractPaused");
      // Review resolution still works while paused.
      await gate.connect(owner).reject(id);
      expect((await gate.getPayment(id)).status).to.equal(Status.REFUNDED);
    });

    it("keeps the escrow invariant: contract balance == totalEscrowed", async function () {
      await create({ amount: U(2), purchase: purchaseId("i1") }); // escrowed
      await create({ amount: U(0.5), purchase: purchaseId("i2") }); // released
      await create({ amount: U(3.5), purchase: purchaseId("i3") }); // blocked
      const bal = await token.balanceOf(await gate.getAddress());
      expect(bal).to.equal(await gate.totalEscrowed());
      expect(bal).to.equal(U(2));
    });

    it("only the owner manages policies, verifiers and pause", async function () {
      await expect(gate.connect(stranger).setPaused(true)).to.be.revertedWithCustomError(gate, "NotOwner");
      await expect(gate.connect(stranger).setVerifier(stranger.address, true)).to.be.revertedWithCustomError(
        gate,
        "NotOwner"
      );
      await expect(
        gate.connect(stranger).registerAgent(stranger.address, 1, 1, 1, 1, 1, false)
      ).to.be.revertedWithCustomError(gate, "NotOwner");
    });

    it("rejects invalid policies", async function () {
      await expect(
        gate.connect(owner).registerAgent(agent.address, 0, 1, 1, 1, 1, false)
      ).to.be.revertedWithCustomError(gate, "InvalidPolicy");
      await expect(
        gate.connect(owner).registerAgent(agent.address, 1, 1, 1, 1, 0, false)
      ).to.be.revertedWithCustomError(gate, "InvalidPolicy");
    });
  });
});
