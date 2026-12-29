//! One Supercargo strategy.
//!
//! Members pool one asset. The operator, usually an AI agent, decides how it is
//! spread across Blend pools and exchange pools, inside a mandate fixed at creation. The operator
//! can move money between approved venues and nowhere else. Members can leave at
//! any time.
//!
//! # Stable footprints
//!
//! A Stellar transaction lists the ledger entries it may touch before it runs,
//! and fails if it touches another. Interest accrues between the simulation that
//! makes the list and the run itself, so a carry can go from a rounding error of
//! loss to one of profit in between. An exit therefore touches the same entries
//! whether there is a profit or not, even when that means writing a zero.
#![no_std]

mod book;
mod error;
mod event;
mod guard;
mod market;
mod rules;
mod storage;
#[cfg(test)]
mod test;

use soroban_sdk::{contract, contractimpl, token::TokenClient, Address, Env, Vec};
use supercargo_interfaces::{
    blend::RATE_SCALE,
    strategy::{
        Checkpoint, Handover, LogEntry, Mandate, Member, Memo, Payout, Plan, Safety, Snapshot,
        Terms, Trade,
    },
};

use book::{bps, mul_div, Book, Price};
pub use error::Error;
use market::{shares_above, Exchange, Rate, MIN_TRADE};
use storage::State;

/// Most value a rebalance may lose to rounding, in basis points.
const MAX_REBALANCE_LOSS_BPS: u32 = 10;
/// Extra collateral a leaving member leaves behind to cover their part of a
/// carry that lost money, in basis points.
const SHORTFALL_MARGIN_BPS: u32 = 500;
/// The same for the last member. Nobody else's collateral is left to keep the
/// remaining debt healthy, and Blend asks for up to about 25% more than the debt.
const LAST_SHORTFALL_MARGIN_BPS: u32 = 3_000;
/// How far the debt may drift over its limit before anyone can reduce it.
const LTV_TOLERANCE_BPS: u32 = 300;
/// Share price history: at most one point per interval, and this many points.
const CHECKPOINT_INTERVAL: u64 = 1_800;
const MAX_CHECKPOINTS: u32 = 120;
/// Arbitrages kept for readers. The totals count all of them.
const MAX_TRADES: u32 = 20;

#[contract]
pub struct Strategy;

#[contractimpl]
impl Strategy {
    pub fn __constructor(
        e: Env,
        terms: Terms,
        mandate: Mandate,
        plan: Plan,
        memo: Memo,
    ) -> Result<(), Error> {
        rules::check_mandate(&mandate)?;
        rules::check_plan(&mandate, &plan)?;
        rules::check_memo(&memo)?;
        if let Some(quote) = &mandate.quote {
            let decimals = |t: &Address| TokenClient::new(&e, t).decimals();
            if decimals(quote) != decimals(&mandate.asset) {
                return Err(Error::BadMandate);
            }
        }
        for i in 0..mandate.markets.len() {
            if !Exchange::new(&e, &mandate, i)?.matches() {
                return Err(Error::BadMandate);
            }
        }
        let now = e.ledger().timestamp();
        storage::set_terms(&e, &terms);
        storage::set_mandate(&e, &mandate);
        let reading = book::read(&e, &mandate, &plan, &Book::empty(&e, &mandate), 0);
        storage::set_log(&e, 0, &rules::log_entry(&e, plan.clone(), memo, reading));
        storage::set_state(
            &e,
            &State {
                plan,
                open: true,
                created_at: now,
                last_rebalance: now,
                decisions: 1,
                members: 0,
                total_shares: 0,
                bond: 0,
                trades: 0,
                trade_profit: 0,
            },
        );
        storage::extend_instance(&e);
        Ok(())
    }

