//! Trading on exchanges, and the price checks around it.
//!
//! No single source is trusted with a price. The reference comes from an oracle
//! that does not depend on these pools. A trade goes ahead only if the pool it
//! uses and at least one other pool agree with it, and only if the result is
//! close to it too.
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    token::TokenClient,
    vec, Address, Env, IntoVal, Symbol, Val, Vec,
};
use supercargo_interfaces::{
    blend::{Asset, OracleClient, RATE_SCALE},
    exchange::{AquariusClient, Kind, Market, SoroswapClient},
    strategy::{Feed, Mandate},
};

use crate::{
    book::{bps, mul_div, DUST},
    error::Error,
};

/// Oldest reference price a trade may use, in seconds.
const MAX_FEED_AGE: u64 = 1_800;
/// Liquidity changes smaller than this are not worth a trade.
pub const MIN_TRADE: i128 = 100_000;

/// Base asset per quote asset, scaled by `RATE_SCALE`.
#[derive(Clone, Copy)]
pub struct Rate(pub i128);

impl Rate {
    /// The reference price: both assets in dollars, from the feeds the registry
    /// chose.
    pub fn load(e: &Env, feeds: &Vec<Feed>) -> Result<Rate, Error> {
        let fetch = |i: u32| -> Result<i128, Error> {
            let feed = feeds.get(i).ok_or(Error::NoPrice)?;
            let data = OracleClient::new(e, &feed.oracle)
                .try_lastprice(&Asset::Other(feed.symbol))
                .ok()
                .and_then(|r| r.ok())
                .flatten()
                .ok_or(Error::NoPrice)?;
            let fresh = data.timestamp + MAX_FEED_AGE >= e.ledger().timestamp();
            (fresh && data.price > 0)
                .then_some(data.price)
                .ok_or(Error::NoPrice)
        };
        let (base, quote) = (fetch(0)?, fetch(1)?);
        Ok(Rate(mul_div(quote, RATE_SCALE, base)))
    }

    pub fn to_base(self, quote: i128) -> i128 {
        mul_div(quote, self.0, RATE_SCALE)
    }

    fn to_quote(self, base: i128) -> i128 {
        mul_div(base, RATE_SCALE, self.0)
    }
}

/// One exchange pool, seen from the strategy's side.
pub struct Exchange<'a> {
    e: &'a Env,
    m: &'a Mandate,
    quote: &'a Address,
    market: Market,
    /// Whether the base asset is the pool's first token.
    base_first: bool,
}

/// What is in a pool.
pub struct Depth {
    pub base: i128,
    pub quote: i128,
}

impl<'a> Exchange<'a> {
    pub fn new(e: &'a Env, m: &'a Mandate, index: u32) -> Result<Self, Error> {
        let quote = m.quote.as_ref().ok_or(Error::TradeNotAllowed)?;
        Ok(Exchange {
            e,
            m,
            quote,
            market: m.markets.get(index).ok_or(Error::TradeNotAllowed)?,
            base_first: m.asset < *quote,
        })
    }

    /// Whether the pool really trades the two assets, in the expected order.
    pub fn matches(&self) -> bool {
        let pool = &self.market.pool;
        let (first, second) = self.order(self.m.asset.clone(), self.quote.clone());
        match self.market.kind {
            Kind::Aquarius => {
                AquariusClient::new(self.e, pool).get_tokens() == vec![self.e, first, second]
            }
            Kind::Soroswap => {
                let pair = SoroswapClient::new(self.e, pool);
                pair.token_0() == first && pair.token_1() == second
            }
        }
    }

    /// Between (base, quote) and the pool's own order. Works both ways.
    fn order<T>(&self, a: T, b: T) -> (T, T) {
        if self.base_first {
            (a, b)
        } else {
            (b, a)
        }
    }

    pub fn depth(&self) -> Depth {
        let pool = &self.market.pool;
        let (first, second) = match self.market.kind {
            Kind::Aquarius => {
                let r = AquariusClient::new(self.e, pool).get_reserves();
                (r.get_unchecked(0) as i128, r.get_unchecked(1) as i128)
            }
            Kind::Soroswap => SoroswapClient::new(self.e, pool).get_reserves(),
        };
        let (base, quote) = self.order(first, second);
        Depth { base, quote }
    }

