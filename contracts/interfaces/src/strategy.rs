//! Public types of a Supercargo strategy.
use soroban_sdk::{contractclient, contracttype, Address, Bytes, BytesN, Env, String, Symbol, Vec};

use crate::exchange::Market;

/// 100% in basis points.
pub const BPS: u32 = 10_000;

/// The written orders. Fixed for the life of a strategy: nobody, including the
/// creator, can change them after people have joined.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Mandate {
    pub name: String,
    /// The asset people deposit and are paid back in.
    pub asset: Address,
    /// The other asset: what a carry borrows, and what the markets trade the
    /// deposit asset against. `None` allows only lending.
    pub quote: Option<Address>,
    /// Blend pools the strategy may use.
    pub venues: Vec<Address>,
    /// Exchange pools the strategy may trade on. Trading for liquidity needs at
    /// least two, so that one can vouch for the price of the other.
    pub markets: Vec<Market>,
    /// Bounds on the share kept as exchange liquidity, all markets together.
    /// The lower one keeps an operator from trading the idea away.
    pub min_lp_bps: u32,
    pub max_lp_bps: u32,
    /// How far a trade may be from the reference price.
    pub max_gap_bps: u32,
    /// Whether the operator may trade one market against another.
    pub arbitrage: bool,
    /// Largest share of the base asset allowed in one venue.
    pub max_weight_bps: u32,
    /// Largest debt, as a share of the collateral in the borrowing venue.
    pub max_ltv_bps: u32,
    /// Minimum seconds between two rebalances.
    pub cooldown: u64,
    /// The creator's share of profit.
    pub creator_fee_bps: u32,
    pub min_deposit: i128,
}

/// Borrow the quote asset in one venue and lend it in another.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Carry {
    /// Index into `Mandate::venues`.
    pub borrow_from: u32,
    /// Index into `Mandate::venues`.
    pub lend_to: u32,
    pub ltv_bps: u32,
}

/// An optional carry. Soroban cannot store `Option` of a custom struct.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CarryPlan {
    Off,
    On(Carry),
}

impl CarryPlan {
    pub fn as_ref(&self) -> Option<&Carry> {
        match self {
            CarryPlan::Off => None,
            CarryPlan::On(carry) => Some(carry),
        }
    }
}

/// Where the money should be right now. The operator can change it, within the
/// mandate. Weights that sum to less than 100% leave the rest idle.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Plan {
    /// Share lent in each of `Mandate::venues`.
    pub weights: Vec<u32>,
    /// Share kept as liquidity in each of `Mandate::markets`.
    pub liquidity: Vec<u32>,
    pub carry: CarryPlan,
}

/// Why a plan was chosen: a sentence for people, and who or what chose it.
/// The market data is not here: the contract reads that itself.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Memo {
    pub note: String,
    pub evidence: Bytes,
}

/// One asset in one pool, as the contract read it. Amounts leave out what the
/// strategy itself holds there. Rates and factors keep Blend's 7 decimals.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Figures {
    pub supplied: i128,
    pub borrowed: i128,
    pub ir_mod: i128,
    pub target: u32,
    pub max_util: u32,
    /// `r_base`, `r_one`, `r_two`, `r_three`.
    pub curve: Vec<u32>,
    pub c_factor: u32,
    pub l_factor: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VenueReading {
    pub status: u32,
    /// The pool's own cut of the interest.
    pub take: u32,
    /// The base asset, then the quote asset if the mandate has one.
    pub reserves: Vec<Figures>,
}

/// One exchange pool, as the contract read it, with the strategy's own part.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarketReading {
    pub base: i128,
    pub quote: i128,
}

/// The market at the moment of a decision, read by the contract from the pools
/// and their oracle. The operator cannot supply or change any of it, so a
/// decision can be judged against data it had no hand in.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reading {
    /// What the strategy was worth, in the base asset. Zero before it opens.
    pub value: i128,
    /// Prices from the oracle Blend uses. Zero if the mandate has no quote asset, or no fresh price.
    pub base_price: i128,
    pub quote_price: i128,
    /// The independent reference price: base asset per quote asset, scaled by
    /// 1e12. Zero if there is no quote asset or no fresh price.
    pub rate: i128,
    pub venues: Vec<VenueReading>,
    pub markets: Vec<MarketReading>,
}

/// A decision, kept on chain.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LogEntry {
    pub timestamp: u64,
    pub ledger: u32,
    pub plan: Plan,
    pub note: String,
    pub evidence: Bytes,
    pub evidence_hash: BytesN<32>,
    pub reading: Reading,
}

/// Where to read an independent price in dollars: a SEP-40 oracle and its name
/// for the asset.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Feed {
    pub oracle: Address,
    pub symbol: Symbol,
}

/// Terms the registry fixes when it deploys a strategy.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub registry: Address,
    pub creator: Address,
    /// The key that may rebalance. It can never withdraw. The creator can name
    /// another, who takes over a day later.
    pub operator: Address,
    pub protocol: Address,
    /// The protocol's share of profit.
    pub protocol_fee_bps: u32,
    /// Reference prices for the base asset, then the quote asset if there is one.
    pub feeds: Vec<Feed>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Checkpoint {
    pub timestamp: u64,
    /// Value of one share in the base asset, scaled by 1e12.
    pub share_price: i128,
}

/// One arbitrage: bought on one market and sold on another, in one transaction.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Trade {
    pub timestamp: u64,
    /// Indexes into `Mandate::markets`.
    pub buy: u32,
    pub sell: u32,
    pub amount: i128,
    pub profit: i128,
}

/// Everything a reader needs to judge a strategy, in one call.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Snapshot {
    pub terms: Terms,
    pub mandate: Mandate,
    pub plan: Plan,
    pub open: bool,
    pub created_at: u64,
    pub last_rebalance: u64,
    pub decisions: u32,
    pub members: u32,
    pub total_shares: i128,
    /// Total value in the base asset.
    pub nav: i128,
    pub idle: i128,
    /// Base asset supplied to each venue, in `Mandate::venues` order.
    pub supplied: Vec<i128>,
    /// Value of the liquidity in each market, in `Mandate::markets` order.
    pub liquidity: Vec<i128>,
    /// Quote asset in the contract, not in use.
    pub quote_idle: i128,
    /// Arbitrage so far.
    pub trades: u32,
    pub trade_profit: i128,
    /// The reference price, as in `Reading::rate`.
    pub rate: i128,
    /// Quote asset owed and lent by the carry.
    pub debt: i128,
    pub lent: i128,
    pub ltv_bps: u32,
}

/// A change of operator.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Handover {
    pub operator: Address,
    /// When the new operator takes over.
    pub from: u64,
}

/// What protects members from many bad moves. Losses are what trades cost, in
/// parts per million of the strategy's value at the time.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Safety {
    /// Counted against an allowance that refills evenly over a day.
    pub recent_loss_ppm: u32,
    pub max_recent_loss_ppm: u32,
    /// Counted for the life of the strategy.
    pub total_loss_ppm: u32,
    pub max_total_loss_ppm: u32,
    /// The operator who takes over next, and when. Zero if nobody does.
    pub next_operator: Option<Address>,
    pub takes_over_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Member {
    pub shares: i128,
    /// What the member paid for those shares.
    pub basis: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payout {
    pub base: i128,
    pub quote: i128,
}

#[contractclient(name = "StrategyClient")]
pub trait StrategyInterface {
    fn join(e: Env, from: Address, amount: i128, min_shares: i128) -> i128;
    fn exit(e: Env, from: Address, shares: i128, min_base: i128) -> Payout;
}
