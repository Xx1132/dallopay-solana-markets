# DalloPay Prediction Settlement Rail

Split a resolved YES/NO market between its winning wallets and give each participant a receipt they can check against Solana. A Solana Pay reference identifies each stake. Each payout transaction includes the exact transfers and a Memo committing to the same canonical settlement plan.

Built on December 6, 2026 during the [Solana Perps and Prediction Markets hackathon](https://hackathons.solana.com/hackathons/perps-and-prediction-markets) for the main track. This repository adds the binary market lifecycle, stake verification, pro-rata payout engine, organizer wallet signing, receipt verifier, dashboard and five market-specific MCP tools. It follows the TypeScript and API conventions of [DalloPay Solana Pay](https://github.com/Xx1132/dallopay-solana-pay) and [DalloPay MCP](https://github.com/Xx1132/dallopay-mcp).

## Try the dashboard

Use Node.js 22.13+ or Node.js 24. From the repository root:

```sh
npm ci
npm start
```

Open <http://127.0.0.1:3000>. The default is **SIMULATED**. Select **Load sample market**, choose YES, settle the pool, then re-hash the receipt. The two YES positions stake 4 and 2 tokens, and the NO position stakes 3. At a 2% fee on losing stakes, the two winners receive 5.96 and 2.98 tokens and the fee is 0.06. Each amount shown in the receipt is an integer in the token's smallest unit.

## Evidence

| Claim | Status | Reproduce or inspect |
| --- | --- | --- |
| Market lifecycle, payout math, rejection cases, MCP and HTTP | See latest CI run | [Rail checks](https://github.com/Xx1132/dallopay-solana-markets/actions/workflows/test.yml) · `npm run typecheck` and `npm test` |
| Finalized Devnet deposits, split payout and Memo | Not verified | [Devnet execution record](docs/devnet-receipt.json) · [Devnet proof runner](https://github.com/Xx1132/dallopay-solana-markets/actions/workflows/devnet.yml) |
| Mainnet payments | Not verified | Devnet genesis is checked before a live transaction. All demo assets are test funds. |

## Who controls the funds?

Bettors sign their own payments. The default Devnet API and MCP process hold no organizer signing key. The organizer wallet **does** control the pooled tokens and declares the outcome. It must approve each batch. Participants therefore trust the organizer's custody and result. The Memo proves which plan the organizer executed. There is no escrow program, independent oracle, or price feed adjudicating the result in this version.

Quotes close at their expiry or the market's deadline. The organizer can also finalize an outcome early. Resolution reconciles outstanding references before freezing the payout plan. A late or mismatched payment can still reach the SPL account. Its rejection removes it from the market calculation, and the organizer must reconcile that transfer separately.

## Run the live Devnet proof

The integration runner creates disposable test keypairs, requests Devnet SOL via `requestAirdrop`, pays for token accounts, places three signed bets, settles two winners and reads the finalized transactions back from RPC. A custom six-decimal SPL test mint can be used when Circle Devnet USDC is unavailable. The evidence records the actual mint and asset type.

```powershell
# Use a separate file for test wallets so the API never loads their keys.
$env:RAIL_ENV_FILE = '.env.devnet-wallets'
npm run devnet:fund -- --test-mint
npm run devnet:cycle
npm run devnet:verify
```

For Circle Devnet USDC, use a fresh wallet environment and run `npm run devnet:fund` without `--test-mint`. Fund the printed FUNDER public address with Devnet SOL and [Circle test USDC](https://faucet.circle.com/) when prompted, then repeat the funding command. The default mint is `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. [Circle contract addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses)

The runner writes public evidence under `docs/` only after the checks complete. It saves resumable market state under `data/`. To run the standalone verifier against a downloaded proof, use `npm run devnet:verify -- path/to/devnet-receipt.json`. It requires RPC access and no private keys.

## Connect an organizer wallet

Start in a separate terminal without the integration runner's environment. Copy `.env.example` to `.env` and set `SOLANA_MODE=devnet`, `SIGNER_MODE=external`, the public `POOL_WALLET`, the public `FEE_WALLET`, and a randomly generated `OPERATOR_TOKEN` of at least 24 characters. Start with `npm start`. Prepare the organizer's associated token account for the selected mint and fund its wallet with Devnet SOL for transaction fees and recipient account creation. Use a separate persistent `DATA_DIR` for each pool and cluster.

Select Devnet in the wallet before opening a Solana Pay link. A transfer request includes the mint and destination but does not select the wallet's cluster. The organizer can sign on the dashboard or save the pending settlement response and sign with a local Solana CLI keypair:

```sh
npm run wallet:sign -- --request pending.json --keypair secrets/pool.keypair.json --expect-hash <reviewed-plan-sha256> --out signed.json
```

POST the contents of `signed.json` to the same settlement endpoint using the operator token. Each batch gets a separate approval. Repeating a request resumes the stored batch. Transfers and the Memo are atomic within each batch. For a multi-batch market, a later batch can remain pending after earlier ones finalize.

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
