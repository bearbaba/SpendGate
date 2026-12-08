// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "./interfaces/IERC20.sol";

/// @title SpendGate — evidence-gated stablecoin payments for AI agents
/// @notice SpendGate sits between an AI agent and the payee. The agent locks
///         tUSD8 in escrow together with a bundle of evidence IDs. Before any
///         money moves, the contract evaluates the bundle against the agent's
///         policy and records one of three decisions:
///
///           ALLOW  — evidence and budgets check out; funds release to payee.
///           REVIEW — something needs a human; funds stay in escrow until the
///                    owner approves (release) or rejects (refund).
///           BLOCK  — a hard rule failed; funds refund to the agent at once.
///
///         Every decision is written to an on-chain evidence log: a
///         `DecisionRecorded` event plus a receipt whose hash chains to the
///         previous receipt, so the audit trail cannot be quietly rewritten.
///
///         Hard rules that produce BLOCK:
///           - no evidence at all, a digest that does not match the bundle,
///             duplicate evidence IDs, or evidence already spent elsewhere;
///           - amount above the per-transaction cap;
///           - cumulative spend for the same purchaseId above the purchase
///             cap (this closes the split-payment bypass: many small payments
///             for one purchase still add up).
///
///         Soft rules that produce REVIEW:
///           - fewer distinct evidence IDs than the policy minimum (the agent
///             can add evidence and the payment re-evaluates automatically);
///           - amount at or above the owner-approval threshold;
///           - the agent's rolling 24h released total would pass its daily cap;
///           - payee not on the agent's allowlist (when the allowlist is on);
///           - a verifier flagged contradictory evidence.
///
///         Trust model: the owner can approve or reject escrowed payments and
///         manage policies, but can never redirect escrowed funds anywhere
///         other than the original payee (approve) or back to the agent
///         (reject / expiry). There is no withdrawal function.
///
/// @dev Written for QDay Aevum Testnet (chain 44005, Shanghai EVM). No
///      transient storage, no Cancun opcodes, no external dependencies.
contract SpendGate {
    // ------------------------------------------------------------------ types

    enum Decision {
        NONE,
        ALLOW,
        REVIEW,
        BLOCK
    }

    enum Status {
        NONE,
        ESCROWED, // held for review
        RELEASED, // paid to payee (terminal)
        REFUNDED // returned to agent (terminal)
    }

    enum Reason {
        NONE,
        OK,
        // REVIEW reasons
        INSUFFICIENT_EVIDENCE,
        OWNER_APPROVAL_REQUIRED,
        DAILY_CAP_REVIEW,
        PAYEE_NOT_ALLOWLISTED,
        EVIDENCE_CONTRADICTION,
        // BLOCK reasons
        NO_EVIDENCE,
        EVIDENCE_DIGEST_MISMATCH,
        DUPLICATE_EVIDENCE,
        EVIDENCE_REUSED,
        OVER_TX_CAP,
        OVER_PURCHASE_CAP,
        // terminal outcomes after review
        OWNER_APPROVED,
        OWNER_REJECTED,
        REVIEW_EXPIRED
    }

    struct AgentPolicy {
        bool registered;
        uint256 perTxCap; // hard cap for one payment
        uint256 purchaseCap; // hard cumulative cap per purchaseId
        uint256 dailyCap; // rolling-24h released cap (soft: REVIEW)
        uint256 approvalThreshold; // amount >= threshold needs owner approval
        uint8 minEvidence; // distinct evidence IDs required to ALLOW
        bool allowlistEnabled;
    }

    struct Payment {
        uint256 id;
        address agent;
        address payee;
        uint256 amount;
        bytes32 purchaseId;
        bytes32 evidenceDigest;
        uint256 evidenceCount;
        Decision decision;
        Reason reason;
        Status status;
        bool contradictionFlagged;
        uint256 createdAt;
        uint256 decidedAt;
        bytes32 prevReceiptHash;
        bytes32 receiptHash;
    }

    // ------------------------------------------------------------------ state

    uint256 public constant MAX_EVIDENCE = 16;
    uint256 public constant WINDOW = 1 days;

    IERC20 public immutable token;
    address public owner;
    bool public paused;
    uint256 public reviewTimeout;

    uint256 public nextPaymentId = 1;
    bytes32 public lastReceiptHash;
    uint256 public totalEscrowed;
    uint256 public totalReleased;
    uint256 public totalRefunded;

    mapping(address => AgentPolicy) public policies;
    mapping(address => mapping(address => bool)) public payeeAllowlist;
    mapping(address => bool) public verifiers;

    /// @notice Cumulative committed (released or escrowed) amount per purchase.
    mapping(bytes32 => uint256) public purchaseSpent;
    /// @notice Which payment currently consumes an evidence ID (0 = free).
    ///         Ownership tracking means a refund can only free evidence that
    ///         the refunded payment itself reserved.
    mapping(bytes32 => uint256) public evidenceOwner;

    mapping(address => uint256) public windowReleased;
    mapping(address => uint256) public windowStart;

    mapping(uint256 => Payment) private _payments;
    mapping(uint256 => bytes32[]) private _paymentEvidence;

    uint256 private _lock = 1;

    // ----------------------------------------------------------------- events

    event AgentRegistered(
        address indexed agent,
        uint256 perTxCap,
        uint256 purchaseCap,
        uint256 dailyCap,
        uint256 approvalThreshold,
        uint8 minEvidence,
        bool allowlistEnabled
    );
    event AgentDeregistered(address indexed agent);
    event PayeeAllowlistUpdated(address indexed agent, address indexed payee, bool allowed);
    event VerifierUpdated(address indexed verifier, bool active);
    event PausedUpdated(bool paused);
    event ReviewTimeoutUpdated(uint256 reviewTimeout);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    event PaymentCreated(
        uint256 indexed paymentId,
        address indexed agent,
        address indexed payee,
        uint256 amount,
        bytes32 purchaseId,
        bytes32 evidenceDigest,
        uint256 evidenceCount
    );

    /// @notice The evidence log. One entry per decision transition; the
    ///         receiptHash chains to prevReceiptHash across the whole log.
    event DecisionRecorded(
        uint256 indexed paymentId,
        Decision decision,
        Reason reason,
        Status status,
        bytes32 evidenceDigest,
        bytes32 prevReceiptHash,
        bytes32 receiptHash,
        uint256 timestamp
    );

    event FundsReleased(uint256 indexed paymentId, address indexed payee, uint256 amount);
    event FundsRefunded(uint256 indexed paymentId, address indexed agent, uint256 amount);
    event EvidenceAdded(uint256 indexed paymentId, uint256 newEvidenceCount, bytes32 newEvidenceDigest);
    event ContradictionFlagged(uint256 indexed paymentId, address indexed flaggedBy, bool afterRelease);
    event ContradictionCleared(uint256 indexed paymentId, address indexed clearedBy);

    // ----------------------------------------------------------------- errors

    error NotOwner();
    error NotAgent();
    error NotVerifier();
    error ContractPaused();
    error ZeroAddress();
    error ZeroAmount();
    error AgentNotRegistered(address agent);
    error PaymentNotFound(uint256 paymentId);
    error PaymentNotEscrowed(uint256 paymentId);
    error TooManyEvidence(uint256 count);
    error EvidenceNotSuperset();
    error ReviewNotExpired(uint256 paymentId, uint256 expiresAt);
    error TransferFailed();
    error ReentrantCall();
    error InvalidPolicy();

    // -------------------------------------------------------------- modifiers

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert ContractPaused();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert ReentrantCall();
        _lock = 2;
        _;
        _lock = 1;
    }

    // ------------------------------------------------------------ constructor

    constructor(IERC20 token_, address owner_) {
        if (address(token_) == address(0) || owner_ == address(0)) revert ZeroAddress();
        token = token_;
        owner = owner_;
        reviewTimeout = 3 days;
        emit OwnershipTransferred(address(0), owner_);
    }

    // ----------------------------------------------------------- owner admin

    function registerAgent(
        address agent,
        uint256 perTxCap,
        uint256 purchaseCap,
        uint256 dailyCap,
        uint256 approvalThreshold,
        uint8 minEvidence,
        bool allowlistEnabled
    ) external onlyOwner {
        if (agent == address(0)) revert ZeroAddress();
        if (perTxCap == 0 || purchaseCap == 0 || dailyCap == 0 || approvalThreshold == 0) {
            revert InvalidPolicy();
        }
        if (minEvidence == 0 || minEvidence > MAX_EVIDENCE) revert InvalidPolicy();
        policies[agent] = AgentPolicy({
            registered: true,
            perTxCap: perTxCap,
            purchaseCap: purchaseCap,
            dailyCap: dailyCap,
            approvalThreshold: approvalThreshold,
            minEvidence: minEvidence,
            allowlistEnabled: allowlistEnabled
        });
        emit AgentRegistered(agent, perTxCap, purchaseCap, dailyCap, approvalThreshold, minEvidence, allowlistEnabled);
    }

    function deregisterAgent(address agent) external onlyOwner {
        policies[agent].registered = false;
        emit AgentDeregistered(agent);
    }

    function setPayeeAllowlisted(address agent, address payee, bool allowed) external onlyOwner {
        if (payee == address(0)) revert ZeroAddress();
        payeeAllowlist[agent][payee] = allowed;
        emit PayeeAllowlistUpdated(agent, payee, allowed);
    }

    function setVerifier(address verifier, bool active) external onlyOwner {
        if (verifier == address(0)) revert ZeroAddress();
        verifiers[verifier] = active;
        emit VerifierUpdated(verifier, active);
    }

    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedUpdated(paused_);
    }

    function setReviewTimeout(uint256 reviewTimeout_) external onlyOwner {
        if (reviewTimeout_ == 0) revert InvalidPolicy();
        reviewTimeout = reviewTimeout_;
        emit ReviewTimeoutUpdated(reviewTimeout_);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    // ------------------------------------------------------------ core: create

    /// @notice Lock `amount` of tUSD8 in escrow and evaluate the payment.
    /// @param payee Who gets paid if the decision is ALLOW.
    /// @param amount tUSD8 amount in base units (6 decimals).
    /// @param purchaseId Groups payments that belong to one purchase; the
    ///        purchase cap is enforced on the cumulative total.
    /// @param evidenceIds Distinct evidence identifiers, sorted ascending.
    /// @param evidenceDigest keccak256(abi.encodePacked(evidenceIds)).
    /// @return paymentId The new payment's id; read its receipt with getPayment.
    function createPayment(
        address payee,
        uint256 amount,
        bytes32 purchaseId,
        bytes32[] calldata evidenceIds,
        bytes32 evidenceDigest
    ) external whenNotPaused nonReentrant returns (uint256 paymentId) {
        AgentPolicy storage policy = policies[msg.sender];
        if (!policy.registered) revert AgentNotRegistered(msg.sender);
        if (payee == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (evidenceIds.length > MAX_EVIDENCE) revert TooManyEvidence(evidenceIds.length);

        paymentId = nextPaymentId++;

        Payment storage p = _payments[paymentId];
        p.id = paymentId;
        p.agent = msg.sender;
        p.payee = payee;
        p.amount = amount;
        p.purchaseId = purchaseId;
        p.evidenceDigest = evidenceDigest;
        p.evidenceCount = evidenceIds.length;
        p.createdAt = block.timestamp;
        for (uint256 i = 0; i < evidenceIds.length; i++) {
            _paymentEvidence[paymentId].push(evidenceIds[i]);
        }

        emit PaymentCreated(paymentId, msg.sender, payee, amount, purchaseId, evidenceDigest, evidenceIds.length);

        // Custody first: pull the funds, then decide. A BLOCK refunds inside
        // the same transaction, so the receipt always reflects real custody.
        if (!token.transferFrom(msg.sender, address(this), amount)) revert TransferFailed();

        (Decision decision, Reason reason) = _evaluate(p, policy, evidenceIds);

        if (decision == Decision.BLOCK) {
            p.status = Status.REFUNDED;
            totalRefunded += amount;
            _recordDecision(p, decision, reason);
            if (!token.transfer(msg.sender, amount)) revert TransferFailed();
            emit FundsRefunded(paymentId, msg.sender, amount);
            return paymentId;
        }

        // Committed from here on: reserve evidence and purchase budget.
        _reserveEvidence(paymentId);
        purchaseSpent[purchaseId] += amount;

        if (decision == Decision.ALLOW) {
            _release(p, Reason.OK);
        } else {
            p.status = Status.ESCROWED;
            totalEscrowed += amount;
            _recordDecision(p, Decision.REVIEW, reason);
        }
        return paymentId;
    }

    // ------------------------------------------------- core: review resolution

    /// @notice Owner approves an escrowed payment: funds release to the payee.
    ///         Approval overrides REVIEW reasons (threshold, daily cap,
    ///         allowlist, contradiction, missing evidence) — it is the human
    ///         decision the REVIEW state exists for. BLOCK outcomes are final
    ///         and can never be approved after the fact.
    function approve(uint256 paymentId) external onlyOwner nonReentrant {
        Payment storage p = _escrowedPayment(paymentId);
        totalEscrowed -= p.amount;
        _release(p, Reason.OWNER_APPROVED);
    }

    /// @notice Owner rejects an escrowed payment: funds refund to the agent,
    ///         evidence is freed and the purchase budget is restored.
    function reject(uint256 paymentId) external onlyOwner nonReentrant {
        Payment storage p = _escrowedPayment(paymentId);
        _refund(p, Reason.OWNER_REJECTED);
    }

    /// @notice Anyone may expire a payment that sat in review past the
    ///         timeout; funds refund to the agent.
    function expire(uint256 paymentId) external nonReentrant {
        Payment storage p = _escrowedPayment(paymentId);
        uint256 expiresAt = p.createdAt + reviewTimeout;
        if (block.timestamp < expiresAt) revert ReviewNotExpired(paymentId, expiresAt);
        _refund(p, Reason.REVIEW_EXPIRED);
    }

    /// @notice The agent adds evidence to an escrowed payment. The new bundle
    ///         must be a superset of the old one (evidence can be added,
    ///         never swapped out). The payment then re-evaluates: if every
    ///         soft rule now passes it releases automatically.
    function addEvidence(uint256 paymentId, bytes32[] calldata newEvidenceIds, bytes32 newEvidenceDigest)
        external
        whenNotPaused
        nonReentrant
    {
        Payment storage p = _escrowedPayment(paymentId);
        if (msg.sender != p.agent) revert NotAgent();
        if (newEvidenceIds.length > MAX_EVIDENCE) revert TooManyEvidence(newEvidenceIds.length);
        if (keccak256(abi.encodePacked(newEvidenceIds)) != newEvidenceDigest) {
            revert EvidenceNotSuperset();
        }
        _requireSuperset(paymentId, newEvidenceIds);

        // Free the old reservations, then reserve the merged bundle.
        _freeEvidence(paymentId);
        delete _paymentEvidence[paymentId];
        for (uint256 i = 0; i < newEvidenceIds.length; i++) {
            _paymentEvidence[paymentId].push(newEvidenceIds[i]);
        }
        p.evidenceDigest = newEvidenceDigest;
        p.evidenceCount = newEvidenceIds.length;
        emit EvidenceAdded(paymentId, newEvidenceIds.length, newEvidenceDigest);

        AgentPolicy storage policy = policies[p.agent];
        (Decision decision, Reason reason) = _evaluate(p, policy, newEvidenceIds);

        if (decision == Decision.BLOCK) {
            // The merged bundle broke a hard rule (e.g. reused evidence).
            _refund(p, reason);
            return;
        }
        _reserveEvidence(paymentId);
        if (decision == Decision.ALLOW) {
            totalEscrowed -= p.amount;
            _release(p, Reason.OK);
        } else {
            _recordDecision(p, Decision.REVIEW, reason);
        }
    }

    /// @notice A verifier (or the owner) flags contradictory evidence. On an
    ///         escrowed payment this forces REVIEW until cleared; on a
    ///         released payment it is recorded as a post-hoc audit flag.
    function flagContradiction(uint256 paymentId) external nonReentrant {
        if (msg.sender != owner && !verifiers[msg.sender]) revert NotVerifier();
        Payment storage p = _payment(paymentId);
        bool afterRelease = p.status == Status.RELEASED;
        p.contradictionFlagged = true;
        emit ContradictionFlagged(paymentId, msg.sender, afterRelease);
        if (p.status == Status.ESCROWED) {
            _recordDecision(p, Decision.REVIEW, Reason.EVIDENCE_CONTRADICTION);
        }
    }

    /// @notice Owner clears a contradiction flag; the payment re-evaluates and
    ///         releases automatically if every other rule passes.
    function clearContradiction(uint256 paymentId) external onlyOwner nonReentrant {
        Payment storage p = _escrowedPayment(paymentId);
        p.contradictionFlagged = false;
        emit ContradictionCleared(paymentId, msg.sender);

        AgentPolicy storage policy = policies[p.agent];
        (Decision decision, Reason reason) = _evaluate(p, policy, _paymentEvidence[paymentId]);
        if (decision == Decision.ALLOW) {
            totalEscrowed -= p.amount;
            _release(p, Reason.OK);
        } else if (decision == Decision.BLOCK) {
            _refund(p, reason);
        } else {
            _recordDecision(p, Decision.REVIEW, reason);
        }
    }

    // ------------------------------------------------------------------ views

    function getPayment(uint256 paymentId) external view returns (Payment memory) {
        return _payment(paymentId);
    }

    function getEvidenceIds(uint256 paymentId) external view returns (bytes32[] memory) {
        _payment(paymentId);
        return _paymentEvidence[paymentId];
    }

    /// @notice Recompute a receipt hash from its parts so anyone can verify
    ///         the chain off-chain against DecisionRecorded events.
    function computeReceiptHash(
        bytes32 prevReceiptHash,
        uint256 paymentId,
        Decision decision,
        Reason reason,
        bytes32 evidenceDigest,
        uint256 amount,
        address payee,
        address agent,
        uint256 decidedAt
    ) public pure returns (bytes32) {
        return keccak256(
            abi.encode(prevReceiptHash, paymentId, decision, reason, evidenceDigest, amount, payee, agent, decidedAt)
        );
    }

    /// @notice Evidence digest for a bundle, exactly as createPayment expects.
    function computeEvidenceDigest(bytes32[] calldata evidenceIds) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(evidenceIds));
    }

    /// @notice Whether an evidence ID is currently consumed by some payment.
    function evidenceUsed(bytes32 evidenceId) external view returns (bool) {
        return evidenceOwner[evidenceId] != 0;
    }

    /// @notice Released total for an agent in its current rolling window.
    function currentWindowReleased(address agent) public view returns (uint256) {
        if (block.timestamp >= windowStart[agent] + WINDOW) return 0;
        return windowReleased[agent];
    }

    // -------------------------------------------------------------- internals

    function _payment(uint256 paymentId) internal view returns (Payment storage) {
        Payment storage p = _payments[paymentId];
        if (p.status == Status.NONE) revert PaymentNotFound(paymentId);
        return p;
    }

    function _escrowedPayment(uint256 paymentId) internal view returns (Payment storage) {
        Payment storage p = _payment(paymentId);
        if (p.status != Status.ESCROWED) revert PaymentNotEscrowed(paymentId);
        return p;
    }

    /// @dev Pure policy evaluation. BLOCK rules are checked before REVIEW
    ///      rules. Purchase-budget accounting excludes this payment's own
    ///      reservation when re-evaluating an escrowed payment.
    function _evaluate(Payment storage p, AgentPolicy storage policy, bytes32[] memory evidenceIds)
        internal
        view
        returns (Decision, Reason)
    {
        // ---- hard rules (BLOCK)
        if (evidenceIds.length == 0) return (Decision.BLOCK, Reason.NO_EVIDENCE);
        if (keccak256(abi.encodePacked(evidenceIds)) != p.evidenceDigest) {
            return (Decision.BLOCK, Reason.EVIDENCE_DIGEST_MISMATCH);
        }
        for (uint256 i = 1; i < evidenceIds.length; i++) {
            if (evidenceIds[i] <= evidenceIds[i - 1]) {
                return (Decision.BLOCK, Reason.DUPLICATE_EVIDENCE);
            }
        }
        for (uint256 i = 0; i < evidenceIds.length; i++) {
            uint256 holder = evidenceOwner[evidenceIds[i]];
            if (holder != 0 && holder != p.id) {
                return (Decision.BLOCK, Reason.EVIDENCE_REUSED);
            }
        }
        if (p.amount > policy.perTxCap) return (Decision.BLOCK, Reason.OVER_TX_CAP);
        uint256 committed = purchaseSpent[p.purchaseId];
        if (p.status == Status.ESCROWED) committed -= p.amount; // own reservation
        if (committed + p.amount > policy.purchaseCap) {
            return (Decision.BLOCK, Reason.OVER_PURCHASE_CAP);
        }

        // ---- soft rules (REVIEW)
        if (p.contradictionFlagged) return (Decision.REVIEW, Reason.EVIDENCE_CONTRADICTION);
        if (evidenceIds.length < policy.minEvidence) {
            return (Decision.REVIEW, Reason.INSUFFICIENT_EVIDENCE);
        }
        if (p.amount >= policy.approvalThreshold) {
            return (Decision.REVIEW, Reason.OWNER_APPROVAL_REQUIRED);
        }
        if (currentWindowReleased(p.agent) + p.amount > policy.dailyCap) {
            return (Decision.REVIEW, Reason.DAILY_CAP_REVIEW);
        }
        if (policy.allowlistEnabled && !payeeAllowlist[p.agent][p.payee]) {
            return (Decision.REVIEW, Reason.PAYEE_NOT_ALLOWLISTED);
        }

        return (Decision.ALLOW, Reason.OK);
    }

    function _requireSuperset(uint256 paymentId, bytes32[] calldata newIds) internal view {
        bytes32[] storage oldIds = _paymentEvidence[paymentId];
        if (newIds.length < oldIds.length) revert EvidenceNotSuperset();
        uint256 j = 0;
        for (uint256 i = 0; i < newIds.length && j < oldIds.length; i++) {
            if (newIds[i] == oldIds[j]) j++;
        }
        if (j != oldIds.length) revert EvidenceNotSuperset();
    }

    function _reserveEvidence(uint256 paymentId) internal {
        bytes32[] storage ids = _paymentEvidence[paymentId];
        for (uint256 i = 0; i < ids.length; i++) {
            evidenceOwner[ids[i]] = paymentId;
        }
    }

    function _freeEvidence(uint256 paymentId) internal {
        bytes32[] storage ids = _paymentEvidence[paymentId];
        for (uint256 i = 0; i < ids.length; i++) {
            if (evidenceOwner[ids[i]] == paymentId) {
                evidenceOwner[ids[i]] = 0;
            }
        }
    }

    function _recordDecision(Payment storage p, Decision decision, Reason reason) internal {
        p.decision = decision;
        p.reason = reason;
        p.decidedAt = block.timestamp;
        p.prevReceiptHash = lastReceiptHash;
        p.receiptHash = computeReceiptHash(
            lastReceiptHash, p.id, decision, reason, p.evidenceDigest, p.amount, p.payee, p.agent, block.timestamp
        );
        lastReceiptHash = p.receiptHash;
        emit DecisionRecorded(
            p.id, decision, reason, p.status, p.evidenceDigest, p.prevReceiptHash, p.receiptHash, block.timestamp
        );
    }

    function _release(Payment storage p, Reason reason) internal {
        p.status = Status.RELEASED;
        totalReleased += p.amount;
        _touchWindow(p.agent, p.amount);
        _recordDecision(p, Decision.ALLOW, reason);
        if (!token.transfer(p.payee, p.amount)) revert TransferFailed();
        emit FundsReleased(p.id, p.payee, p.amount);
    }

    function _refund(Payment storage p, Reason reason) internal {
        p.status = Status.REFUNDED;
        totalEscrowed -= p.amount;
        totalRefunded += p.amount;
        purchaseSpent[p.purchaseId] -= p.amount;
        _freeEvidence(p.id);
        _recordDecision(p, Decision.BLOCK, reason);
        if (!token.transfer(p.agent, p.amount)) revert TransferFailed();
        emit FundsRefunded(p.id, p.agent, p.amount);
    }

    function _touchWindow(address agent, uint256 amount) internal {
        if (block.timestamp >= windowStart[agent] + WINDOW) {
            windowStart[agent] = block.timestamp;
            windowReleased[agent] = amount;
        } else {
            windowReleased[agent] += amount;
        }
    }
}
