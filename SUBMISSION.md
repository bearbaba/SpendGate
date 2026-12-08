# Aevum Builder Challenge #1 — DoraHacks submission (SpendGate)

Status: deployed + demo evidence complete 08/12/2026. Deadline 11/12/2026 15:00 VN (08:00 UTC).

## Project name

SpendGate — Evidence-Gated Stablecoin Payments for AI Agents

## Track

Native AI Assistants (companion PayeeGate covers Confirmation of Payee)

## Description

AI agents that hold stablecoins can pay the wrong invoice, pay it twice, or split one large purchase into many small payments that slip under per-transaction limits. SpendGate sits between the agent and the payee on QDay Aevum Testnet: the agent locks tUSD8 in escrow together with a bundle of evidence IDs, and the contract evaluates the bundle against the agent's policy before any money moves.

Every payment gets one of three decisions, recorded in a hash-chained on-chain evidence log: ALLOW (evidence and budgets pass, funds release), REVIEW (a human should look, funds stay in escrow until the owner approves or rejects, or the agent adds evidence and it auto-releases), BLOCK (a hard rule failed, funds refund to the agent in the same transaction).

Hard rules include duplicate or reused evidence, digest mismatch, per-transaction caps, and a cumulative per-purchase cap that closes the split-payment bypass. The owner manages policies and review decisions but can never redirect escrowed funds anywhere except the original payee or back to the agent — there is no withdrawal function.

Live demo run (08/12/2026, six payments, every decision path): two clean ALLOWs; a split purchase blocked when the cumulative total (2.80) passed the 2.50 purchase cap; duplicate evidence blocked; a 2.00 payment held for owner approval then released; a payment with only one evidence ID held, then auto-released when the agent added evidence. Total: 4.20 tUSD8 released, 2.15 refunded, escrow ends at 0. Every transaction is listed in DEMO_EVIDENCE.md.

Companion contract PayeeGate covers Confirmation of Payee: the payee signs the payment reference bound to the contract, payment id and payee-name hash; a signature from any other key is rejected on-chain, duplicate evidence never raises the distinct count, and owner-blocked payments refund the payer.

## Links

- GitHub: https://github.com/bearbaba/SpendGate
- Live demo: https://bearbaba.github.io/SpendGate/ — sidebar dashboard over the live contract: gate KPIs, payments table with a per-payment evidence file (decision timeline, evidence IDs, receipt link), policy & budget gauges read from `policies(agent)`, the full receipt hash chain with one-click in-browser verification against `lastReceiptHash`, and an animated demo runner for the ALLOW / REVIEW / BLOCK scenarios plus real testnet payments via wallet.
- Demo video (2:28, real evidence, English voiceover + subtitles): https://github.com/bearbaba/SpendGate/releases/download/v1.0.0/spendgate-demo-v2.mp4 (release: https://github.com/bearbaba/SpendGate/releases/tag/v1.0.0)
- SpendGate contract: https://explorer-test.qday.info/address/0x0C2ce5EC0908090289F9a8c24e25c4785C9D6d3c
- Deploy tx: https://explorer-test.qday.info/tx/0xb612e7103eda055a8b1f0678c38ba94996fd3ac4b9443876bb2c98793326c654
- Demo evidence (all tx hashes): https://github.com/bearbaba/SpendGate/blob/master/DEMO_EVIDENCE.md
- PayeeGate (Confirmation of Payee): https://github.com/bearbaba/payeegate-aevum · contract https://explorer-test.qday.info/address/0x1fbD28FB3611ECfe03E6B4E5769FbdCf23c83703
- tUSD8: https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483

## Key demo transactions

| Step | Tx | Result |
|---|---|---|
| 1 ALLOW clean 0.50 | 0x839b465cdfc434290eaa144804a7076da6e4c80804a94740a7e2cb9a2a03b3a5 | released |
| 2 ALLOW split 1st half 1.40 | 0x86b650a47949e30d60663890e1f3de91d7c9a2fe2ff63815dd6feddd86f26f85 | released |
| 3 BLOCK split 2nd half 1.40 | 0x61e639c8f6b0f85d3c2afb84a9e54c5adc12d85ea2cff50a1f0f50b571f5bf5f | OVER_PURCHASE_CAP, refunded |
| 4 BLOCK duplicate evidence 0.75 | 0x1e8cd5c4bc939de165ec087440178210edd91718fc136de9d3222757e5de0cb0 | DUPLICATE_EVIDENCE, refunded |
| 5 REVIEW 2.00 → owner approves | 0x497e80ec8f89021cd1f629f4d22ec03e81ef8bf463b04fe62206f07b2e66a7e1 → 0x2faae12f4618b72e725fc5dab401cf88d981e2b4933e2c31aabcad8d38cf1192 | ALLOW OWNER_APPROVED |
| 6 REVIEW 0.30 → add evidence | 0x8140b0da3b1fa14e4d03d9130769e57e187e86e7be6073374aa98d5cb268525d → 0xa34590f84ce349aabfd5318924b2583d91108547795bdd905487f17495537077 | ALLOW OK |
| Receipt chain head | 0xc8491155f04863dd99f9f38af385396ca780c3cb6bbeee15d77a65fd86d7aace | recomputable from events |
| PayeeGate ALLOW | 0xf9fdda66a72beff049fa26d6adbb94a1933f759b3aaf7ac2c590fb5f039dd911 | payee confirmed + released |
| PayeeGate block+refund | 0x51a7431d11215ea20d2c233578bd69603079ffc951c1e0a498180c596ad55a80 | refunded |
