use soroban_sdk::{contractevent, Address, BytesN};

#[contractevent]
pub struct Joined {
    #[topic]
    pub member: Address,
    pub amount: i128,
    pub shares: i128,
}

#[contractevent]
pub struct Exited {
    #[topic]
    pub member: Address,
    pub shares: i128,
    pub base: i128,
    pub quote: i128,
}

#[contractevent]
pub struct Rebalanced {
    #[topic]
    pub decision: u32,
    pub nav: i128,
    pub evidence_hash: BytesN<32>,
}

#[contractevent]
pub struct Deleveraged {
    pub debt_before: i128,
    pub debt_after: i128,
}

/// The creator named an operator, who may act from this time.
#[contractevent]
pub struct OperatorNamed {
    #[topic]
    pub operator: Address,
    pub from: u64,
}

/// Bought on one market and sold on another, for more than it cost.
#[contractevent]
pub struct Arbitraged {
    #[topic]
    pub buy: u32,
    #[topic]
    pub sell: u32,
    pub amount: i128,
    pub profit: i128,
}

/// A performance fee was set aside. Emitted once per recipient and token.
#[contractevent]
pub struct FeeAccrued {
    #[topic]
    pub to: Address,
    #[topic]
    pub token: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Claimed {
    #[topic]
    pub to: Address,
    #[topic]
    pub token: Address,
    pub amount: i128,
}
