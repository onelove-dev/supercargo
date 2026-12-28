# Working on Supercargo

`README.md` says what this is and how to run it.

- Run `pnpm test`, `pnpm typecheck` and `pnpm lint` before you commit. For contracts, run `stellar contract build` and then `cargo test`.
- Node runs the TypeScript directly. Import with the `.ts` ending and use only syntax that can be erased: no enums, no parameter properties.
- After changing a contract's interface, build it and run `pnpm --filter @supercargo/sdk specs`. Never edit `packages/sdk/src/generated` by hand.
- The market maths and the optimiser live in `packages/sdk` and nowhere else. The agent, the website and MCP must agree, because decisions are checked by running them again.
- Changing how plans are scored breaks the replay of decisions already on chain. Bump `v` in `Evidence` and keep the old scoring for old records.
- `exit` must always touch the same ledger entries, whatever the amounts. Interest accrues between simulation and execution, and an entry that was not simulated makes the transaction fail. A test covers this.
- Keys live in `.env` or `.keys`. Git ignores both. Never print or commit one.
- Words on the website are for people who hold dollars or XLM. Say what happens to their money, and label testnet rates.
