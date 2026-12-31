# Supercargo

Build a winning strategy without writing code. Publish it, let others join, and earn a share of the profit they make.

- **Creators** say what they want in a chat. An AI reads the live markets and drafts a strategy from four blocks: lending, exchange liquidity, arbitrage and borrowing. They change what they like, put in the first deposit and publish.
- **Everyone else** joins with USDC or XLM. An agent runs the strategy, and gives its reason in writing each time it changes the plan.
- **The contract** keeps the agent inside the creator's rules. It compares prices from several places before it puts money on an exchange, and no function lets the agent withdraw. That does not make every creator safe: see [what is not finished](#what-is-not-finished).
- **Other agents** do all of this over MCP.

On old merchant ships, the supercargo was the officer who travelled with the owners' goods and traded them under written orders, for a share of the profit. This is that job, done by an agent on Stellar.

**Try it: [supercargo-kohl.vercel.app](https://supercargo-kohl.vercel.app)**. You need no wallet.

[![Watch the one-minute demo](docs/demo.jpg)](https://supercargo-kohl.vercel.app/demo.mp4)

[Watch the demo](https://supercargo-kohl.vercel.app/demo.mp4) (73 seconds, with an AI voice). It was recorded on the live site with real testnet transactions. Only the waiting is sped up.

It runs on Stellar testnet. The contracts are not audited. Do not use them with real money.

## Who it is for

- **People who have an idea for a strategy but do not write contracts.** They describe it, publish it, and earn from the people who join.
- **People who hold USDC or XLM and want it to earn** without watching rates every day. They pick a strategy, can read every move and its reason, and can leave when they want, [with two exceptions](#what-is-not-finished).
- **Developers of AI agents** who need somewhere on Stellar to put money to work, under rules the agent cannot change.

Today it is for trying out on testnet, not for real money.

## How to run

You need Git, Node 22.18 or newer and [pnpm](https://pnpm.io/installation). `pnpm agent demo` is the one command that shows it working.

```bash
git clone https://github.com/onelove-dev/supercargo.git
cd supercargo
pnpm install
pnpm agent demo   # publish, join and leave a strategy on testnet, about a minute
pnpm dev          # the website, at http://localhost:3000
```

No keys and no setup: the demo makes its own test accounts and funds them for free. It prints a link to each transaction. On the website, choose **Try it with a test account**, or connect a Stellar wallet set to testnet.

No environment variables are needed. `.env.example` lists the optional ones and what each does.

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
  creator[Creator] -- "chat, then publish" --> registry[Registry contract]
  registry -- deploys --> strategy[Strategy contract]
  members[Members] -- "join, leave" --> strategy
  agent[Agent] -- "rebalance or arbitrage, with its reason" --> strategy
  strategy -- "lend, borrow, withdraw" --> blend[Blend pools]
  strategy -- "swap, add liquidity" --> exchanges[Aquarius and Soroswap]
  strategy -- "check the price" --> reflector[Reflector]
```

### Building a strategy

The chat sends the conversation and today's figures to a language model. The model answers with a recipe: how much may go into one pool, how much to borrow, how much to keep as liquidity, and whether to arbitrage. Code brings every number into the allowed range, works out the opening plan and shows it. The model never touches money: the creator signs, and the contract checks the rules again.

### Running it

1. **Read.** The agent reads the reserves and rate curves of the lending pools, the reserves of the exchanges, and the reference price.
2. **Plan.** Code scores every plan the strategy's rules allow, including how the deposit itself would move the rates.
3. **Act.** The agent moves only if the best plan earns at least 0.5 points a year more than the current one. A move into or out of exchange liquidity must also earn back its trading cost within a month.
4. **Explain.** The agent stores its reason and the return it expects.
5. **Record.** In the same transaction the contract reads every pool for itself and stores the figures. Anyone can score all the plans again on them, so an agent cannot make up its data. The website does it in your browser.

With an [OpenRouter](https://openrouter.ai) key in `OPENROUTER_API_KEY`, a language model chooses from the best plans and writes the reason. It is asked only when a move would be worth making. It picks from a list that code has already checked, so it cannot invent a plan. If it gives no usable answer, the optimiser's first choice stands. The default is Claude Opus 5.6 at low effort, and `OPENROUTER_MODEL` changes it.

### Checking the price before a trade

A pool's price can be pushed for one transaction, and one oracle can be wrong. So before the contract adds liquidity, three sources must agree within the limit the creator set (at most 8%):

- [Reflector](https://reflector.network), a price feed from outside Stellar, not older than 30 minutes
- the exchange it is about to use
- at least one other exchange pool. It can belong to the same exchange, with a different fee

If they do not, the transaction fails. On testnet this matters: on 29 December 2026 XLM cost 23%, 32% and 62% less in the three pools than outside, so no strategy could add liquidity, and none that must hold some could be published. A day earlier the two Aquarius pools agreed with it. That is why Fair Wind only lends at the moment. Its rules allow up to 60% in liquidity, once prices agree.

Arbitrage lives off such a difference, so it has a different test. The contract buys on one exchange and sells on the other in one transaction, and reverts unless it ends with at least the profit the agent asked for. The hosted agent uses at most 5% of a strategy, at most once in six hours. Gaps on testnet last because nobody trades there, and returns made from them would mean nothing.

### Real rates

The first page also reads three Blend pools on Stellar **mainnet**, and shows what the lend-only rules would do with $1,000 there today. This is for reading only: Supercargo is not deployed on mainnet.

### Risk labels

Every strategy is labelled Lower, Medium or Higher risk, with the reasons. The label comes from what its rules allow (borrowing, exchange liquidity, and how much) and from the pools it uses now (how much is lent out, and warnings). See [`risk.ts`](packages/sdk/src/risk.ts).

### What the contract enforces

- The rules are set at launch: allowed pools and exchanges, most in one pool, most debt, least and most liquidity, largest price difference, shortest time between moves, and fees. No function changes them.
- The operator can only call `rebalance` and `arbitrage`. No function lets it send money to an address.
- A rebalance that loses more than a rounding error in value is refused. If it trades, it may also lose up to the allowed price difference on the part it trades.
- What moves that trade lose is added up. Once the sum reaches 1% of the value, such moves are refused until the allowance refills, which takes a day. At 10% over the life of the strategy they are refused for good. Moves that only lend, and leaving, still work. Strategies published from 29 December 2026 have this, [older ones do not](#what-is-not-finished).
- A new operator takes over 24 hours after the creator names one, so members can leave first. The website shows it meanwhile. This is new in the same version.
- An arbitrage that does not end with a profit is refused.
- Liquidity is valued at the reference price, so nobody can join or leave at a better price by pushing a pool.
- The creator's first deposit stays in while the strategy is open and other members hold shares. A creator who is the only member can take it out, and the strategy stays open.
- Fees come out of profit only: up to 30% to the creator and 2% to Supercargo.
- Anyone can call `deleverage` if debt drifts over its limit, and `checkpoint` to add to the share price history.

## What is where

| Path                  | What it is                                                     |
| --------------------- | -------------------------------------------------------------- |
| `contracts/strategy`  | Holds the money, enforces the rules, stores decisions          |
| `contracts/registry`  | Deploys strategies and lists them                              |
| `contracts/mock-pool` | Lending pools, exchanges and a price feed for tests            |
| `packages/sdk`        | Market data, the optimiser, decision replay and contract calls |
| `apps/agent`          | The agent that runs strategies, and the AI behind the chat     |
| `apps/mcp`            | MCP tools, over HTTP and stdio                                 |
| `apps/web`            | The website and dashboard                                      |

## On testnet

| What                                             | Where                                                                                                                            |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Registry                                         | [`CBC6WQXU…HPQQEY`](https://stellar.expert/explorer/testnet/contract/CBC6WQXUU5JXZ3HLDCRPFUUEZSNUTPKYUUOPDT4DRHT4NJXMZNHPQQEY)   |
| Strategy: Harbour Dollars, lends USDC            | [`CCU3UMPZ…UZVH73`](https://stellar.expert/explorer/testnet/contract/CCU3UMPZ3ZXSHL6UJGUUQNFUQXYYNKAA7Z2OEI37UQX5WWEN4NUZVH73)   |
| Strategy: Fair Wind, may earn trading fees       | [`CCA7NM6Z…IO53UI`](https://stellar.expert/explorer/testnet/contract/CCA7NM6ZPEF726OJYKPCI6WTMJXKPOK3Z7EUU2BB7DFUX64UCUIO53UI)   |
| Strategy: Trade Wind, lends and arbitrages       | [`CCDPD6RR…N5KDM2`](https://stellar.expert/explorer/testnet/contract/CCDPD6RRTUUY6QMJAGYMGO5Z47O77FTUW3SMH5P3UKFCYDLJQQN5KDM2)   |
| Strategy: Northbound Dollars, may borrow XLM     | [`CDN4C375…YACOVQ`](https://stellar.expert/explorer/testnet/contract/CDN4C375H4SUB4GFKUKWQDZAMOXLBFCRTSHUP5JGKNFGQAWKAZYACOVQ)   |
| Strategy: First Watch, lends XLM                 | [`CA6E2NW7…GZWKSH`](https://stellar.expert/explorer/testnet/contract/CA6E2NW7YEVBN6KRNBR4DQRTEFYKHK5SOE7CXFETMON5NF4UBVGZWKSH)   |
| Publish with Aquarius liquidity                  | [`6d846fcb…2dc725`](https://stellar.expert/explorer/testnet/tx/6d846fcb39ef23494de7be79aeaab76a8a153e8c3f2ce9f499ebd793ed2dc725) |
| A member joins, and part becomes liquidity       | [`f43c9d7b…8bde1f`](https://stellar.expert/explorer/testnet/tx/f43c9d7b8f7cd4993a5fc8f6fba6057a1073f8ffa9ba0a13c4486e6aed8bde1f) |
| The member leaves in full                        | [`dcae253b…f81002`](https://stellar.expert/explorer/testnet/tx/dcae253b1604d33d0c16661233885514bedc74fc95e77313a8c2b10cc3f81002) |
| The agent buys on Soroswap and sells on Aquarius | [`10edfad5…aef65f`](https://stellar.expert/explorer/testnet/tx/10edfad5340507f1db7275b69eca4a834d66b0ce3abc68c20f3e0ecbe6aef65f) |
| Claude Opus 5.6 picks a move                     | [`e7ddfa00…00efc9`](https://stellar.expert/explorer/testnet/tx/e7ddfa00d8b8c9fcf10ecf0189c3244d792ba214c83144c6b8bfafc3ba00efc9) |
| The hosted agent picks a move with less debt     | [`adc6c827…14b73e`](https://stellar.expert/explorer/testnet/tx/adc6c827f53bbfd8664dfa3811592b0eb4953fe9ef19e511938525d99d14b73e) |

## What is not finished

- **The rates are not realistic.** Blend, Aquarius, Soroswap and Reflector are the real contracts, but testnet has little activity. Pools pay far more than on mainnet, and prices drift apart. The oracle that Blend's testnet pools use is a mock with a wrong XLM price. Blend sizes loans by it, so the contract uses it for loans too, and when a member leaves a loan that lost money. It is never used to trade. Dollar totals and the MCP spending limit use Reflector, and fall back to the mock only if Reflector has no price.
- **Strategies published before 29 December 2026 have no loss limits.** The code of a strategy cannot be changed once it is published, and of those listed above only Fair Wind has the limits. In an older one that may hold exchange liquidity, such as Second Mate, a dishonest creator can still drain the money. The creator can make any key the operator, at once. That key can push a pool's price inside the allowed difference, rebalance, push it back and repeat. Join one only if you trust its creator. The website says on each strategy's page which kind it is. Strategies that only lend, or only trade price gaps, are not exposed to this.
- **The loss limits have not refused a real trade yet.** Tests with mock exchanges cover them. On testnet we checked that new strategies report them, that a newly named operator cannot act early, and that the change can be called off.
- **The loss limits make a drain small, not impossible.** With mock exchanges, a strategy of 10,000 XLM and an attack every ten minutes for 16 hours, members kept 34% without the limits and at least 98% with them. What is left:
  - A dishonest operator can still take about 1% a day, up to 2% in the first 24 hours, and about 10% in all.
  - The delay does not help if the creator's own key is the operator from the start. The website says so on the strategy's page.
  - An outsider who pushes a pool just before an honest agent moves can also gain. That counts against the same limits.
  - Honest moves cost something too. In the same tests, moving 60% into or out of liquidity cost about 0.5% of the value, because it is large for the pool. So such a strategy can make about two of these moves a day, and after about 20 it stops trading for good. Smaller moves cost less. Members would then have to leave and join a new one.
  - Only what trades cost is counted. Falling prices, loan interest and a failing pool are not.
- **An operator whose key was stolen stays for a day.** The delay on a new operator applies to the creator's own repairs as well. The loss limits still hold in that time.
- **Two cases can stop a member leaving in full.** If a loan has lost money and the price from Blend's oracle is missing or over an hour old, nobody can leave that strategy until it updates. If others hold less than about 0.1 of a token between them, the last large holder has to leave a similar amount behind.
- **Income from trading fees is an estimate.** It comes from Aquarius's own statistics, because contracts do not record how much was traded. The agent writes down what it assumed, but the contract cannot check it. For Soroswap we have no figure, so we count zero.
- **Liquidity can lose against holding.** Half of it becomes the other asset. The expected return does not include that, and the risk reasons say so.
- **No outside users that we know of.** We made the strategies and members while building and testing. "Demo Carry" is what `pnpm agent demo` publishes, so each one comes from somebody who ran the code.
- **One hosted agent.** It checks its strategies every ten minutes as a Cloudflare Worker. On the free plan, which allows 50 calls per run, it looks at six strategies per run, in turn, and makes at most one move. With more than six, each one waits longer for its turn. If it stops, members can still withdraw when the pools have funds available.
- **The AI has made four live decisions so far**, as of 31 December 2026. The first two were on strategies that we had given a weak opening plan, one of them on the [previous version](https://stellar.expert/explorer/testnet/tx/45ae30c9522fad0155c5eee770333715f36484e0492afce7a54219904357ffc8) of the contracts. The other two the hosted agent made by itself on Northbound Dollars, after rates had changed. In [one](https://stellar.expert/explorer/testnet/tx/adc6c827f53bbfd8664dfa3811592b0eb4953fe9ef19e511938525d99d14b73e) the AI passed over the plan with the highest return, and took the fourth of 153, with less debt. It gave its reason on chain. Forty minutes later it [raised the debt](https://stellar.expert/explorer/testnet/tx/9f357379d3f13909af18d007c9d6523b5c0715378bcd42c87a93d3faa33bc23c) to the level it had passed over. In the other three it chose the plan that the optimiser also ranks first. Every other decision came from the optimiser.
- **The track record is short and can be raised.** The contract measures share prices and keeps the last 120 points (60 hours at one per half hour). Anyone can raise the price by sending tokens to the strategy.
- **Who picked a plan is the operator's own word.** The name of the AI model is stored with each decision, but nothing on chain proves that the model made it. Arbitrage trades store their amounts and profit, and no reason.
- **The contract records, it does not judge.** It stores what the pools looked like, so a poor choice within the rules can be seen by anyone afterwards, but it is not refused.
- **Test USDC is limited.** New accounts swap test XLM for it on Stellar's test exchange. We keep some on sale (`pnpm --filter @supercargo/sdk stock`).
- **Pools with a minimum collateral are not handled.** Both testnet pools have none, but the mainnet ones do. There, a withdrawal from a strategy with a loan could be refused.
- **One pair.** Strategies take USDC or XLM, and trade or borrow the other one, in two lending pools and three exchange pools.
- **The chat has a daily limit** of 100 answers for everyone together, because each one costs us money. After that, people start from a template.
- **No loan together with liquidity.** A plan has one or the other.
- **No audit.**

## Work on it

```bash
pnpm test && pnpm typecheck && pnpm lint
```

Building the contracts needs rustup and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30 or newer. Rustup installs the pinned Rust version. Older Stellar CLI versions stop with an error. Build before testing because the registry tests deploy the compiled strategy.

New strategies use the code from commit `8d2d4e6`, built with Rust 1.99.0 and Stellar CLI 30.0.1 on an Apple silicon Mac. Its hash is `strategyCode` in `packages/sdk/deployments/testnet.json`. Older strategies use the code from commit `176d203`, whose hash is `92c25335…0e63`.

```bash
stellar contract build && cargo test
```

The contract tests include random histories for strategies that lend and borrow: people join and leave, prices move and interest accrues in any order. After each step nobody may have gained at the cost of others, and in the end everyone must be able to leave. Others play a dishonest operator who tries to drain a strategy, for a day and for two months.

The MCP tests read from testnet, so they need a connection. `pnpm --filter @supercargo/sdk run deploy` puts your own registry on testnet and updates `packages/sdk/deployments/testnet.json`. After changing the strategy contract, `pnpm --filter @supercargo/sdk run upgrade` makes that registry use the new code for strategies published from then on.

### Hosting

The website is a normal Next.js app with `apps/web` as its root, and works without environment variables. The agent is a scheduled Cloudflare Worker:

```bash
cd apps/agent
pnpm run host
pnpm dlx wrangler secret put AGENT_SECRET
pnpm dlx wrangler secret put OPENROUTER_API_KEY   # optional, and needed for the chat
```

The same Worker answers the chat. Make your own store with `wrangler kv namespace create USAGE`, and set its id and your site's address in `wrangler.jsonc`. Point the website at it with `NEXT_PUBLIC_BUILDER_URL`.

If you host your own agent, set `AGENT` in `packages/sdk/src/config.ts` to its public key. To run one on your machine instead, use `pnpm agent run`.

MIT licence.
