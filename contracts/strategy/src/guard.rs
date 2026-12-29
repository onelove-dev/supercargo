//! What bounds the harm an operator can do with many moves.
//!
//! The mandate limits each move. That is not enough: whoever holds the operator
//! key can push a pool's price inside the allowed gap, trade against the
//! strategy, push it back and repeat. So the losses of all moves are added up.
use soroban_sdk::{contracttype, Address, Env};
use supercargo_interfaces::strategy::{Handover, Safety};

use crate::{
    book::{mul_div, mul_div_up},
    error::Error,
    storage,
};

const PPM: i128 = 1_000_000;
const DAY: u64 = 86_400;
/// Most that moves may lose before the allowance has to refill, in parts per
/// million. It refills evenly over a day, so no 24 hours can lose over twice this.
pub const MAX_RECENT_LOSS_PPM: i128 = 10_000;
/// Most that moves may lose over the life of a strategy. It never refills.
pub const MAX_TOTAL_LOSS_PPM: i128 = 100_000;
/// Members get this long to leave before another key takes over.
pub const OPERATOR_DELAY: u64 = DAY;

/// Losses so far, each as a part of what the strategy was worth at the time.
#[contracttype]
#[derive(Clone, Default)]
pub struct Losses {
    pub at: u64,
    pub recent: i128,
    pub total: i128,
}

impl Losses {
    /// The same losses, less what the allowance has refilled since.
    fn now(e: &Env) -> Self {
        let Losses { at, recent, total } = storage::losses(e);
        let now = e.ledger().timestamp();
        let passed = now.saturating_sub(at).min(DAY);
        let refilled = mul_div(MAX_RECENT_LOSS_PPM, passed as i128, DAY as i128);
        Losses {
            at: now,
            recent: (recent - refilled).max(0),
            total,
        }
    }
}

/// Count what a move that traded has lost, and refuse it if that is too much.
/// A gain is not credited, so it cannot pay for a later loss.
pub fn count_loss(e: &Env, before: i128, after: i128) -> Result<(), Error> {
    if after >= before {
        return Ok(());
    }
    let lost = mul_div_up(before - after, PPM, before);
    let mut losses = Losses::now(e);
    losses.recent += lost;
    losses.total += lost;
    if losses.recent > MAX_RECENT_LOSS_PPM || losses.total > MAX_TOTAL_LOSS_PPM {
        return Err(Error::LossLimit);
    }
    storage::set_losses(e, &losses);
    Ok(())
}

/// The key that may act now.
pub fn operator(e: &Env) -> Address {
    match storage::handover(e) {
        Some(next) if e.ledger().timestamp() >= next.from => next.operator,
        _ => storage::terms(e).operator,
    }
}

/// Name the next operator. Naming the current one calls a handover off.
pub fn hand_over(e: &Env, to: Address) -> Handover {
    // An earlier handover may be complete by now, and must not be undone.
    let current = operator(e);
    let mut terms = storage::terms(e);
    terms.operator = current.clone();
    storage::set_terms(e, &terms);
    let now = e.ledger().timestamp();
    if to == current {
        storage::set_handover(e, None);
        return Handover {
            operator: to,
            from: now,
        };
    }
    let next = Handover {
        operator: to,
        from: now + OPERATOR_DELAY,
    };
    storage::set_handover(e, Some(&next));
    next
}

pub fn safety(e: &Env) -> Safety {
    let losses = Losses::now(e);
    let coming = storage::handover(e).filter(|next| losses.at < next.from);
    Safety {
        recent_loss_ppm: losses.recent as u32,
        max_recent_loss_ppm: MAX_RECENT_LOSS_PPM as u32,
        total_loss_ppm: losses.total as u32,
        max_total_loss_ppm: MAX_TOTAL_LOSS_PPM as u32,
        takes_over_at: coming.as_ref().map_or(0, |next| next.from),
        next_operator: coming.map(|next| next.operator),
    }
}
