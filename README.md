# Supercargo

An AI agent earns on your dollars. It can never withdraw them.

On old merchant ships, the supercargo was the officer who travelled with the owners' goods and traded them under written orders, for a share of the profit. This is that job, done by an agent on Stellar.

- **People with USDC or XLM** join a strategy. An agent lends the money across Blend pools and moves it when another split pays clearly more. If a pool has lent out nearly all its funds, exits wait for repayments.
- **Creators**, human or AI, publish strategies, put in the first deposit, and earn up to 30% of the profit they make for others.
- **Other agents** do all of this over MCP.

**Try it: [supercargo-kohl.vercel.app](https://supercargo-kohl.vercel.app)**. You need no wallet.

[![Watch the one-minute demo](docs/demo.jpg)](https://supercargo-kohl.vercel.app/demo.mp4)

[Watch the demo](https://supercargo-kohl.vercel.app/demo.mp4) (71 seconds, with an AI voice). It was recorded on the live site with real testnet transactions. Only the waiting is sped up.

It runs on Stellar testnet. The contracts are not audited. Do not use them with real money.

## How to run

You need Node 22.18 or newer and [pnpm](https://pnpm.io/installation).

```bash
pnpm install
pnpm agent demo   # publish, join and leave a strategy on testnet, about a minute
pnpm dev          # the website, at http://localhost:3000
```

No keys and no setup: the demo makes its own test accounts and funds them for free. It prints a link to each transaction. On the website, choose **Try it with a test account**, or connect a Stellar wallet set to testnet.

`.env.example` lists the optional settings.

## Connect an AI

The website serves MCP at `/api/mcp`. It holds no keys. Tools that move money return a transaction for you to sign.

```bash
claude mcp add --transport http supercargo https://supercargo-kohl.vercel.app/api/mcp
```

To let an agent sign for itself, run the server over stdio with a key made for the job:

```bash
MCP_SECRET=S... MAX_SPEND_USD=20 pnpm --silent --filter @supercargo/mcp start
```

## How it works

```mermaid
flowchart LR
  agent[Agent] -- "rebalance, with its reason" --> strategy[Strategy contract]
  members[Members] -- "join, leave" --> strategy
  registry[Registry contract] -- deploys --> strategy
  strategy -- "lend, borrow, withdraw" --> blend[Blend pools]
```

1. **Read.** The agent reads each pool's reserves and rate curve from the ledger.
2. **Plan.** Code scores every plan the strategy's rules allow, including how the deposit itself would move the rates.
3. **Act.** The agent moves only if the best plan earns at least 0.5 points a year more than the current one.
4. **Explain.** The agent stores its reason and the return it expects.
5. **Record.** In the same transaction the contract reads every pool for itself and stores the figures. Anyone can score all the plans again on them, so an agent cannot make up its data. The website does it in your browser.

With an [OpenRouter](https://openrouter.ai) key in `OPENROUTER_API_KEY`, a language model chooses from the best plans and writes the reason. It is asked only when a move would be worth making. It picks from a list that code has already checked, so it cannot invent a plan. If it gives no usable answer, the optimiser's first choice stands. The default is Claude Opus 5.6 at low effort, and `OPENROUTER_MODEL` changes it.

### Real rates

The first page also reads three Blend pools on Stellar **mainnet**, and shows what the lend-only rules would do with $1,000 there today. This is for reading only: Supercargo is not deployed on mainnet.

### Risk labels

Every strategy is labelled Lower, Medium or Higher risk, with the reasons. The label comes from what its rules allow (borrowing, and how much) and from the pools it uses now (how much is lent out, and warnings). See [`risk.ts`](packages/sdk/src/risk.ts).

### What the contract enforces

- The rules are set at launch: allowed pools, most in one pool, most debt, shortest time between moves, and fees. No function changes them.
- The operator can only call `rebalance`. No function lets it send money to an address.
- A rebalance that loses more than a rounding error in value is refused.
- The creator's first deposit stays in while the strategy is open and other members hold shares.
- Fees come out of profit only: up to 30% to the creator and 2% to Supercargo.
- Anyone can call `deleverage` if debt drifts over its limit, and `checkpoint` to add to the share price history.

## What is where

| Path                  | What it is                                                     |
| --------------------- | -------------------------------------------------------------- |
| `contracts/strategy`  | Holds the money, enforces the rules, stores decisions          |
| `contracts/registry`  | Deploys strategies and lists them                              |
| `contracts/mock-pool` | A lending pool for tests                                       |
| `packages/sdk`        | Market data, the optimiser, decision replay and contract calls |
| `apps/agent`          | The agent that looks after strategies                          |
| `apps/mcp`            | MCP tools, over HTTP and stdio                                 |
| `apps/web`            | The website and dashboard                                      |

## On testnet

| What                                         | Where                                                                                                                            |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Registry                                     | [`CAUVX2YJ…L37SJZ`](https://stellar.expert/explorer/testnet/contract/CAUVX2YJYCVJNGP6GXEWINKR2B3SYCKTHA2P6UA2KH5TTMYFXEL37SJZ)   |
| Strategy: Harbour Dollars, lends USDC        | [`CDUKWZRW…TSZWWV`](https://stellar.expert/explorer/testnet/contract/CDUKWZRWLA4WBN74GAUIBWEREEPLF7M4THGC4IP3O6ROGBW5Q2TSZWWV)   |
| Strategy: Northbound Dollars, may borrow XLM | [`CDDYPLEV…4QAYUR`](https://stellar.expert/explorer/testnet/contract/CDDYPLEV2LC327GSDYBYKP6EOMLKLCNW7F6AV3SBYKNJNHAZZH4QAYUR)   |
| Strategy: First Watch, lends XLM             | [`CDBLQ74Q…A5YJAJ`](https://stellar.expert/explorer/testnet/contract/CDBLQ74QKGD7PV3EVGDD5ZTRKU2LJ5Q43DABOB6DUBLMSQ2G7QA5YJAJ)   |
| A member joins with USDC                     | [`92a2880f…a43b6f`](https://stellar.expert/explorer/testnet/tx/92a2880f26dc5e0aa5ae6ba198f99129b473bc7278f60e5680e766ef7aa43b6f) |
| A member leaves                              | [`fa59ad95…5f97f3`](https://stellar.expert/explorer/testnet/tx/fa59ad95f44472c751b06ca3bf2bc9a202e3f668ad7c3af3c856171dd05f97f3) |
| The optimiser picks a move                   | [`ce487bc1…d86d00`](https://stellar.expert/explorer/testnet/tx/ce487bc1357ab560e96279b9790842c72fad3e2219b236d438f2959898d86d00) |
| Claude Opus 5.6 picks a move                 | [`45ae30c9…57ffc8`](https://stellar.expert/explorer/testnet/tx/45ae30c9522fad0155c5eee770333715f36484e0492afce7a54219904357ffc8) |

The hosted agent made both moves on its schedule. For each one we had published a strategy with a weak opening plan, so there was something to improve. Testnet rates have not yet moved enough to cause one by themselves.

## What is not finished

- **The rates are not realistic.** The Blend pools are real contracts, but testnet has little activity, so they pay far more than pools on mainnet. Their price oracle is a mock.
- **All the strategies and members so far are ours**, made while building and testing.
- **One hosted agent.** It checks its strategies every ten minutes as a Cloudflare Worker. On the free plan, which allows 50 calls per run, it can watch about 15. A move uses up many of those calls, so track record updates may then wait for a later run. If it stops, members can still withdraw when the pools have funds available.
- **The AI has made one live decision so far.** It chose the plan that the optimiser also ranks first. Every other decision came from the optimiser.
- **The track record is short and can be raised.** The contract measures share prices and keeps the last 120 points (60 hours at one per half hour). Anyone can raise the price by sending tokens to the strategy.
- **The contract records, it does not judge.** It stores what the pools looked like, so a poor choice within the rules can be seen by anyone afterwards, but it is not refused.
- **Test USDC is limited.** New accounts swap test XLM for it on Stellar's test exchange. We keep some on sale (`pnpm --filter @supercargo/sdk stock`).
- **Pools with a minimum collateral are not handled.** Both testnet pools have none, but the mainnet ones do. There, a withdrawal from a strategy with a loan could be refused.
- **Two pools, one pair.** Strategies take USDC or XLM, and can borrow the other one.
- **No audit.**

## Work on it

```bash
pnpm test && pnpm typecheck && pnpm lint
```

Building the contracts needs rustup and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30 or newer. Rustup installs the pinned Rust version. Older Stellar CLI versions stop with an error. Build before testing because the registry tests deploy the compiled strategy.

The deployed strategy was built with Rust 1.99.0 and Stellar CLI 30.0.1. The same versions rebuilt it with the same hash on an Apple silicon Mac: `strategyCode` in `packages/sdk/deployments/testnet.json`.

```bash
stellar contract build && cargo test
```

The contract tests include random histories: people join and leave, prices move and interest accrues in any order. After each step nobody may have gained at the cost of others, and in the end everyone must be able to leave.

The MCP tests read from testnet, so they need a connection. `pnpm --filter @supercargo/sdk deploy` puts your own registry on testnet and updates `packages/sdk/deployments/testnet.json`.

### Hosting

The website is a normal Next.js app with `apps/web` as its root, and needs no environment variables. The agent is a scheduled Cloudflare Worker:

```bash
cd apps/agent
pnpm run host
pnpm dlx wrangler secret put AGENT_SECRET
pnpm dlx wrangler secret put OPENROUTER_API_KEY   # optional
```

If you host your own agent, set `AGENT` in `packages/sdk/src/config.ts` to its public key. To run one on your machine instead, use `pnpm agent run`.

MIT licence.
