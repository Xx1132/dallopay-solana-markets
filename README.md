# DalloPay · 부산 AI 에이전트 안전 결제 레일

**라이브 데모: https://dallopay-solana-markets.nanna5934.workers.dev/** (설치·지갑·토큰 불필요 · 한국어/English 전환)

> **부산 BIFC 금융중심지의 B2B 정산** — 인보이스를 Devnet USDC로 받고, 체인에서 직접 검증한 뒤에만 영수증을 발급합니다.
> **해운대 관광 가맹점의 원화 결제** — 카페 4,500원 가격 그대로 Solana Pay 요청을 만들고, base unit 하나까지 맞춰 받습니다.
> **AI 에이전트를 위한 안전 결제 레일** — 리플레이, 이중 결제, 금액 부족, Memo 변조를 규칙으로 자동 거절합니다.

**[대한민국 금융규제 샌드박스 컨설팅 완료(#1182)](docs/REGULATORY.md)** (핀테크랩 방문 대면 컨설팅, 혁신금융서비스 지정이 아닌 사전 컨설팅) · **운영 서비스 [dallopay.com](https://dallopay.com) 공개 API(`/api/v1`) 실시간 카탈로그 연동** — 라이브 데모 맨 위 배지가 페이지를 열 때마다 `https://dallopay.com/api/v1/networks`의 응답(네트워크·자산 수, 확인 시각)을 Worker를 거쳐 읽어 보여 줍니다.

### 10초 터미널 자가 검증

설치·지갑·키 없이 Node 18+만 있으면 됩니다. 심사위원 PC가 Solana Devnet에서 정산 거래 4건을 직접 읽고, `DPSR1` Memo의 SHA-256을 공개 영수증에서 재계산해 대조하며, `DPAY1` Memo 해시 규칙을 다시 계산합니다.

```sh
curl -s https://raw.githubusercontent.com/Xx1132/dallopay-solana-markets/main/scripts/verify.mjs | node --input-type=module -
```

```text
1) Published receipt → plan SHA-256
  ✓ Recomputed sha256(canonical plan) = pinned hash
2) Finalized Devnet transactions
  ✓ RPC genesis hash is Solana Devnet
  ✓ deposit    bet 2D090C    3P5FidfciY…   (×3)
  ✓ settlement payout + fee  22KW3t7eM1…   Memo "DPSR1 RC-20261206-21104731E07C6019 1/1 sha256:0d3d4d…"
3) DPAY1 checkout Memo hash
  ✓ Sample invoice → DPAY1 Memo recomputed
  ✓ Changing 4,500 → 4,501 KRW breaks the hash (memo_hash_mismatch)
PASS · all checks passed in 0.6s
```

읽기 전용입니다(`getGenesisHash`·`getTransaction`만 호출, 공식 Devnet RPC → Tatum 순서, 각 노드의 genesis hash 확인). `DPAY1` 항목은 공개 샘플 인보이스의 해시 재계산이고, **Devnet에 기록된 DPAY1 결제는 아직 없습니다.** 직접 결제한 거래는 `node scripts/verify.mjs --dpay1 <서명> --invoice <인보이스 JSON 파일 또는 URL>`로 같은 규칙(Memo 해시·reference·가맹점·금액)을 검증합니다. 검증 규칙은 `test/verify-script.test.ts`가 레일 코드와 같게 고정합니다.

[![라이브 데모 첫 화면: 히어로, 핵심 지표 4칸, 부산 원클릭 결제 테스트 버튼](docs/screenshots/hero-ko.jpg)](https://dallopay-solana-markets.nanna5934.workers.dev/)

| Devnet 실결제 검증 | 공격 자동 차단 | 토큰 프로그램 | Memo 해시 검증 |
| --- | --- | --- | --- |
| **2건** (승인 1 · 거절 1, RPC에서 다시 읽음) | **4종** (리플레이 · 이중 결제 · 금액 · Memo) | **SPL Token · Token-2022** | **1초 미만** (브라우저 실측 약 1 ms) |

## 한국어 요약 · 부산 BIFC 데모데이 1분 실행 가이드

**부산 블록체인 해커톤 2026 · Solana Venture Track.** 달로페이는 부산 로컬 가맹점과 B2B 거래처가 원화·달러 가격 그대로 **Solana Devnet USDC**로 결제받고, 결제를 **온체인에서 직접 검증한 뒤에만** 영수증을 발급하는 정산 레일입니다. 결제마다 Solana Pay `reference`가 붙고, Memo에는 인보이스의 SHA-256 해시가 기록됩니다. 중복 결제, 금액 불일치, Memo 변조는 자동으로 거절됩니다.

**1분 데모** — [라이브 데모](https://dallopay-solana-markets.nanna5934.workers.dev/)의 네 탭

1. **★ 부산 원클릭 결제 테스트**(히어로 버튼) 또는 탭 **① 원클릭 부산 결제**의 **[해운대 카페 4,500원]**을 누릅니다. 약 2초 안에 다음 5단계가 끝납니다.
   견적(4,500원 → 3.214286 USDC) → Solana Pay 요청(reference·Memo) → 지갑 결제(시뮬레이션) → 8개 항목 검증 → 영수증 발급(SHA-256). 오른쪽 **자동 검증 로그**에서 같은 주문에 대한 공격 4건이 자동으로 거절됩니다. **[B2B 인보이스 $120]**도 같은 흐름입니다(USD → USDC 1:1). 프리셋 버튼 아래 3단계 카드가 **외국인 고객 USDC 결제 → 환율 락(1 USDC = 1,400원을 인보이스 해시에 고정, base unit 대조) → 부산 가맹점 원화 기준 영수증**을 결제 진행에 맞춰 채웁니다. 가맹점이 받는 것은 USDC이고, 영수증은 원화(또는 달러) 주문 금액을 기준으로 남깁니다.
2. 탭 **② 4종 공격 차단**에서 공격을 하나씩 또는 **[4종 모두 실행]**으로 보냅니다.
   `duplicate_signature`(같은 서명 재제출) · `already_paid`(두 번째 송금) · `amount_mismatch`(1 base unit 부족) · `memo_hash_mismatch`(인보이스 금액을 바꾼 Memo)
3. 탭 **③ Devnet 온체인 재검증**에서 **[Devnet RPC로 재검증]**을 누릅니다. 브라우저가 Solana Devnet RPC에서 genesis hash를 확인한 뒤 `getSignaturesForAddress(reference)` → `getTransaction(finalized)`로 실제 거래를 다시 읽습니다. 0.10 USDC 정상 결제는 **승인**되고, 0.05 USDC 부족 결제는 **`amount_mismatch` 거절**됩니다. 두 거래 모두 Solana Explorer 링크가 있습니다.
4. 탭 **④ 10초 자가 검증**의 명령을 복사해 직접 실행합니다(이 페이지를 믿지 않아도 되는 확인).

```sh
curl -s https://raw.githubusercontent.com/Xx1132/dallopay-solana-markets/main/scripts/verify.mjs | node --input-type=module -   # PASS · all checks passed
curl -sI https://dallopay-solana-markets.nanna5934.workers.dev/ | head -n 1   # HTTP/1.1 200 OK
curl -s https://api.devnet.solana.com -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":["Jij1o6YKqcPyc7Q2SvAw5ZT8GiybQed3joFLwzaGLJzTJwcqUAnXsFr5HckxJevGTwgzEeeoxC9EukGR4C9FAVZ",{"encoding":"jsonParsed","maxSupportedTransactionVersion":0,"commitment":"finalized"}]}' | grep -o 'DalloPay:DP-20261130-2625\|"err":null'
npm ci && npm test            # pass 84 · fail 0
npm run devnet:verify         # "verified": true
```

| ① 원클릭 결제 · 영수증 · 자동 검증 로그 | ② 4종 공격 차단 |
| --- | --- |
| ![원클릭 결제 결과](docs/screenshots/checkout-ko.jpg) | ![공격 4종 차단](docs/screenshots/attacks-ko.jpg) |
| **③ 실제 Devnet 재검증 (Explorer 링크)** | **④ 10초 자가 검증** |
| ![Devnet 재검증](docs/screenshots/devnet-ko.jpg) | ![자가 검증 명령](docs/screenshots/verify-ko.jpg) |
| **English** | **Mobile (390 px)** |
| ![English hero](docs/screenshots/hero-en.jpg) | ![모바일 첫 화면](docs/screenshots/mobile-ko.jpg) |

스크린샷은 2026-12-08 재배포 직후 라이브 URL에서 헤드리스 Edge로 찍었습니다. 화면은 [dallopay.com](https://dallopay.com)과 같은 다크 배경·블록 질감(안개·그레인·가는 선)과 DalloPay Sans(Pretendard 서브셋, OFL, `public/fonts/LICENSE.txt`)를 씁니다.

| 검증 항목 (`src/merchant-checkout.ts`) | 거절 코드 |
| --- | --- |
| 이미 정산에 쓰인 서명인가 | `duplicate_signature` |
| 트랜잭션이 성공했는가 (`meta.err = null`) | `transaction_failed` |
| Solana Pay `reference`가 읽기 전용 계정으로 들어 있는가 | `reference_mismatch` |
| SPL Token 또는 **Token-2022** 전송의 수취 토큰 계정 소유자가 가맹점인가 | `no_transfer_found`, `recipient_mismatch` |
| USDC 민트(`4zMMC9…DncDU`)인가 | `mint_mismatch` |
| base unit 단위까지 금액이 정확한가 | `amount_mismatch` |
| Memo `DPAY1 <주문번호> sha256:<인보이스 해시>`가 재계산한 해시와 일치하는가 | `memo_missing`, `memo_hash_mismatch` |
| 이미 결제 완료된 주문인가 (두 번째 송금은 환불 대상) | `already_paid` |

**정직한 표기**

- 프리셋 결제는 브라우저 안의 시뮬레이션입니다. 실제 자금이 움직이지 않고 시뮬레이션 서명에는 Explorer 링크를 만들지 않습니다. 검증 함수는 실제 Devnet 재검증과 같은 함수입니다.
- 원화 환산은 **고정 데모 환율 1 USDC = 1,400원**이며 실시간 시세가 아닙니다. 가맹점명은 가상입니다.
- 실제 체인 증거는 DalloPay Solana Pay에서 2026-11-30에 실행한 Devnet USDC 거래 2건입니다([증거 기록](https://github.com/Xx1132/dallopay-solana-pay/blob/main/docs/DEMO_EVIDENCE.md)). 원본 RPC 응답은 `test/fixtures/`에 고정해 회귀 테스트로 검증합니다.
- 요청 정보의 “이 reference를 Devnet에서 조회” 버튼은 실제 Devnet 지갑으로 Solana Pay 링크를 결제한 경우 같은 규칙으로 검증합니다. 데모 준비 중 실제 지갑으로 이 경로를 결제해 보지는 않았습니다.
- 모든 자산은 Devnet 테스트 자금이며 메인넷 결제는 검증하지 않았습니다. 별도 Anchor 프로그램 없이 SPL Token/Token-2022 전송과 Memo 프로그램만 사용합니다.

**로컬에서 확인**

```sh
npm ci
npm run typecheck
npm test                      # 원클릭 정산·실제 Devnet 거래 fixture 테스트 포함
npm run build:demo && node deploy/build-worker.mjs   # 심사용 정적 사이트 빌드 (dist/server/index.js)
```

## Try the live demo

The page opens on the Busan merchant demo (tabs ① one-click payment, ② four attacks blocked, ③ Devnet on-chain re-check, ④ 10-second self-check; switch to English with the EN toggle or `?lang=en`). The prediction market rail sits below it.

**[Open the settlement dashboard](https://dallopay-solana-markets.nanna5934.workers.dev/)** · **[Audit the finalized Devnet receipt](https://dallopay-solana-markets.nanna5934.workers.dev/#audit)**

After a YES/NO prediction market resolves, each participant needs to know what they were owed and what reached their wallet. Try both paths without an account, wallet or token.

| Mode | What you can do |
| --- | --- |
| Simulation (prediction market section, `#simulation`) | Create a sample market, place YES and NO bets, choose an outcome, commit the plan, settle and verify the receipt. The simulation runs in your browser tab with the rail's integer payout engine. |
| Devnet receipt audit (`#audit`) | Re-read three deposits and the split payout from Solana Devnet. Compare signatures, Memos and token balance changes with the published plan. The settlement finalized in slot `530108140`. |

The public Cloudflare Worker serves static files. The browser reads the four published signatures from the official Solana Devnet RPC, with Tatum's public Devnet endpoint as a fallback. Each endpoint must return the Devnet genesis hash before its transactions are trusted. The organizer API and wallet signing tools run separately. The archived run used a six-decimal SPL test token and anchored its Memo in the payout transaction. Simulated Mode also demonstrates the separate pre-commit introduced on December 7.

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
| Busan one-click merchant checkout (KRW/USD → Devnet USDC), Memo invoice-hash check and automatic rejection of replays, second payments, amount and Memo mismatches | 8 tests, including the real accepted 0.10 USDC and rejected 0.05 USDC Devnet transactions as RPC fixtures | `test/merchant-checkout.test.ts` · live page: **실제 Devnet 결제 2건 재검증** |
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