    /// Our shares of the pool, and all of them.
    pub fn shares(&self) -> (i128, i128) {
        let me = self.e.current_contract_address();
        let pool = &self.market.pool;
        match self.market.kind {
            Kind::Aquarius => {
                let pool = AquariusClient::new(self.e, pool);
                (
                    pool.get_user_shares(&me) as i128,
                    pool.get_total_shares() as i128,
                )
            }
            Kind::Soroswap => (
                TokenClient::new(self.e, pool).balance(&me),
                SoroswapClient::new(self.e, pool).total_supply(),
            ),
        }
    }

    /// Our liquidity in the base asset.
    ///
    /// Counting the tokens at the pool's own price would let one large trade
    /// raise the value for a moment. Such a trade moves both balances but not
    /// their product, so value the product at the reference price instead.
    pub fn value(&self, rate: Rate) -> i128 {
        let (own, total) = self.shares();
        if own == 0 || total == 0 {
            return 0;
        }
        let Depth { base, quote } = self.depth();
        let root = |x: i128| (x as u128).isqrt() as i128;
        let whole = 2 * mul_div(root(base * quote), root(rate.0 * RATE_SCALE), RATE_SCALE);
        mul_div(whole, own, total)
    }

    fn agrees(&self, rate: Rate) -> bool {
        let Depth { base, quote } = self.depth();
        if base <= 0 || quote <= 0 {
            return false;
        }
        let spot = mul_div(base, RATE_SCALE, quote);
        (spot - rate.0).abs() <= bps(rate.0, self.m.max_gap_bps)
    }

    /// Three sources must line up before a trade: the reference, this pool and
    /// at least one other pool.
    pub fn check(&self, rate: Rate) -> Result<(), Error> {
        let mut others = (0..self.m.markets.len())
            .filter_map(|i| Exchange::new(self.e, self.m, i).ok())
            .filter(|x| x.market.pool != self.market.pool);
        if self.agrees(rate) && others.any(|x| x.agrees(rate)) {
            Ok(())
        } else {
            Err(Error::PriceDisputed)
        }
    }