    /// Deposit `amount` and put it to work at once. Returns the shares issued.
    pub fn join(e: Env, from: Address, amount: i128, min_shares: i128) -> Result<i128, Error> {
        from.require_auth();
        storage::extend_instance(&e);
        let m = storage::mandate(&e);
        let mut state = storage::state(&e);
        if !state.open {
            return Err(Error::Closed);
        }
        if amount < m.min_deposit {
            return Err(Error::BelowMinimum);
        }

        let nav = Book::load(&e, &m, &state.plan).nav(&e, &m, &state.plan)?;
        if state.total_shares > 0 && nav <= 0 {
            return Err(Error::NoValue);
        }

        let me = e.current_contract_address();
        TokenClient::new(&e, &m.asset).transfer(&from, &me, &amount);
        for (i, weight) in state.plan.weights.iter().enumerate() {
            book::supply_base(&e, &m, i as u32, bps(amount, weight));
        }
        Self::expand_carry(&e, &m, &state.plan)?;
        // Trading costs a little. The new member pays for their own trades, so
        // count what the deposit added and not what was sent.
        let mut added = amount;
        if state.plan.liquidity.iter().any(|w| w > 0) {
            let rate = book::reference(&e)?;
            for (i, weight) in state.plan.liquidity.iter().enumerate() {
                let part = bps(amount, weight);
                if part >= MIN_TRADE {
                    Exchange::new(&e, &m, i as u32)?.add(part, rate)?;
                }
            }
            let after = Book::load(&e, &m, &state.plan).nav(&e, &m, &state.plan)?;
            added = (after - nav).min(amount);
        }
        let shares = if state.total_shares == 0 {
            added
        } else {
            mul_div(added, state.total_shares, nav)
        };
        if shares <= 0 || shares < min_shares {
            return Err(Error::Slippage);
        }

        let mut member = storage::member(&e, &from);
        if member.shares == 0 {
            state.members += 1;
        }
        // The first deposit is the creator's bond: the registry makes it in the
        // same transaction that deploys the strategy.
        if state.total_shares == 0 && from == storage::terms(&e).creator {
            state.bond = shares;
        }
        member.shares += shares;
        member.basis += amount;
        state.total_shares += shares;
        storage::set_member(&e, &from, &member);
        storage::set_state(&e, &state);
        Self::record(&e, &m, &state);
        event::Joined {
            member: from,
            amount,
            shares,
        }
        .publish(&e);
        Ok(shares)
    }

    /// Redeem shares for a proportional part of everything the strategy holds.
    ///
    /// Works while the strategy is closed, and without an oracle unless the
    /// carry has lost money. Liquidity is sold back into the deposit asset, and
    /// `min_base` protects the member from a bad price. Fees are taken from profit only. If the member
    /// cannot receive the quote asset, it is set aside for `claim`.
    pub fn exit(e: Env, from: Address, shares: i128, min_base: i128) -> Result<Payout, Error> {
        from.require_auth();
        storage::extend_instance(&e);
        let m = storage::mandate(&e);
        let terms = storage::terms(&e);
        let mut state = storage::state(&e);
        let mut member = storage::member(&e, &from);
        if shares <= 0 || shares > member.shares {
            return Err(Error::NotEnoughShares);
        }
        let left = state.total_shares - shares;
        if left > 0 && left < rules::MIN_SHARES {
            return Err(Error::DustLeft);
        }
        let bonded = state.open && from == terms.creator && left > member.shares - shares;
        if bonded && member.shares - shares < state.bond {
            return Err(Error::BondLocked);
        }

        let book = Book::load(&e, &m, &state.plan);
        let gross = Self::unwind(&e, &m, &state.plan, &book, shares, state.total_shares)?;

        let basis = if shares == member.shares {
            member.basis
        } else {
            mul_div(member.basis, shares, member.shares)
        };
        member.shares -= shares;
        member.basis -= basis;
        if member.shares == 0 {
            state.members -= 1;
        }
        state.total_shares = left;
        storage::set_member(&e, &from, &member);
        storage::set_state(&e, &state);

        let profit = (gross.base - basis).max(0);
        let base = gross.base - Self::take_fees(&e, &terms, &m, &m.asset, profit);
        if base < min_base {
            return Err(Error::Slippage);
        }
        let me = e.current_contract_address();
        if base > 0 {
            TokenClient::new(&e, &m.asset).transfer(&me, &from, &base);
        }

        let mut quote_paid = 0;
        let pays_quote = state.plan.carry.as_ref().is_some() || gross.quote > 0;
        if let (Some(quote), true) = (&m.quote, pays_quote) {
            let profit = if gross.base >= basis { gross.quote } else { 0 };
            quote_paid = gross.quote - Self::take_fees(&e, &terms, &m, quote, profit);
            let sent = TokenClient::new(&e, quote).try_transfer(&me, &from, &quote_paid);
            if !matches!(sent, Ok(Ok(()))) {
                // For example, no trustline. Never let that block an exit.
                storage::owe(&e, &from, quote, quote_paid);
            }
        }

        Self::record(&e, &m, &state);
        event::Exited {
            member: from,
            shares,
            base,
            quote: quote_paid,
        }
        .publish(&e);
        Ok(Payout {
            base,
            quote: quote_paid,
        })
    }

