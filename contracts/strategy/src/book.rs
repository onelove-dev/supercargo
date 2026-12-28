//! What the strategy holds, what it is worth, and how it moves money.
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    token::TokenClient,
    vec, Address, Env, IntoVal, Symbol, Vec,
};
use supercargo_interfaces::{
    blend::{self, Asset, OracleClient, PoolClient, Request, Reserve, RATE_SCALE},
    strategy::{Figures, Mandate, MarketReading, Plan, Reading, VenueReading, BPS},
};

use crate::{
    error::Error,
    market::{Exchange, Rate},
    storage,
};

/// Oldest price the strategy will act on, in seconds.
const MAX_PRICE_AGE: u64 = 3_600;
/// Moves smaller than this are skipped: Blend rejects amounts that round to
/// zero shares.
pub const DUST: i128 = 100;

pub struct Book {
    pub idle: i128,
    pub supplied: Vec<i128>,
    pub debt: i128,
    /// Quote asset lent out, without what sits in the contract.
    pub lent: i128,
    pub quote_idle: i128,
}

/// `a * b / c`, rounded down. Amounts stay far below the i128 limit, and
/// overflow checks are on in release builds.
pub fn mul_div(a: i128, b: i128, c: i128) -> i128 {
    a * b / c
}

pub fn mul_div_up(a: i128, b: i128, c: i128) -> i128 {
    (a * b + c - 1) / c
}

pub fn bps(amount: i128, share: u32) -> i128 {
    mul_div(amount, share as i128, BPS as i128)
}

/// Balance the strategy may use, without what is set aside for others.
pub fn free_balance(e: &Env, token: &Address) -> i128 {
    let balance = TokenClient::new(e, token).balance(&e.current_contract_address());
    balance - storage::reserved(e, token)
}

impl Book {
    pub fn load(e: &Env, m: &Mandate, plan: &Plan) -> Book {
        let me = e.current_contract_address();
        let mut supplied = Vec::new(e);
        for venue in m.venues.iter() {
            let pool = PoolClient::new(e, &venue);
            let reserve = pool.get_reserve(&m.asset);
            let shares = pool.get_positions(&me).collateral;
            let shares = shares.get(reserve.config.index).unwrap_or(0);
            supplied.push_back(mul_div(shares, reserve.data.b_rate, RATE_SCALE));
        }

        let (mut debt, mut lent, mut quote_idle) = (0, 0, 0);
        if let Some(quote) = &m.quote {
            quote_idle = free_balance(e, quote);
            if let Some(carry) = plan.carry.as_ref() {
                let pool = PoolClient::new(e, &m.venues.get_unchecked(carry.borrow_from));
                let reserve = pool.get_reserve(quote);
                let shares = pool.get_positions(&me).liabilities;
                let shares = shares.get(reserve.config.index).unwrap_or(0);
                debt = mul_div_up(shares, reserve.data.d_rate, RATE_SCALE);

                let pool = PoolClient::new(e, &m.venues.get_unchecked(carry.lend_to));
                let reserve = pool.get_reserve(quote);
                let shares = pool.get_positions(&me).supply;
                let shares = shares.get(reserve.config.index).unwrap_or(0);
                lent = mul_div(shares, reserve.data.b_rate, RATE_SCALE);
            }
        }

        Book {
            idle: free_balance(e, &m.asset),
            supplied,
            debt,
            lent,
            quote_idle,
        }
    }

    /// Nothing in any venue: a strategy that is about to open.
    pub fn empty(e: &Env, m: &Mandate) -> Book {
        let mut supplied = Vec::new(e);
        m.venues.iter().for_each(|_| supplied.push_back(0));
        Book {
            idle: 0,
            supplied,
            debt: 0,
            lent: 0,
            quote_idle: 0,
        }
    }

    pub fn base(&self) -> i128 {
        self.idle + self.supplied.iter().sum::<i128>()
    }

    /// What the carry has earned (or lost) in the quote asset.
    pub fn spread(&self) -> i128 {
        self.lent + self.quote_idle - self.debt
    }

    /// Total value in the base asset. The reference price is used only for the
    /// spread and for liquidity, so a bad price cannot move the value of money
    /// that is simply lent.
    pub fn nav(&self, e: &Env, m: &Mandate, plan: &Plan) -> Result<i128, Error> {
        let spread = self.spread();
        let trades = plan.liquidity.iter().any(|w| w > 0);
        if spread == 0 && !trades && plan.carry.as_ref().is_none() {
            return Ok(self.base());
        }
        // With a carry, always ask for the price: see "Stable footprints" in
        // the strategy.
        match reference(e) {
            Ok(rate) => {
                let liquidity = liquidity(e, m, plan, rate)?;
                Ok(self.base() + liquidity.iter().sum::<i128>() + rate.to_base(spread))
            }
            Err(_) if spread == 0 && !trades => Ok(self.base()),
            Err(error) => Err(error),
        }
    }