    /// Let the pool make exactly these calls in our name, one level deeper.
    fn allow(&self, contract: &Address, name: &str, args: Vec<Val>) {
        self.e.authorize_as_current_contract(vec![
            self.e,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: contract.clone(),
                    fn_name: Symbol::new(self.e, name),
                    args,
                },
                sub_invocations: vec![self.e],
            }),
        ]);
    }

    fn allow_transfer(&self, token: &Address, amount: i128) {
        let me = self.e.current_contract_address();
        let args = (me, self.market.pool.clone(), amount).into_val(self.e);
        self.allow(token, "transfer", args);
    }

    /// Swap one asset for the other. Returns what arrived, never less than
    /// `min_out`.
    fn swap(&self, buys_quote: bool, amount: i128, min_out: i128) -> Result<i128, Error> {
        let me = self.e.current_contract_address();
        let pool = &self.market.pool;
        let token_in = if buys_quote {
            &self.m.asset
        } else {
            self.quote
        };
        let in_first = buys_quote == self.base_first;
        let out = match self.market.kind {
            Kind::Aquarius => {
                self.allow_transfer(token_in, amount);
                let (from, to) = if in_first { (0, 1) } else { (1, 0) };
                AquariusClient::new(self.e, pool).swap(
                    &me,
                    &from,
                    &to,
                    &(amount as u128),
                    &(min_out.max(0) as u128),
                ) as i128
            }
            Kind::Soroswap => {
                let Depth { base, quote } = self.depth();
                let (held_in, held_out) = if buys_quote {
                    (base, quote)
                } else {
                    (quote, base)
                };
                let paid = amount - (amount * 3 + 999) / 1_000;
                let out = mul_div(paid, held_out, held_in + paid);
                if out < min_out {
                    return Err(Error::Slippage);
                }
                TokenClient::new(self.e, token_in).transfer(&me, pool, &amount);
                let (a, b) = if in_first { (0, out) } else { (out, 0) };
                SoroswapClient::new(self.e, pool).swap(&a, &b, &me);
                out
            }
        };
        if out < min_out {
            return Err(Error::Slippage);
        }
        Ok(out)
    }

    /// Buy the quote asset at whatever the pool asks. Only for arbitrage, which
    /// is judged by how it ends.
    pub fn buy(&self, base: i128) -> Result<i128, Error> {
        self.swap(true, base, 1)
    }

    /// Sell the quote asset for at least `min_base`.
    pub fn sell(&self, quote: i128, min_base: i128) -> Result<i128, Error> {
        self.swap(false, quote, min_base)
    }

    /// Sell while a member leaves. If the exchange has stopped trading, returns
    /// nothing, and the member gets the other asset instead.
    pub fn try_sell(&self, quote: i128) -> Option<i128> {
        if self.market.kind == Kind::Soroswap {
            return self.sell(quote, 0).ok();
        }
        self.allow_transfer(self.quote, quote);
        let (to, from) = if self.base_first { (0, 1) } else { (1, 0) };
        let me = self.e.current_contract_address();
        let out = AquariusClient::new(self.e, &self.market.pool).try_swap(
            &me,
            &from,
            &to,
            &(quote as u128),
            &0,
        );
        out.ok()?.ok().map(|out| out as i128)
    }

    pub fn sell_near(&self, quote: i128, rate: Rate) -> Result<i128, Error> {
        self.check(rate)?;
        let fair = rate.to_base(quote);
        self.sell(quote, fair - bps(fair, self.m.max_gap_bps))
    }

    /// Turn `amount` of base into liquidity: swap half, then add both sides.
    /// Returns what was swapped. A little of either asset may be left over.
    pub fn add(&self, amount: i128, rate: Rate) -> Result<i128, Error> {
        self.check(rate)?;
        let half = amount / 2;
        let fair = rate.to_quote(half);
        let bought = self.swap(true, half, fair - bps(fair, self.m.max_gap_bps))?;

        // The pool takes both assets in its own ratio. Ask for exactly that, so
        // it moves the amounts we approve.
        let Depth { base, quote } = self.depth();
        let rest = amount - half;
        let (first, second) = self.order((rest, base), (bought, quote));
        let needed = mul_div(first.0, second.1, first.1);
        let first_in = if needed <= second.0 {
            first.0
        } else {
            mul_div(second.0, first.1, second.1)
        };
        let (first, second) = (first_in, mul_div(first_in, second.1, first.1));
        let (base_in, quote_in) = self.order(first, second);
        let me = self.e.current_contract_address();
        let pool = &self.market.pool;
        match self.market.kind {
            Kind::Aquarius => {
                self.allow_transfer(&self.m.asset, base_in);
                self.allow_transfer(self.quote, quote_in);
                let desired = vec![self.e, first as u128, second as u128];
                AquariusClient::new(self.e, pool).deposit(&me, &desired, &1);
            }
            Kind::Soroswap => {
                TokenClient::new(self.e, &self.m.asset).transfer(&me, pool, &base_in);
                TokenClient::new(self.e, self.quote).transfer(&me, pool, &quote_in);
                SoroswapClient::new(self.e, pool).deposit(&me);
            }
        }
        Ok(half)
    }

    /// Give back `shares` of the pool for the tokens behind them.
    pub fn remove(&self, shares: i128) -> Depth {
        let nothing = Depth { base: 0, quote: 0 };
        if shares < DUST {
            return nothing;
        }
        let me = self.e.current_contract_address();
        let pool = &self.market.pool;
        let (first, second) = match self.market.kind {
            Kind::Aquarius => {
                let client = AquariusClient::new(self.e, pool);
                let args = (me.clone(), shares).into_val(self.e);
                self.allow(&client.share_id(), "burn", args);
                let out = client.withdraw(&me, &(shares as u128), &vec![self.e, 0, 0]);
                (out.get_unchecked(0) as i128, out.get_unchecked(1) as i128)
            }
            Kind::Soroswap => {
                TokenClient::new(self.e, pool).transfer(&me, pool, &shares);
                SoroswapClient::new(self.e, pool).withdraw(&me)
            }
        };
        let (base, quote) = self.order(first, second);
        Depth { base, quote }
    }
}

/// The part of `amount` that `target` leaves over, in shares of `own`.
pub fn shares_above(own: i128, value: i128, target: i128) -> i128 {
    if target == 0 {
        own
    } else {
        mul_div(own, value - target, value)
    }
}
