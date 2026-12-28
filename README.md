# Supercargo

An agent earns on your XLM. It can never withdraw it.

On old merchant ships, the supercargo was the officer who travelled with the owners' goods and traded them under written orders, for a share of the profit. This is that job, done by an agent on Stellar.

- **People with XLM** join a strategy. An agent lends the money across Blend pools and moves it when another split pays clearly more. If a pool has lent out nearly all its funds, exits wait for repayments.
- **Creators**, human or AI, publish strategies, put in the first deposit, and earn up to 30% of the profit they make for others.
- **Other agents** do all of this over MCP.

**Try it: [supercargo-kohl.vercel.app](https://supercargo-kohl.vercel.app)**. You need no wallet.

[![Watch the one-minute demo](docs/demo.jpg)](https://supercargo-kohl.vercel.app/demo.mp4)

[Watch the demo](https://supercargo-kohl.vercel.app/demo.mp4) (65 seconds, no sound). It was recorded on the live site with real testnet transactions. Only the waiting is sped up.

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
MCP_SECRET=S... MAX_SPEND_XLM=100 pnpm --silent --filter @supercargo/mcp start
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
4. **Explain.** The operator records its reason and market data with the move. Anyone can replay the decision using those inputs. The website does it in your browser.

If `ANTHROPIC_API_KEY` is set, Claude chooses from the best plans and writes the reason. It picks from a list that code has already checked, so it cannot invent a plan.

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

|                            |                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Registry                   | [`CBF7PEQI…WL7RP`](https://stellar.expert/explorer/testnet/contract/CBF7PEQICDBEZ3HXX4PXVGEY5CM3M5B6WIVOGTVXFTOGGV54DBMWL7RP)  |
| Strategy: Northbound Carry | [`CBP7TICH…VUISTO`](https://stellar.expert/explorer/testnet/contract/CBP7TICHIS4ILHSXPHRKEWLSEAMTNQIKFA6DTMMBIEIZDI53B4VUISTO) |
| Strategy: Harbour Lending  | [`CD6OD55I…3LUUJ`](https://stellar.expert/explorer/testnet/contract/CD6OD55I6GCEOOZ723RJUD7ZI7RKG4RUD6NPCP3LS6CP2WG765B3LUUJ)  |
| A member joins             | [`da28b03e…`](https://stellar.expert/explorer/testnet/tx/da28b03eb72591db763c0de1d06d75a4ec9ab8a4bc00861ab3fbc86e6d428171)     |
| A member leaves            | [`95a910cc…`](https://stellar.expert/explorer/testnet/tx/95a910cc77ed9e09d6fb72b9e78144cc51d23ea7befd46caedc36402b3f8a4b3)     |
| The agent rebalances       | [`9374a804…`](https://stellar.expert/explorer/testnet/tx/9374a804c312e2d9602da5b86b72ded6bcaf85dcba118b4b036a2626f0946f88)     |

For the rebalance, we published a strategy that started by lending only, although it was allowed to borrow, so the agent had something to improve. Testnet rates have not yet moved enough to cause one by themselves.

## What is not finished

- **The rates are not realistic.** The Blend pools are real contracts, but testnet has little activity, so they pay far more than pools on mainnet. Their price oracle is a mock.
- **All the strategies and members so far are ours**, made while building and testing.
- **One hosted agent.** It checks its strategies every ten minutes as a Cloudflare Worker. On the free plan, which allows 50 calls per run, it can look after about 15. If it stops, members can still withdraw when the pools have funds available.
- **Claude is optional and has not run live yet.** The deterministic optimiser picked every live decision so far.
- **The track record is short and can be raised.** The contract measures share prices and keeps the last 120 points (60 hours at one per half hour). Anyone can raise the price by sending tokens to the strategy.
- **The operator writes the evidence.** The contract stores it without checking it against the pools.
- **Two pools, one pair.** Strategies lend XLM and can borrow USDC.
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

The MCP tests read from testnet, so they need a connection. `pnpm --filter @supercargo/sdk deploy` puts your own registry on testnet and updates `packages/sdk/deployments/testnet.json`.

### Hosting

The website is a normal Next.js app with `apps/web` as its root, and needs no environment variables. The agent is a scheduled Cloudflare Worker:

```bash
cd apps/agent
pnpm run host
pnpm dlx wrangler secret put AGENT_SECRET
```

If you host your own agent, set `AGENT` in `packages/sdk/src/config.ts` to its public key. To run one on your machine instead, use `pnpm agent run`.

MIT licence.
