//! Public types of a Supercargo strategy.
use soroban_sdk::{contractclient, contracttype, Address, Bytes, BytesN, Env, String, Vec};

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
    /// The asset a carry may borrow and lend. `None` forbids borrowing.
    pub quote: Option<Address>,
    /// Blend pools the strategy may use.
    pub venues: Vec<Address>,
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
    pub weights: Vec<u32>,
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

/// The market at the moment of a decision, read by the contract from the pools
/// and their oracle. The operator cannot supply or change any of it, so a
/// decision can be judged against data it had no hand in.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reading {
    /// What the strategy was worth, in the base asset. Zero before it opens.
    pub value: i128,
    /// Oracle prices. Zero if the mandate has no quote asset, or no fresh price.
    pub base_price: i128,
    pub quote_price: i128,
    pub venues: Vec<VenueReading>,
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

/// Terms the registry fixes when it deploys a strategy.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub registry: Address,
    pub creator: Address,
    /// The key that may rebalance. It can never withdraw.
    pub operator: Address,
    pub protocol: Address,
    /// The protocol's share of profit.
    pub protocol_fee_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Checkpoint {
    pub timestamp: u64,
    /// Value of one share in the base asset, scaled by 1e12.
    pub share_price: i128,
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
    /// Quote asset owed and lent by the carry.
    pub debt: i128,
    pub lent: i128,
    pub ltv_bps: u32,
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
