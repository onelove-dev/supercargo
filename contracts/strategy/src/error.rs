use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The mandate is not valid.
    BadMandate = 1,
    /// The plan breaks the mandate.
    BadPlan = 2,
    /// The note or the evidence is too long.
    MemoTooLong = 3,
    /// The strategy no longer accepts deposits.
    Closed = 4,
    /// The deposit is below the mandate's minimum.
    BelowMinimum = 5,
    /// The result is worse than the caller allowed.
    Slippage = 6,
    /// The member does not hold that many shares.
    NotEnoughShares = 7,
    /// A partial exit would leave too few shares to price safely. Exit in full.
    DustLeft = 8,
    /// The creator's bond stays in while the strategy is open to others.
    BondLocked = 9,
    /// It is too soon to rebalance again.
    Cooldown = 10,
    /// The rebalance lost more value than allowed.
    ValueLost = 11,
    /// No fresh price for the carry.
    NoPrice = 12,
    /// The carry owes more than it lent, so it cannot be fully closed.
    Underwater = 13,
    /// The debt is within its limit; there is nothing to reduce.
    Healthy = 14,
    /// There is nothing to claim.
    NothingToClaim = 15,
    /// The strategy has no value left to price shares against.
    NoValue = 16,
}
