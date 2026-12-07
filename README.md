# DalloPay Prediction Settlement Rail

## Try the live demo

**[Open the settlement dashboard](https://dallopay-solana-markets.dallopay.chatgpt.site/)** · **[Audit the finalized Devnet receipt](https://dallopay-solana-markets.dallopay.chatgpt.site/#audit)**

After a YES/NO prediction market resolves, each participant needs to know what they were owed and what reached their wallet. Try both paths without an account, wallet or token.

| Mode | What you can do |
| --- | --- |
| Simulated Mode | Create a sample market, place YES and NO bets, choose an outcome, commit the plan, settle and verify the receipt. The simulation runs in your browser tab with the rail's integer payout engine. |
| Live Devnet Audit | Re-read three deposits and the split payout from Solana Devnet. Compare signatures, Memos and token balance changes with the published plan. The settlement finalized in slot `530108140`. |

The public Cloudflare Worker serves static files. The browser reads the four published signatures from the official Solana Devnet RPC, with OnFinality's public Devnet endpoint as a fallback. Each endpoint must return the Devnet genesis hash before its transactions are trusted. The organizer API and wallet signing tools run separately. The archived run used a six-decimal SPL test token and anchored its Memo in the payout transaction. Simulated Mode also demonstrates the separate pre-commit introduced on December 7.

To reproduce the public build, run `npm ci`, `npm run build:demo` and `node deploy/build-worker.mjs`. The Cloudflare Worker entry point is `dist/server/index.js`.

Built on December 6–7, 2026 during the [Solana Perps and Prediction Markets hackathon](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) for the main track. This repository adds the binary market lifecycle, stake verification, pro-rata payout engine, organizer wallet signing, receipt verifier, dashboard and five market-specific MCP tools. It follows the TypeScript and API conventions of [DalloPay Solana Pay](https://github.com/Xx1132/dallopay-solana-pay) and [DalloPay MCP](https://github.com/Xx1132/dallopay-mcp).

## Run the local operator dashboard

Use Node.js 22.13+ or Node.js 24. From the repository root:

```sh
npm ci
npm start
```

Open <http://127.0.0.1:3000>. The default is **SIMULATED**. Select **Load sample market**, choose YES, settle the pool, then re-hash the receipt. The two YES positions stake 4 and 2 tokens, and the NO position stakes 3. At a 2% fee on losing stakes, the two winners receive 5.96 and 2.98 tokens and the fee is 0.06. Each amount shown in the receipt is an integer in the token's smallest unit.

## Evidence

| Claim | Status | Reproduce or inspect |
| --- | --- | --- |
| Market lifecycle, wallet signing, payout math, rejection cases, MCP and HTTP | Original 51 regression tests plus the judge dashboard, read-only audit and plan pre-commit checks | [GitHub Actions on Ubuntu](https://github.com/Xx1132/dallopay-solana-markets/actions/workflows/test.yml) · `npm ci`, `npm run typecheck` and `npm test` |
| Finalized Devnet deposits, split payout and Memo | Verified · three deposits, two winners and a fee paid in one batch | [Public receipt](docs/devnet-receipt.json) · [Live run and independent read-back](https://github.com/Xx1132/dallopay-solana-markets/actions/runs/47651181813) |
| Circle-issued Devnet USDC execution | Not verified | This run used a custom six-decimal SPL test mint. The server also has a Circle Devnet USDC configuration. |
| Mainnet payments | Not verified | Devnet genesis is checked before a live transaction. All demo assets are test funds. |

### Finalized Devnet transactions

The demo used test mint [`F5jHY7JPoQEu7mR3mUu79nvTionBPBPurLb9NnX8YxJE`](https://explorer.solana.com/address/F5jHY7JPoQEu7mR3mUu79nvTionBPBPurLb9NnX8YxJE?cluster=devnet). The RPC airdrop was unavailable, so Pine Stake's faucet [sent 1 Devnet SOL](https://explorer.solana.com/tx/2oLspmdNrNJtksnZJzqTakGEsyGEfqKKG4otv6m9LoMfz9bhqb7pXaZ4wdQQoMHKz64ggduSVTWfbzwdvhQiLLzB?cluster=devnet) to a disposable wallet for accounts and transaction fees. The organizer selected YES. The pool held 4.50 tUSDC and all 4,500,000 base units are accounted for.

| Transaction | tUSDC | Signature on Solana Explorer |
| --- | ---: | --- |
| YES deposit | 2.00 | [`3P5FidfciYPKz8seUpDGGXbxr9zD9w3DU3RUtcwY3thwLdZrLwYD1GbeaYG7XdZSsWXuwMWAswvxmbKyUtEsBwwh`](https://explorer.solana.com/tx/3P5FidfciYPKz8seUpDGGXbxr9zD9w3DU3RUtcwY3thwLdZrLwYD1GbeaYG7XdZSsWXuwMWAswvxmbKyUtEsBwwh?cluster=devnet) |
| NO deposit | 1.50 | [`5S59thpr5CX5rHyP19aVQrgwAHVsnbzP6EXnXdps1eYinb38ovBra3KByxSGdSHdpXJQxHKGivBctyE78E3nuQg8`](https://explorer.solana.com/tx/5S59thpr5CX5rHyP19aVQrgwAHVsnbzP6EXnXdps1eYinb38ovBra3KByxSGdSHdpXJQxHKGivBctyE78E3nuQg8?cluster=devnet) |
| YES deposit | 1.00 | [`425QKhThi4j2Py1npyo7Ag16NCgYW6oPvU2skUoDB3iZza6vV2HJfKfhtkedLk4dQLf9jmgiEXqG8m9Rpab8BT7C`](https://explorer.solana.com/tx/425QKhThi4j2Py1npyo7Ag16NCgYW6oPvU2skUoDB3iZza6vV2HJfKfhtkedLk4dQLf9jmgiEXqG8m9Rpab8BT7C?cluster=devnet) |
| Split payout, fee and Memo | 2.98 + 1.49 + 0.03 | [`22KW3t7eM1zjx11hvpfq3ucqCKgjdoppfwVqek3889LzwHCFVin4WjAi7F88mdMSqzLyfzDDQAbm7wxzWc7pYYXH`](https://explorer.solana.com/tx/22KW3t7eM1zjx11hvpfq3ucqCKgjdoppfwVqek3889LzwHCFVin4WjAi7F88mdMSqzLyfzDDQAbm7wxzWc7pYYXH?cluster=devnet) |

Receipt `RC-20261206-21104731E07C6019` · finalized settlement slot `530108140`

```text
DPSR1 RC-20261206-21104731E07C6019 1/1 sha256:0d3d4dfa2beea7dd7b5ab30c59ee6d5cf7328c4b7c838e4ba72a0db535d80497
```

The independent read-back rechecked each signed deposit, recomputed the plan hash and payout amounts, and verified the Memo and token movements in the settlement transaction. [Funding transactions](docs/devnet-funding.json)

## Who controls the funds?

Bettors sign their own payments. The organizer controls the pool wallet and declares the outcome. In the default Devnet configuration the organizer signs outside the API and MCP processes. Custody, outcome selection, inclusion of bets and payments made outside the rail still depend on the organizer.

For a new settlement with payouts or refunds, the organizer first signs a separate Memo-only transaction containing `DPSR-PRE1 <receiptId> sha256:<plan hash>`. The hash covers the outcome, stakes, fee, recipients and exact amounts in every batch. The rail waits for this Memo to finalize before releasing a payout batch for signing. Each payout carries the same hash. The verifier recomputes the rules and checks the earlier slot, signer, per-wallet credits and pool debit in integer base units. A difference of one base unit fails the check.

An empty market has no funds to distribute and keeps its single Memo receipt. A historical receipt such as the December 6 example can pass the payout audit with a `legacy` pre-commit status. Previously issued legacy payout drafts retain their signed plan. To check any exported Devnet receipt, run `npm run devnet:verify -- path/to/receipt.json`. To include the deposits, pass the full evidence file.

Quotes close at their expiry or the market's deadline. The organizer can also finalize an outcome early. Resolution reconciles outstanding references before freezing the payout plan. A late or mismatched payment can still reach the SPL account. Its rejection removes it from the market calculation, and the organizer must reconcile that transfer separately.

## Run the live Devnet proof

The integration runner creates disposable test keypairs, requests Devnet SOL via `requestAirdrop`, pays for token accounts, places three signed bets, settles two winners and reads the finalized transactions back from RPC. A custom six-decimal SPL test mint can be used when Circle Devnet USDC is unavailable. The evidence records the actual mint and asset type.

```powershell
# Use a separate file for test wallets so the API never loads their keys.
$env:RAIL_ENV_FILE = '.env.devnet-wallets'
npm run devnet:fund -- --test-mint
npm run devnet:cycle
npm run devnet:verify -- run-evidence/devnet-receipt.json
```

For Circle Devnet USDC, use a fresh wallet environment and run `npm run devnet:fund` without `--test-mint`. Fund the printed FUNDER public address with Devnet SOL and [Circle test USDC](https://faucet.circle.com/) when prompted, then repeat the funding command. The default mint is `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. [Circle contract addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses)

The runner writes the local settlement proof under `run-evidence/` after the checks complete. It saves resumable market state under `data/`. To check the published proof in `docs/`, run `npm run devnet:verify`. To check another copy, pass its path. The standalone verifier requires RPC access and no private keys.

## Connect an organizer wallet

Start in a separate terminal without the integration runner's environment. Copy `.env.example` to `.env` and set `SOLANA_MODE=devnet`, `SIGNER_MODE=external`, the public `POOL_WALLET`, the public `FEE_WALLET`, and a randomly generated `OPERATOR_TOKEN` of at least 24 characters. Start with `npm start`. Prepare the organizer's associated token account for the selected mint and fund its wallet with Devnet SOL for transaction fees and recipient account creation. Use a separate persistent `DATA_DIR` for each pool and cluster.

Select Devnet in the wallet before opening a Solana Pay link. A transfer request includes the mint and destination but does not select the wallet's cluster. The organizer can sign on the dashboard or save the pending settlement response and sign with a local Solana CLI keypair:

```sh
npm run wallet:sign -- --request pending.json --keypair secrets/pool.keypair.json --expect-hash <reviewed-plan-sha256> --out signed.json
```

POST the contents of `signed.json` to the same settlement endpoint using the operator token. Signing request index 0 approves the Memo-only pre-commit for a funded settlement. Payout batches start at index 1 and each gets a separate approval. Repeating a request resumes the stored batch. If approval times out, the local signer can reconcile the original draft against an archival Devnet RPC or a previously captured trusted blockhash checkpoint. Transfers and the Memo are atomic within each batch. For a multi-batch market, a later batch can remain pending after earlier ones finalize.

## HTTP and MCP

| Endpoint | Purpose |
| --- | --- |
| `POST /api/markets` | Operator creates a market with `question` and an ISO `closesAt` or `closesInMinutes`. |
| `GET /api/markets`, `GET /api/markets/:id` | List markets or inspect their quotes, stakes and settlement timeline. |
| `POST /api/markets/:id/bet` | Send `wallet`, `side` and decimal-string `amount` to obtain a time-limited transfer request with a unique reference. |
| `POST /api/markets/:id/bet/:betId/verify` | Find a payment by reference, or supply a `signature` hint. Read `state` and `code`, including `amount_mismatch`, `payer_mismatch`, `duplicate_signature` and `quote_expired`. |
| `POST /api/markets/:id/resolve` | Operator declares `outcome` (YES or NO) and fixes the payouts. |
| `POST /api/markets/:id/settle` | Operator requests or resumes a payout. An external signer receives HTTP 202 with an unsigned batch. Submit `batchIndex` and `signedTransaction` to continue. |
| `GET /api/receipts/:id`, `GET /api/receipts/:id/verify` | Download the settlement document or recompute its hash and inspect all batches. |
| `POST /api/receipts/verify` | Verify a copy of the full receipt against this rail's cluster. |

Operator endpoints accept `x-operator-token`. Token amounts use six decimal places by default. The fee is rounded down on the losing pool. Winners receive their stake plus a pro-rata share of the remainder. Largest-remainder allocation conserves every base unit. If nobody backed the winning side, every stake is refunded with zero fee. If the fee wallet is the pool wallet, its fee stays in the pool.

The plan is encoded as UTF-8 JSON with sorted object keys and preserved array order. Each batch uses the Solana Memo program to record `DPSR1 <receiptId> <batch>/<count> sha256:<hex>`. The receipt stores the transaction signatures outside the hashed plan, avoiding a circular hash. The verifier checks the organizer signature, Memo and actual token movements.

Start the rail in one process. In an MCP client, launch `node --import tsx src/mcp.ts` with this repository as the working directory. Set `RAIL_URL=http://127.0.0.1:3000` and optionally supply `RAIL_OPERATOR_TOKEN` to enable operator actions. For a simulated MCP operator run, configure the same `OPERATOR_TOKEN` on the server. The transport is stdio.

| Tool | Result |
| --- | --- |
| `list_markets` | Status and confirmed pool totals |
| `create_bet_quote` | Transfer request, reference and expiry |
| `verify_bet_payment` | Confirmation or specific rejection reason |
| `resolve_and_settle_market` | Frozen plan, pending wallet approval or settled receipt |
| `verify_settlement_receipt` | Recomputed hash and per-batch transfer and Memo checks |