    pub fn ltv_bps(&self, price: &Price, borrow_from: u32) -> u32 {
        let collateral = self.supplied.get(borrow_from).unwrap_or(0);
        if self.debt == 0 || collateral == 0 {
            return 0;
        }
        mul_div_up(price.to_base_up(self.debt), BPS as i128, collateral) as u32
    }
}

/// The independent reference price. See `market`.
pub fn reference(e: &Env) -> Result<Rate, Error> {
    Rate::load(e, &storage::terms(e).feeds)
}

/// Value of our liquidity in each market. Markets outside the plan count as
/// zero, so tokens sent to the strategy cannot change its price.
pub fn liquidity(e: &Env, m: &Mandate, plan: &Plan, rate: Rate) -> Result<Vec<i128>, Error> {
    let mut values = Vec::new(e);
    for (i, weight) in plan.liquidity.iter().enumerate() {
        values.push_back(if weight > 0 {
            Exchange::new(e, m, i as u32)?.value(rate)
        } else {
            0
        });
    }
    Ok(values)
}

/// Oracle prices of both assets, from the oracle Blend itself uses to decide
/// liquidations. Used for the size of the debt, never for a trade.
pub struct Price {
    base: i128,
    quote: i128,
}

impl Price {
    pub fn load(e: &Env, m: &Mandate, plan: &Plan) -> Result<Price, Error> {
        let quote = m.quote.as_ref().ok_or(Error::NoPrice)?;
        let venue = plan.carry.as_ref().map_or(0, |c| c.borrow_from);
        let config = PoolClient::new(e, &m.venues.get_unchecked(venue)).get_config();
        let oracle = OracleClient::new(e, &config.oracle);
        let fetch = |asset: &Address| -> Result<i128, Error> {
            let data = oracle
                .try_lastprice(&Asset::Stellar(asset.clone()))
                .ok()
                .and_then(|r| r.ok())
                .flatten()
                .ok_or(Error::NoPrice)?;
            let fresh = data.timestamp + MAX_PRICE_AGE >= e.ledger().timestamp();
            (fresh && data.price > 0)
                .then_some(data.price)
                .ok_or(Error::NoPrice)
        };
        Ok(Price {
            base: fetch(&m.asset)?,
            quote: fetch(quote)?,
        })
    }

    pub fn to_base_up(&self, quote_amount: i128) -> i128 {
        mul_div_up(quote_amount, self.quote, self.base)
    }

    pub fn to_quote(&self, base_amount: i128) -> i128 {
        mul_div(base_amount, self.base, self.quote)
    }
}

/// Read every venue and the oracle, leaving out the strategy's own position so
/// that the figures show the market it had to choose in.
pub fn read(e: &Env, m: &Mandate, plan: &Plan, book: &Book, value: i128) -> Reading {
    let own = |i: u32, venue: Option<u32>, amount: i128| if venue == Some(i) { amount } else { 0 };
    let carry = plan.carry.as_ref();
    let mut venues = Vec::new(e);
    for (i, venue) in m.venues.iter().enumerate() {
        let i = i as u32;
        let pool = PoolClient::new(e, &venue);
        let config = pool.get_config();
        let supplied = book.supplied.get(i).unwrap_or(0);
        let mut reserves = vec![e, figures(e, &pool, &m.asset, supplied, 0)];
        if let Some(quote) = &m.quote {
            let lent = own(i, carry.map(|c| c.lend_to), book.lent);
            let debt = own(i, carry.map(|c| c.borrow_from), book.debt);
            reserves.push_back(figures(e, &pool, quote, lent, debt));
        }
        venues.push_back(VenueReading {
            status: config.status,
            take: config.bstop_rate,
            reserves,
        });
    }
    let price = Price::load(e, m, plan).ok();
    let mut markets = Vec::new(e);
    for i in 0..m.markets.len() {
        if let Ok(exchange) = Exchange::new(e, m, i) {
            let depth = exchange.depth();
            markets.push_back(MarketReading {
                base: depth.base,
                quote: depth.quote,
            });
        }
    }
    Reading {
        value,
        base_price: price.as_ref().map_or(0, |p| p.base),
        quote_price: price.as_ref().map_or(0, |p| p.quote),
        rate: reference(e).map_or(0, |r| r.0),
        venues,
        markets,
    }
}

