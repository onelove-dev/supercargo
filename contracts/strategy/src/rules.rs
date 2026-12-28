//! What a mandate may say, and what a plan may do under it.
use soroban_sdk::{Env, Vec};
use supercargo_interfaces::strategy::{Carry, LogEntry, Mandate, Memo, Plan, Reading, BPS};

use crate::error::Error;

pub const MAX_VENUES: u32 = 4;
pub const MAX_MARKETS: u32 = 3;
/// Widest distance from the reference price a mandate may allow.
pub const MAX_GAP_BPS: u32 = 800;
/// Shortest wait between two rebalances of a strategy that trades. Every trade
/// costs a little, so this limits what a careless operator can waste.
pub const MIN_TRADING_COOLDOWN: u64 = 300;
/// Blend liquidates XLM-USDC debt near 85%. The hard limit stays far below.
pub const MAX_LTV_BPS: u32 = 6_000;
pub const MAX_CREATOR_FEE_BPS: u32 = 3_000;
pub const MAX_COOLDOWN: u64 = 7 * 86_400;
pub const MAX_NAME: u32 = 48;
pub const MAX_NOTE: u32 = 600;
pub const MAX_EVIDENCE: u32 = 4_096;
/// Fewest shares that may exist, so one share never becomes expensive enough
/// for rounding to matter. Equal to 0.1 of a 7-decimal asset.
pub const MIN_SHARES: i128 = 1_000_000;

pub fn check_mandate(m: &Mandate) -> Result<(), Error> {
    let distinct = (0..m.venues.len())
        .all(|i| (i + 1..m.venues.len()).all(|j| m.venues.get(i) != m.venues.get(j)));
    let leverage_ok = match &m.quote {
        Some(quote) => {
            *quote != m.asset
                && (m.max_ltv_bps > 0 || !m.markets.is_empty())
                && m.max_ltv_bps <= MAX_LTV_BPS
        }
        None => m.max_ltv_bps == 0,
    };
    let ok = !m.name.is_empty()
        && m.name.len() <= MAX_NAME
        && !m.venues.is_empty()
        && m.venues.len() <= MAX_VENUES
        && distinct
        && leverage_ok
        && markets_ok(m)
        && m.max_weight_bps > 0
        && m.max_weight_bps <= BPS
        && m.cooldown <= MAX_COOLDOWN
        && m.creator_fee_bps <= MAX_CREATOR_FEE_BPS
        && m.min_deposit >= MIN_SHARES;
    ok.then_some(()).ok_or(Error::BadMandate)
}

fn markets_ok(m: &Mandate) -> bool {
    let n = m.markets.len();
    let pool = |i: u32| m.markets.get_unchecked(i).pool;
    if n == 0 {
        return m.min_lp_bps == 0 && m.max_lp_bps == 0 && m.max_gap_bps == 0 && !m.arbitrage;
    }
    // Two or more: a trade needs a second market to agree on the price, and
    // arbitrage needs somewhere to sell.
    (2..=MAX_MARKETS).contains(&n)
        && (0..n).all(|i| (i + 1..n).all(|j| pool(i) != pool(j)))
        && m.quote.is_some()
        && m.min_lp_bps <= m.max_lp_bps
        && m.max_lp_bps <= BPS
        && (m.max_lp_bps > 0 || m.arbitrage)
        && (1..=MAX_GAP_BPS).contains(&m.max_gap_bps)
        && (m.max_lp_bps == 0 || m.cooldown >= MIN_TRADING_COOLDOWN)
}

pub fn check_plan(m: &Mandate, p: &Plan) -> Result<(), Error> {
    if p.weights.len() != m.venues.len() || p.weights.iter().any(|w| w > m.max_weight_bps) {
        return Err(Error::BadPlan);
    }
    if p.liquidity.len() != m.markets.len() || p.liquidity.iter().any(|w| w > BPS) {
        return Err(Error::BadPlan);
    }
    let liquidity = p.liquidity.iter().sum::<u32>();
    if liquidity < m.min_lp_bps || liquidity > m.max_lp_bps {
        return Err(Error::BadPlan);
    }
    // Both use the quote asset, and the contract keeps one count of it.
    if liquidity > 0 && p.carry.as_ref().is_some() {
        return Err(Error::BadPlan);
    }
    // Every part is at most BPS and there are at most seven, so this fits.
    if p.weights.iter().sum::<u32>() + liquidity > BPS {
        return Err(Error::BadPlan);
    }
    match p.carry.as_ref() {
        Some(carry) => check_carry(m, &p.weights, carry),
        None => Ok(()),
    }
}

fn check_carry(m: &Mandate, weights: &Vec<u32>, c: &Carry) -> Result<(), Error> {
    let ok = m.quote.is_some()
        && c.borrow_from != c.lend_to
        && c.lend_to < m.venues.len()
        && c.ltv_bps <= m.max_ltv_bps
        && weights.get(c.borrow_from).is_some_and(|w| w > 0);
    ok.then_some(()).ok_or(Error::BadPlan)
}

pub fn check_memo(memo: &Memo) -> Result<(), Error> {
    let ok = memo.note.len() <= MAX_NOTE && memo.evidence.len() <= MAX_EVIDENCE;
    ok.then_some(()).ok_or(Error::MemoTooLong)
}

pub fn log_entry(e: &Env, plan: Plan, memo: Memo, reading: Reading) -> LogEntry {
    LogEntry {
        timestamp: e.ledger().timestamp(),
        ledger: e.ledger().sequence(),
        plan,
        evidence_hash: e.crypto().sha256(&memo.evidence).to_bytes(),
        note: memo.note,
        evidence: memo.evidence,
        reading,
    }
}