    /// Move the money to a new plan. Only the operator, only inside the
    /// mandate, and only with a reason that is stored on chain,
    /// next to the market as the contract itself saw it.
    pub fn rebalance(e: Env, plan: Plan, memo: Memo) -> Result<i128, Error> {
        guard::operator(&e).require_auth();
        storage::extend_instance(&e);
        let m = storage::mandate(&e);
        let mut state = storage::state(&e);
        rules::check_plan(&m, &plan)?;
        rules::check_memo(&memo)?;
        let now = e.ledger().timestamp();
        if now < state.last_rebalance + m.cooldown {
            return Err(Error::Cooldown);
        }

        let mut book = Book::load(&e, &m, &state.plan);
        let nav_before = book.nav(&e, &m, &state.plan)?;
        // Before anything moves, so it shows what the operator had to go on.
        let reading = book::read(&e, &m, &state.plan, &book, nav_before);

        // 1. Free the collateral: close a carry that moves, shrink one that stays.
        let same_route = match (state.plan.carry.as_ref(), plan.carry.as_ref()) {
            (Some(a), Some(b)) => a.borrow_from == b.borrow_from && a.lend_to == b.lend_to,
            (None, _) => true,
            _ => false,
        };
        // Selling liquidity comes first, because it adds base to spread.
        let trades = |p: &Plan| p.liquidity.iter().any(|w| w > 0);
        let mut turnover = 0;
        let mut held = Vec::new(&e);
        let mut rate = None;
        if trades(&state.plan) || trades(&plan) {
            let reference = book::reference(&e)?;
            held = book::liquidity(&e, &m, &state.plan, reference)?;
            let whole = book.base() + held.iter().sum::<i128>();
            for (i, value) in held.iter().enumerate() {
                let target = bps(whole, plan.liquidity.get(i as u32).unwrap_or(0));
                if value > target + MIN_TRADE {
                    turnover += Self::sell_liquidity(&e, &m, i as u32, value, target, reference)?;
                }
            }
            book.idle = book::free_balance(&e, &m.asset);
            rate = Some((reference, whole));
        }
        let base = rate.map_or(book.base(), |(_, whole)| whole);
        if !same_route {
            book::recall(&e, &m, &state.plan, book.lent);
            book.quote_idle += book.lent;
            book.lent = 0;
            book::repay(&e, &m, &state.plan, book.debt.min(book.quote_idle));
            if book.debt > book.quote_idle {
                return Err(Error::Underwater);
            }
        } else if let (Some(carry), true) = (plan.carry.as_ref(), book.debt > 0) {
            let collateral = bps(base, plan.weights.get(carry.borrow_from).unwrap_or(0));
            let target = book::target_debt(&Price::load(&e, &m, &plan)?, &plan, collateral);
            book::reduce_debt(&e, &m, &state.plan, &book, target);
        }

        // 2. Withdraw everywhere first, then supply.
        let moves = || {
            let pairs = plan.weights.iter().zip(book.supplied.iter()).enumerate();
            pairs.map(|(i, (weight, held))| (i as u32, bps(base, weight) - held))
        };
        for (venue, change) in moves() {
            book::withdraw_base(&e, &m, venue, -change);
        }
        if let Some((reference, whole)) = rate {
            for (i, weight) in plan.liquidity.iter().enumerate() {
                let missing = bps(whole, weight) - held.get(i as u32).unwrap_or(0);
                let amount = missing.min(book::free_balance(&e, &m.asset));
                if amount >= MIN_TRADE {
                    turnover += Exchange::new(&e, &m, i as u32)?.add(amount, reference)?;
                }
            }
        }
        for (venue, change) in moves() {
            let free = book::free_balance(&e, &m.asset);
            book::supply_base(&e, &m, venue, change.min(free));
        }

        // 3. Open or grow the carry against the new collateral.
        Self::expand_carry(&e, &m, &plan)?;

        let nav = Book::load(&e, &m, &plan).nav(&e, &m, &plan)?;
        // Each trade was already held close to the reference price. This bounds
        // all of them together.
        let allowed = bps(nav_before, MAX_REBALANCE_LOSS_BPS) + bps(turnover, m.max_gap_bps);
        if nav < nav_before - allowed {
            return Err(Error::ValueLost);
        }
        // And this bounds all the moves together. A move that only lends is let
        // through: it loses nothing but rounding, and may be needed for safety.
        if turnover > 0 {
            guard::count_loss(&e, nav_before, nav)?;
        }

        let entry = rules::log_entry(&e, plan.clone(), memo, reading);
        let evidence_hash = entry.evidence_hash.clone();
        let decision = state.decisions;
        storage::set_log(&e, decision, &entry);
        state.plan = plan;
        state.last_rebalance = now;
        state.decisions += 1;
        storage::set_state(&e, &state);
        Self::record(&e, &m, &state);
        event::Rebalanced {
            decision,
            nav,
            evidence_hash,
        }
        .publish(&e);
        Ok(nav)
    }