fn figures(e: &Env, pool: &PoolClient, asset: &Address, lent: i128, debt: i128) -> Figures {
    let Reserve { config, data, .. } = pool.get_reserve(asset);
    Figures {
        supplied: (mul_div(data.b_supply, data.b_rate, RATE_SCALE) - lent).max(0),
        borrowed: (mul_div(data.d_supply, data.d_rate, RATE_SCALE) - debt).max(0),
        ir_mod: data.ir_mod,
        target: config.util,
        max_util: config.max_util,
        curve: vec![e, config.r_base, config.r_one, config.r_two, config.r_three],
        c_factor: config.c_factor,
        l_factor: config.l_factor,
    }
}

/// Send one request to a Blend pool. Returns false only if `best_effort` is set
/// and the pool refused.
fn submit(
    e: &Env,
    pool: &Address,
    request_type: u32,
    asset: &Address,
    amount: i128,
    best_effort: bool,
) -> bool {
    let me = e.current_contract_address();
    let pays_in = matches!(
        request_type,
        blend::SUPPLY | blend::SUPPLY_COLLATERAL | blend::REPAY
    );
    if pays_in {
        // The pool pulls the tokens one call deeper, so approve exactly that.
        e.authorize_as_current_contract(vec![
            e,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: asset.clone(),
                    fn_name: Symbol::new(e, "transfer"),
                    args: (me.clone(), pool.clone(), amount).into_val(e),
                },
                sub_invocations: vec![e],
            }),
        ]);
    }
    let requests = vec![
        e,
        Request {
            request_type,
            address: asset.clone(),
            amount,
        },
    ];
    let client = PoolClient::new(e, pool);
    if best_effort {
        return matches!(client.try_submit(&me, &me, &me, &requests), Ok(Ok(_)));
    }
    client.submit(&me, &me, &me, &requests);
    true
}

pub fn supply_base(e: &Env, m: &Mandate, venue: u32, amount: i128) {
    if amount >= DUST {
        let pool = m.venues.get_unchecked(venue);
        submit(e, &pool, blend::SUPPLY_COLLATERAL, &m.asset, amount, false);
    }
}

/// Withdraw base from a venue. Returns what actually arrived.
pub fn withdraw_base(e: &Env, m: &Mandate, venue: u32, amount: i128) -> i128 {
    if amount <= 0 {
        return 0;
    }
    let before = free_balance(e, &m.asset);
    let pool = m.venues.get_unchecked(venue);
    submit(
        e,
        &pool,
        blend::WITHDRAW_COLLATERAL,
        &m.asset,
        amount,
        false,
    );
    free_balance(e, &m.asset) - before
}

/// Lend whatever quote asset is in the contract.
fn lend(e: &Env, quote: &Address, pool: &Address) {
    let amount = free_balance(e, quote);
    if amount >= DUST {
        submit(e, pool, blend::SUPPLY, quote, amount, false);
    }
}

/// Bring back `amount` of quote asset from the lending venue, or all of it.
pub fn recall(e: &Env, m: &Mandate, plan: &Plan, amount: i128) {
    if let (Some(quote), Some(carry), true) = (&m.quote, plan.carry.as_ref(), amount > 0) {
        let pool = m.venues.get_unchecked(carry.lend_to);
        submit(e, &pool, blend::WITHDRAW, quote, amount, false);
    }
}

pub fn repay(e: &Env, m: &Mandate, plan: &Plan, amount: i128) {
    if let (Some(quote), Some(carry), true) = (&m.quote, plan.carry.as_ref(), amount > 0) {
        let pool = m.venues.get_unchecked(carry.borrow_from);
        submit(e, &pool, blend::REPAY, quote, amount, false);
    }
}

/// Debt the plan calls for, given the collateral that backs it.
pub fn target_debt(price: &Price, plan: &Plan, collateral: i128) -> i128 {
    plan.carry
        .as_ref()
        .map_or(0, |c| price.to_quote(bps(collateral, c.ltv_bps)))
}

/// Pay debt down to `target`, using lent money first in, first out.
pub fn reduce_debt(e: &Env, m: &Mandate, plan: &Plan, book: &Book, target: i128) {
    let excess = book.debt - target;
    if excess <= 0 {
        return;
    }
    let pay = excess.min(book.lent + book.quote_idle);
    recall(e, m, plan, (pay - book.quote_idle).max(0));
    repay(e, m, plan, pay);
}

/// Borrow up to `target` and lend it out. If the pool has no room to borrow,
/// the strategy simply carries less.
pub fn raise_debt(e: &Env, m: &Mandate, plan: &Plan, debt: i128, target: i128) {
    let (Some(quote), Some(carry)) = (&m.quote, plan.carry.as_ref()) else {
        return;
    };
    let extra = target - debt;
    if extra < DUST {
        return;
    }
    let from = m.venues.get_unchecked(carry.borrow_from);
    if submit(e, &from, blend::BORROW, quote, extra, true) {
        lend(e, quote, &m.venues.get_unchecked(carry.lend_to));
    }
}
