# SpendGate — Aevum Testnet demo evidence

Run: 2026-12-08T04:09:26.606Z · Chain: QDay Aevum Testnet (44005)

- SpendGate: [`0x0C2ce5EC0908090289F9a8c24e25c4785C9D6d3c`](https://explorer-test.qday.info/address/0x0C2ce5EC0908090289F9a8c24e25c4785C9D6d3c)
- Deploy tx: [`0xb612e7103eda055a8b1f0678c38ba94996fd3ac4b9443876bb2c98793326c654`](https://explorer-test.qday.info/tx/0xb612e7103eda055a8b1f0678c38ba94996fd3ac4b9443876bb2c98793326c654)
- tUSD8: [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483)
- Owner: `0x5ca25dEE4373049BC99767Ea64644FC97a2b9CF0` · Agent: `0xFC9eD9C21195177759Ff17cf8B89E16C8599401b` · Payee: `0x1d60F820e7A7466648C0CBCDBA1C037008D1581f`

| Step | Tx | Result |
|---|---|---|
| Fund agent with tUSD8 | [`0xda3f6624fa91343c…`](https://explorer-test.qday.info/tx/0xda3f6624fa91343c3d9e4734f7038222c32ea2d7c50773810c05a72258736c16) | Owner -> agent 4.8 tUSD8 |
| Fund agent with gas | [`0x6fd3b7bf12a97389…`](https://explorer-test.qday.info/tx/0x6fd3b7bf12a973890faa4904cb712fddb1b6215cc811e41b0c7ad22be93d795f) | Owner -> agent 0.10 tQDAY |
| Agent approves SpendGate | [`0x50c793a71bfc12a4…`](https://explorer-test.qday.info/tx/0x50c793a71bfc12a49691e875aa83a3e1775fea486c1f0e8aaf80afc2d4a37751) | Max tUSD8 allowance for escrow pulls |
| 1. ALLOW — clean payment | [`0x839b465cdfc43429…`](https://explorer-test.qday.info/tx/0x839b465cdfc434290eaa144804a7076da6e4c80804a94740a7e2cb9a2a03b3a5) | payment #1: ALLOW (OK) — 0.5 tUSD8, 3 evidence IDs, receipt 0xbf4c0bfcf07e4891a80d14b63664eaf889822e8050ea3aa8adc328e061cc0955 |
| 2. ALLOW — split purchase, first half | [`0x86b650a47949e30d…`](https://explorer-test.qday.info/tx/0x86b650a47949e30d60663890e1f3de91d7c9a2fe2ff63815dd6feddd86f26f85) | payment #2: ALLOW (OK) — 1.4 tUSD8, 3 evidence IDs, receipt 0xbeb953a6ba6ca44315eaeb999665dcace22d02ddebd857c948fd574e5f9ec383 |
| 3. BLOCK — split purchase, second half busts the cumulative cap | [`0x61e639c8f6b0f85d…`](https://explorer-test.qday.info/tx/0x61e639c8f6b0f85d3c2afb84a9e54c5adc12d85ea2cff50a1f0f50b571f5bf5f) | payment #3: BLOCK (OVER_PURCHASE_CAP) — 1.4 tUSD8, 3 evidence IDs, receipt 0x3ebea6d9139af8ff67c233c269def34168ac59c7a167f6f847885680151695a1 |
| 4. BLOCK — duplicate evidence IDs | [`0x1e8cd5c4bc939de1…`](https://explorer-test.qday.info/tx/0x1e8cd5c4bc939de165ec087440178210edd91718fc136de9d3222757e5de0cb0) | payment #4: BLOCK (DUPLICATE_EVIDENCE) — 0.75 tUSD8, 2 evidence IDs, receipt 0x917678b10b1157816697f48c9f6a72e2d411785c81c9526f9fe68bc244dd4b8e |
| 5a. REVIEW — above the owner-approval threshold | [`0x497e80ec8f89021c…`](https://explorer-test.qday.info/tx/0x497e80ec8f89021cd1f629f4d22ec03e81ef8bf463b04fe62206f07b2e66a7e1) | payment #5: REVIEW (OWNER_APPROVAL_REQUIRED) — 2 tUSD8, 3 evidence IDs, receipt 0x2b67db62d6038f2aff3c2c9b413da0232671ba9dc77d9d6f95c56427412a2664 |
| 5b. Owner approves -> ALLOW | [`0x2faae12f4618b72e…`](https://explorer-test.qday.info/tx/0x2faae12f4618b72e725fc5dab401cf88d981e2b4933e2c31aabcad8d38cf1192) | payment #5: ALLOW (OWNER_APPROVED) — 2.00 tUSD8 released to payee |
| 6a. REVIEW — only 1 evidence ID (minimum is 2) | [`0x8140b0da3b1fa14e…`](https://explorer-test.qday.info/tx/0x8140b0da3b1fa14e4d03d9130769e57e187e86e7be6073374aa98d5cb268525d) | payment #6: REVIEW (INSUFFICIENT_EVIDENCE) — 0.3 tUSD8, 1 evidence IDs, receipt 0x33e86cb37206f30261713e7f71be49a41c8c7234cee494fb18c225fb65097b18 |
| 6b. Agent adds evidence -> auto ALLOW | [`0xa34590f84ce349aa…`](https://explorer-test.qday.info/tx/0xa34590f84ce349aabfd5318924b2583d91108547795bdd905487f17495537077) | payment #6: ALLOW (OK) — 0.30 tUSD8 released to payee |

Payee received **4.2 tUSD8** across the ALLOW paths; escrow ended at **0.0 tUSD8**; every BLOCK refunded the agent in the same transaction.

Receipt chain head (lastReceiptHash): `0xc8491155f04863dd99f9f38af385396ca780c3cb6bbeee15d77a65fd86d7aace`