    /// Buy the quote asset on one market and sell it on another, with money that
    /// is idle or lent in `venue`. Only the operator may ask.
    ///
    /// No price is needed: the strategy must end with at least `min_profit`
    /// more of its own asset than it started with, or nothing happens at all.
    pub fn arbitrage(
        e: Env,
        venue: u32,
        buy: u32,
        sell: u32,
        amount: i128,
        min_profit: i128,
    ) -> Result<i128, Error> {
        guard::operator(&e).require_auth();
        storage::extend_instance(&e);
        let m = storage::mandate(&e);
        let mut state = storage::state(&e);
        let allowed = m.arbitrage && buy != sell && venue < m.venues.len();
        if !allowed || amount < MIN_TRADE || min_profit <= 0 {
            return Err(Error::TradeNotAllowed);
        }

        let start = book::free_balance(&e, &m.asset);
        let borrowed = book::withdraw_base(&e, &m, venue, amount - start.min(amount));
        let before = book::free_balance(&e, &m.asset);
        if before < amount {
            return Err(Error::TradeNotAllowed);
        }
        let bought = Exchange::new(&e, &m, buy)?.buy(amount)?;
        Exchange::new(&e, &m, sell)?.sell(bought, 1)?;
        let profit = book::free_balance(&e, &m.asset) - before;
        if profit < min_profit {
            return Err(Error::NoProfit);
        }
        // Lend it all again. If the money was idle, only the profit goes in.
        book::supply_base(&e, &m, venue, borrowed + profit);

        let mut trades = storage::trades(&e);
        if trades.len() == MAX_TRADES {
            trades.pop_front();
        }
        trades.push_back(Trade {
            timestamp: e.ledger().timestamp(),
            buy,
            sell,
            amount,
            profit,
        });
        storage::set_trades(&e, &trades);
        state.trades += 1;
        state.trade_profit += profit;
        storage::set_state(&e, &state);
        Self::record(&e, &m, &state);
        event::Arbitraged {
            buy,
            sell,
            amount,
            profit,
        }
        .publish(&e);
        Ok(profit)
    }

    /// Bring the debt back to plan once it has drifted over the mandate's
    /// limit. Anyone may call this, so safety does not depend on the operator.
    pub fn deleverage(e: Env) -> Result<i128, Error> {
        storage::extend_instance(&e);
        let m = storage::mandate(&e);
        let state = storage::state(&e);
        let carry = state.plan.carry.as_ref().ok_or(Error::Healthy)?;
        let book = Book::load(&e, &m, &state.plan);
        let price = Price::load(&e, &m, &state.plan)?;
        if book.ltv_bps(&price, carry.borrow_from) <= m.max_ltv_bps + LTV_TOLERANCE_BPS {
            return Err(Error::Healthy);
        }
        let collateral = book.supplied.get(carry.borrow_from).unwrap_or(0);
        let target = book::target_debt(&price, &state.plan, collateral);
        book::reduce_debt(&e, &m, &state.plan, &book, target);
        let debt = Book::load(&e, &m, &state.plan).debt;
        event::Deleveraged {
            debt_before: book.debt,
            debt_after: debt,
        }
        .publish(&e);
        Ok(debt)
    }

