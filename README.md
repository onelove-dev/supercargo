# Supercargo

Hi, and thanks for having a look. Supercargo lets you build an investment strategy by describing it, with no code. You publish it, other people can join, and you earn a share of the profit they make.

You say what you want in a chat. An AI looks at the live markets on Stellar and drafts a strategy for you. You change what you like, put in the first deposit and publish. From then on an agent looks after it, inside rules that you set and that a contract enforces.

The name comes from old merchant ships. The supercargo was the officer who travelled with the owners' goods and traded them under written orders, for a share of the profit. Here an agent does that job, on Stellar.

**Try it: [supercargo-kohl.vercel.app](https://supercargo-kohl.vercel.app).** You do not need a wallet.

[![Watch the one-minute demo](docs/demo.jpg)](https://supercargo-kohl.vercel.app/demo.mp4)

[Watch the demo](https://supercargo-kohl.vercel.app/demo.mp4) (73 seconds, with an AI voice). We recorded it on the live site on 28 December 2026, with real testnet transactions, and only sped up the waiting. Exchange prices on testnet have moved a lot since then, so some numbers you see on the site will look different.

## What it is, and what it is not

Please read this part before anything else, so that nothing here gives you the wrong idea.

| It is                                                                                   | It is not                                                                                                  |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A working product on Stellar **testnet**. You can publish, join and leave right now.    | On mainnet. Everything here is test money, so please do not send real money to it.                         |
| Contracts with a lot of tests.                                                          | Audited. Nobody outside the project has reviewed them for security.                                        |
| An agent that **cannot withdraw** your money. No function lets it send money to anyone. | A promise that you cannot lose. An agent can still make bad moves inside the rules, and pools can fail.    |
| Real Blend, Aquarius, Soroswap and Reflector contracts.                                 | Real returns. Testnet pools pay far more than real ones, so please do not read the rates as a forecast.    |
| An AI that drafts strategies and picks between plans that code has already checked.     | An AI with a free hand. It cannot invent a plan, go outside the rules or sign for you.                     |
| Open for anybody to join.                                                               | Used by the public yet. We made nearly all the strategies and members you see, while building and testing. |

If one of these matters to you, the full story is in [what is not finished](#what-is-not-finished).

## Who it is for

- **You have an idea for a strategy, but you do not write contracts.** Describe it, publish it, and earn when the people who join you profit.
- **You hold USDC or XLM and want it to earn,** without watching rates every day. Pick a strategy, read the reason for every change of plan, and leave when you want. [Sometimes you may have to wait](#leaving-can-take-time).
- **You build AI agents** and need somewhere on Stellar to put money to work, under rules the agent cannot change.

## How to run

You need Git, Node 22.18 or newer and [pnpm](https://pnpm.io/installation). If you run only one thing, make it `pnpm agent demo`.

```bash
git clone https://github.com/onelove-dev/supercargo.git
cd supercargo
pnpm install
pnpm agent demo   # publish, join and leave a strategy on testnet, about a minute
pnpm dev          # the website, at http://localhost:3000
```

You do not need any keys or environment variables. The demo makes its own test accounts, funds them for free, and prints a link to each transaction so that you can check it. It leaves a strategy called "Demo Carry" behind, which the website lists under "Test runs".

On the website, choose **Try it with a test account**, or connect a Stellar wallet set to testnet. If you want to change something, `.env.example` lists the optional settings and says what each one does.

## Connect an AI

You can also point an AI assistant at Supercargo and ask in plain words. The website serves MCP at `/api/mcp`:

```bash
claude mcp add --transport http supercargo https://supercargo-kohl.vercel.app/api/mcp
```

This server holds no keys. When a tool would move money, it gives you a transaction, and nothing happens until you sign it. A strategy that you publish this way is looked after by our hosted agent, unless you name another account.

If you want an agent to sign for itself, run the server on your own machine, with a key you made just for that:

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

There are four blocks to build from: lending, exchange liquidity, price gaps (arbitrage) and borrowing.

When you chat, a language model gets your conversation and today's figures. It answers with a recipe: the most that may go into one pool, how much to borrow, how much to keep as exchange liquidity, and whether to trade price gaps. Then ordinary code takes over. It brings every number into the allowed range, works out the opening plan and shows it to you. The model never touches money. You sign, and the contract checks the rules again.

### Running it

This is what the agent does each time it looks at a strategy:

1. **It reads.** It gets the reserves and rate curves of the lending pools, the reserves of the exchanges, and the outside price.
2. **It plans.** Code scores every plan the rules allow, and counts how the deposit itself would move the rates.
3. **It acts, but only when it is worth it.** A new plan has to earn at least 0.5 points a year more than the current one. A move into or out of exchange liquidity also has to earn back its trading cost within a month.
4. **It explains.** It stores its reason and the return it expects on chain.
5. **It is recorded.** In the same transaction, the contract reads every pool for itself and stores the figures.

We are proudest of that last step. You do not have to trust what the agent says it saw, because the contract looked too. Open a decision on the website and press the button. Your own browser scores all the plans again on the contract's figures, and shows you where the agent's choice ranked.

Where does the AI come in? If there is an [OpenRouter](https://openrouter.ai) key in `OPENROUTER_API_KEY`, a language model chooses from the best plans and writes the reason. We ask it only when a move would be worth making, and it can only pick from a list that code has already checked. If it gives no usable answer, the optimiser's first choice stands. By default it is Claude Opus 5.6 at low effort, and `OPENROUTER_MODEL` changes that.

### Checking the price before a trade

A pool's price can be pushed for one transaction, and one price feed can be wrong. So before the contract adds liquidity, three sources must agree, within the limit the creator set (at most 8%):

- [Reflector](https://reflector.network), a price feed from outside Stellar, not older than 30 minutes
- the exchange it is about to use
- at least one other exchange pool, which can belong to the same exchange with a different fee

If they do not agree, the transaction fails.

**You will probably run into this today.** On 31 December 2026, XLM cost 65%, 67% and 93% less in the three testnet pools than outside. So right now no strategy can add liquidity, and one that must hold some cannot be published. The website tells you so and offers to lend for now instead. We could have loosened the check to make the demo look better, but the check is the point.

Price gaps are different, because there the difference is what you earn from. The contract buys on one exchange and sells on the other in one transaction, and cancels the whole thing unless it ends with at least the profit the agent asked for. Our agent uses at most 5% of a strategy for this, at most once in six hours.

### Real rates

The first page also reads three Blend pools on Stellar **mainnet**, and shows what the lend-only rules would do with $1,000 there today. We only read from mainnet. Nothing of ours is deployed there.

### Risk labels

Every strategy is labelled Lower, Medium or Higher risk, with the reasons. The label comes from what its rules allow (borrowing, exchange liquidity, and how much) and from the pools it uses now (how much is lent out, and warnings). You can read how in [`risk.ts`](packages/sdk/src/risk.ts).

### What the contract enforces

These hold even if the agent is broken or dishonest:

- **The rules are set at launch, and no function changes them.** That covers the pools and exchanges it may use, the most in one pool, the most debt, the least and most liquidity, the largest price difference, the shortest time between moves, and the fees.
- **The operator can only call `rebalance` and `arbitrage`.** The operator is the key that runs the strategy, normally our agent. No function lets it send money to an address.
- **A change of plan that loses value is refused** if it loses more than 0.1%. If it trades, it may also lose up to the allowed price difference on the part it trades.
- **Losses from moves that trade are added up.** At 1% of the value, such moves are refused until the allowance refills, which takes a day. At 10% over the life of the strategy, they are refused for good. Moves that only lend still work, and so does leaving. This is for strategies published from 29 December 2026. [Older ones do not have it](#older-strategies-have-no-loss-limits).
- **A new operator has to wait 24 hours** after the creator names one, so that members can leave first. The website shows it meanwhile. This is new in the same version.
- **A price-gap trade that does not end with a profit is refused.**
- **Liquidity is valued at the outside price,** so nobody can join or leave at a better price by pushing a pool.
- **The creator's first deposit stays in** while the strategy is open and other members hold shares. A creator who is the only member can take it out, and the strategy stays open.
- **Fees come out of profit only:** up to 30% to the creator and 2% to Supercargo.
- **Anyone can help.** Anybody can call `deleverage` if debt drifts over its limit, and `checkpoint` to add to the share price history.

One of these is easy to misread. **The most in one pool is checked when a plan is set, not all the time.** Profit from price gaps goes into one pool, and can push it over. That happened to us: four strategies with a limit of 70% had about 96% in one pool, until a reviewer pointed it out. Since 31 December 2026 our agent notices, and spreads the money out again. That is our agent's job and not something the contract forces, so if you run your own agent, yours has to do it too.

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

You do not have to take our word for any of this. Here are the contracts, and a transaction for each thing we say it can do.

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

This is the honest list. We would rather you hear it from us than find it yourself.

### The numbers

- **The rates are not realistic.** Blend, Aquarius, Soroswap and Reflector are the real contracts, but few people use them on testnet. Pools pay far more than on mainnet, and prices drift apart.
- **Growth of several hundred percent is not a result to be proud of.** Some strategies show +700% or more. Nearly all of that is from price gaps that last only because hardly anyone trades on testnet. The website says so next to the number. Please do not expect it anywhere else.
- **Income from trading fees is an estimate.** It comes from Aquarius's own statistics, because contracts do not record how much was traded. The agent writes down what it assumed, but the contract cannot check it. For Soroswap we have no figure, so we count zero.
- **Liquidity can lose against just holding.** Half of it becomes the other asset. The expected return does not include that, but the risk reasons say so.
- **The track record is short, and it can be raised.** The contract measures share prices and keeps the last 120 points. Anyone can raise the price by sending tokens to the strategy.
- **Some lending rewards may be missed.** Blend can pay lenders extra in its own token, BLND. Our contract does not collect that.

### Older strategies have no loss limits

A strategy's code cannot be changed once it is published. That protects you, but it also means our newer safety limits do not reach the strategies published before 29 December 2026. Of those in the table above, only Fair Wind has them. The website says on each strategy's page which kind it is.

So what could happen in an older one? If it may hold exchange liquidity, as Second Mate may, **a dishonest creator can still drain the money**. The creator can make any key the operator, at once. That key can push a pool's price inside the allowed difference, rebalance, push it back and repeat. Join one only if you trust its creator. Strategies that only lend, or only trade price gaps, are not exposed to this.

### What the loss limits do not do

They make a drain small, not impossible. We tested it with mock exchanges, a strategy of 10,000 XLM and an attack every ten minutes for 16 hours. Members kept 34% without the limits, and at least 98% with them. This is what is left:

- A dishonest operator can still take about 1% a day, up to 2% in the first 24 hours, and about 10% in all.
- The 24-hour wait does not help if the creator's own key is the operator from the start. The website says so on the strategy's page.
- Somebody outside who pushes a pool just before an honest agent moves can also gain. That counts against the same limits.
- Honest moves cost something too. In the same tests, moving 60% into or out of liquidity cost about 0.5% of the value, because that is large for the pool. So such a strategy can make about two of these moves a day, and after about 20 it stops trading for good. Smaller moves cost less. Members would then have to leave and join a new one.
- Only what trades cost is counted. Falling prices, loan interest, a failing pool, and losses under 0.1% on moves that do not trade are not.
- If an operator's key is stolen, the creator needs a day to replace it, because the wait applies to repairs as well. The loss limits still hold in that time.

**The limits have not refused a real trade yet.** So far only our tests with mock exchanges have made them do it. On testnet we checked that new strategies report them, that a newly named operator cannot act early, and that the change can be called off.

### Leaving can take time

No one can refuse to let you leave, but these things can hold you up:

- **The pool has lent out nearly everything.** Then you wait until some is paid back. The agent chooses the pools, so it can put your money in one where that happens.
- **A loan has lost money, and the price from Blend's oracle is missing or over an hour old.** Then nobody can leave that strategy until the price updates.
- **Nearly nothing would be left.** You cannot leave in full if everyone else together holds less than 0.1 of a share. You would have to leave about that much behind. It also means that two members with less than that each can hold each other up.

### When the agent gets stuck

- **While exchange prices disagree, a strategy that holds liquidity cannot be rebalanced,** if that would take a trade. Morning Star is in this state now. It must hold at least 10% in liquidity, so the agent has to leave its money where it is, with about 96% in one pool. Members can still leave.
- **A loan that has lost money can be made smaller, but not closed or moved,** until it has recovered.
- **We run one hosted agent.** It is a Cloudflare Worker that checks its strategies every ten minutes. On the free plan, which allows 50 calls per run, it looks at six strategies per run, in turn, and makes at most one move. With more than six, each one waits longer. If the agent stops, your money stays where it is, and you can still withdraw when the pools have funds available.

### The AI

- **It has made four live decisions so far**, as of 31 December 2026, so there is not much to judge it by yet. For the first two, we had given the strategies a weak opening plan so that there was something to improve. One of those was on the [previous version](https://stellar.expert/explorer/testnet/tx/45ae30c9522fad0155c5eee770333715f36484e0492afce7a54219904357ffc8) of the contracts.
- **The other two the hosted agent made by itself,** on Northbound Dollars, after rates had changed. In [one](https://stellar.expert/explorer/testnet/tx/adc6c827f53bbfd8664dfa3811592b0eb4953fe9ef19e511938525d99d14b73e) the AI passed over the plan with the highest return and took the fourth of 153, with less debt. Forty minutes later it [raised the debt](https://stellar.expert/explorer/testnet/tx/9f357379d3f13909af18d007c9d6523b5c0715378bcd42c87a93d3faa33bc23c) to the level it had passed over. So we cannot claim that it is always steady.
- In the other three it chose the plan that the optimiser also ranks first. Every other decision came from the optimiser.
- **Who picked a plan is the operator's own word.** The name of the AI model is stored with each decision, but nothing on chain proves that the model made it. Price-gap trades store their amounts and profit, and no reason.
- **The contract records, it does not judge.** If the agent makes a poor choice inside the rules, anyone can see it afterwards, but the contract will not stop it.
- **The chat has a daily limit** of 100 answers for everyone together, because each one costs us money. After that, you can start from a template.

### What is mocked or missing

- **One price is a mock, and it is not ours.** The oracle that Blend's testnet pools use has a wrong XLM price. Blend sizes loans by it, so our contract uses it for loans too, and when a member leaves a loan that lost money. It is never used to trade. Dollar totals and the MCP spending limit use Reflector, and fall back to the mock only if Reflector has no price. Our own mocks are only in the tests.
- **One pair.** Strategies take USDC or XLM, and trade or borrow the other one, in two lending pools and three exchange pools.
- **No loan together with liquidity.** A plan has one or the other.
- **Pools with a minimum collateral are not handled.** Both testnet pools have none, but the mainnet ones do. There, a withdrawal from a strategy with a loan could be refused.
- **Test USDC is limited.** New accounts swap test XLM for it on Stellar's test exchange. We keep some on sale (`pnpm --filter @supercargo/sdk stock`).
- **No outside users that we know of.** Each "Demo Carry" comes from somebody who ran the demo, and that includes us and our reviewers. Please do not count them as users.
- **No audit.** It is worth saying twice.

## Work on it

Before you send a change, run this:

```bash
pnpm test && pnpm typecheck && pnpm lint
```

The MCP tests read from testnet, so you need a connection.

To build the contracts you need rustup and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30 or newer. Older versions stop with an error. Rustup installs the pinned Rust version for you. Build before you test, because the registry tests deploy the compiled strategy:

```bash
stellar contract build && cargo test
```

Some of these tests make up random histories for strategies that lend and borrow: people join and leave, prices move and interest accrues, in any order. After each step nobody may have gained at the cost of others, and in the end everyone must be able to leave. Others play a dishonest operator who tries to drain a strategy, for a day and for two months.

If you want to check that the code here is what runs on testnet: new strategies use commit `8d2d4e6`, built with Rust 1.99.0 and Stellar CLI 30.0.1 on an Apple silicon Mac. Its hash is `strategyCode` in `packages/sdk/deployments/testnet.json`. Older strategies use commit `176d203`, whose hash is `92c25335…0e63`.

`pnpm --filter @supercargo/sdk run deploy` puts your own registry on testnet and updates `packages/sdk/deployments/testnet.json`. After you change the strategy contract, `pnpm --filter @supercargo/sdk run upgrade` makes that registry use the new code for strategies published from then on.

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