    /// Add the current share price to the history. Anyone may call this, so a
    /// quiet strategy still has a track record.
    pub fn checkpoint(e: Env) {
        storage::extend_instance(&e);
        let state = storage::state(&e);
        Self::record(&e, &storage::mandate(&e), &state);
    }

    /// Stop new deposits for good. Members can still leave, and the creator's
    /// bond is released.
    pub fn close(e: Env) {
        storage::terms(&e).creator.require_auth();
        let mut state = storage::state(&e);
        state.open = false;
        storage::set_state(&e, &state);
    }

    /// Hand rebalancing to another key, a day from now, so that members who do
    /// not trust it can leave first. Naming the current operator calls it off.
    pub fn set_operator(e: Env, operator: Address) {
        storage::terms(&e).creator.require_auth();
        storage::extend_instance(&e);
        let Handover { operator, from } = guard::hand_over(&e, operator);
        event::OperatorNamed { operator, from }.publish(&e);
    }

    /// Collect fees or quote tokens set aside for `who`.
    pub fn claim(e: Env, who: Address, token: Address) -> Result<i128, Error> {
        who.require_auth();
        let amount = storage::take_owed(&e, &who, &token);
        if amount == 0 {
            return Err(Error::NothingToClaim);
        }
        TokenClient::new(&e, &token).transfer(&e.current_contract_address(), &who, &amount);
        event::Claimed {
            to: who,
            token,
            amount,
        }
        .publish(&e);
        Ok(amount)
    }

    pub fn snapshot(e: Env) -> Result<Snapshot, Error> {
        let mandate = storage::mandate(&e);
        let state = storage::state(&e);
        let book = Book::load(&e, &mandate, &state.plan);
        let ltv_bps = match state.plan.carry.as_ref() {
            Some(c) if book.debt > 0 => {
                book.ltv_bps(&Price::load(&e, &mandate, &state.plan)?, c.borrow_from)
            }
            _ => 0,
        };
        let rate = book::reference(&e).unwrap_or(Rate(0));
        Ok(Snapshot {
            terms: Terms {
                operator: guard::operator(&e),
                ..storage::terms(&e)
            },
            liquidity: book::liquidity(&e, &mandate, &state.plan, rate)?,
            quote_idle: book.quote_idle,
            trades: state.trades,
            trade_profit: state.trade_profit,
            rate: rate.0,
            nav: book.nav(&e, &mandate, &state.plan)?,
            mandate,
            plan: state.plan,
            open: state.open,
            created_at: state.created_at,
            last_rebalance: state.last_rebalance,
            decisions: state.decisions,
            members: state.members,
            total_shares: state.total_shares,
            idle: book.idle,
            supplied: book.supplied,
            debt: book.debt,
            lent: book.lent,
            ltv_bps,
        })
    }

    /// How much moves have lost, and whether another operator is on the way.
    pub fn safety(e: Env) -> Safety {
        guard::safety(&e)
    }

    pub fn member(e: Env, who: Address) -> Member {
        storage::member(&e, &who)
    }

    pub fn owed(e: Env, who: Address, token: Address) -> i128 {
        storage::owed(&e, &who, &token)
    }

    pub fn decision(e: Env, index: u32) -> Option<LogEntry> {
        storage::log(&e, index)
    }

    /// The latest arbitrages, oldest first.
    pub fn trades(e: Env) -> Vec<Trade> {
        storage::trades(&e)
    }

    pub fn history(e: Env) -> Vec<Checkpoint> {
        storage::history(&e)
    }
}

impl Strategy {
    /// Grow the carry to its planned size for the collateral now in place.
    fn expand_carry(e: &Env, m: &Mandate, plan: &Plan) -> Result<(), Error> {
        if let Some(carry) = plan.carry.as_ref() {
            let price = Price::load(e, m, plan)?;
            let book = Book::load(e, m, plan);
            let collateral = book.supplied.get(carry.borrow_from).unwrap_or(0);
            let target = book::target_debt(&price, plan, collateral);
            book::raise_debt(e, m, plan, book.debt, target);
        }
        Ok(())
    }

    /// Sell the part of a market's liquidity above `target`. Returns the value
    /// that was swapped.
    fn sell_liquidity(
        e: &Env,
        m: &Mandate,
        market: u32,
        value: i128,
        target: i128,
        rate: Rate,
    ) -> Result<i128, Error> {
        let exchange = Exchange::new(e, m, market)?;
        let (own, _) = exchange.shares();
        let out = exchange.remove(shares_above(own, value, target));
        if out.quote < book::DUST {
            return Ok(0);
        }
        exchange.sell_near(out.quote, rate)
    }

    /// Take `shares / total` of every position out of the venues.
    fn unwind(
        e: &Env,
        m: &Mandate,
        plan: &Plan,
        book: &Book,
        shares: i128,
        total: i128,
    ) -> Result<Payout, Error> {
        let part = |amount: i128| mul_div(amount, shares, total);

        // The carry first: repaying frees the collateral behind it.
        let owes = book::mul_div_up(book.debt, shares, total);
        let recalled = part(book.lent);
        let quote = recalled + part(book.quote_idle);
        book::recall(e, m, plan, recalled);
        book::repay(e, m, plan, owes.min(quote));

        // If the carry lost money, the member leaves collateral worth their
        // part of the loss, so it does not fall on those who stay.
        let mut withheld = 0;
        let price = plan.carry.as_ref().map(|_| Price::load(e, m, plan));
        if let (Some(price), true) = (price, owes > quote) {
            let loss = price?.to_base_up(owes - quote);
            withheld = if shares == total {
                // On a loss of one unit the margin rounds to nothing, and the
                // pool would not release the rest. Hence the dust.
                loss + bps(loss, LAST_SHORTFALL_MARGIN_BPS) + book::DUST
            } else {
                loss + bps(loss, SHORTFALL_MARGIN_BPS)
            };
        }

        // Liquidity comes back as both assets. Sell the other one, so that a
        // member leaves with what they came with.
        let mut base = part(book.idle);
        let mut spare = quote - owes;
        for (i, weight) in plan.liquidity.iter().enumerate() {
            if weight > 0 {
                let exchange = Exchange::new(e, m, i as u32)?;
                let out = exchange.remove(part(exchange.shares().0));
                base += out.base;
                spare += out.quote;
                if spare >= book::DUST {
                    if let Some(sold) = exchange.try_sell(spare) {
                        base += sold;
                        spare = 0;
                    }
                }
            }
        }
        for (i, held) in book.supplied.iter().enumerate() {
            let mut amount = part(held);
            if plan
                .carry
                .as_ref()
                .is_some_and(|c| c.borrow_from == i as u32)
            {
                amount -= withheld;
            }
            base += book::withdraw_base(e, m, i as u32, amount);
        }
        Ok(Payout {
            base,
            quote: spare.max(0),
        })
    }

    /// Set aside the creator's and the protocol's share of `profit`.
    fn take_fees(e: &Env, terms: &Terms, m: &Mandate, token: &Address, profit: i128) -> i128 {
        let mut taken = 0;
        for (to, share) in [
            (&terms.creator, m.creator_fee_bps),
            (&terms.protocol, terms.protocol_fee_bps),
        ] {
            let amount = bps(profit, share);
            storage::owe(e, to, token, amount);
            if amount > 0 {
                event::FeeAccrued {
                    to: to.clone(),
                    token: token.clone(),
                    amount,
                }
                .publish(e);
                taken += amount;
            }
        }
        taken
    }

    /// Add the share price to the history. The contract measures it, so a
    /// track record cannot be edited. Skipped if the strategy is empty or has
    /// no price, so it never blocks an exit.
    fn record(e: &Env, m: &Mandate, state: &State) {
        if state.total_shares == 0 {
            return;
        }
        let Ok(nav) = Book::load(e, m, &state.plan).nav(e, m, &state.plan) else {
            return;
        };
        let now = e.ledger().timestamp();
        let mut history = storage::history(e);
        // Keep the first point of each interval, except the very latest.
        if history.len() >= 2 {
            let previous = history.get_unchecked(history.len() - 2);
            if now < previous.timestamp + CHECKPOINT_INTERVAL {
                history.pop_back();
            }
        }
        if history.len() == MAX_CHECKPOINTS {
            history.pop_front();
        }
        history.push_back(Checkpoint {
            timestamp: now,
            share_price: mul_div(nav, RATE_SCALE, state.total_shares),
        });
        storage::set_history(e, &history);
    }
}
