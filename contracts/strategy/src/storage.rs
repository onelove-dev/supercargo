use soroban_sdk::{contracttype, Address, Env, Vec};
use supercargo_interfaces::strategy::{
    Checkpoint, Handover, LogEntry, Mandate, Member, Plan, Terms, Trade,
};

use crate::guard::Losses;

const DAY: u32 = 17_280;
const EXTEND_TO: u32 = 120 * DAY;
const THRESHOLD: u32 = EXTEND_TO - 7 * DAY;

/// Changes with almost every call, so it is one entry.
#[contracttype]
#[derive(Clone)]
pub struct State {
    pub plan: Plan,
    pub open: bool,
    pub created_at: u64,
    pub last_rebalance: u64,
    pub decisions: u32,
    pub members: u32,
    pub total_shares: i128,
    /// Shares the creator must keep while the strategy is open.
    pub bond: i128,
    pub trades: u32,
    pub trade_profit: i128,
}

#[contracttype]
enum Key {
    Mandate,
    Terms,
    State,
    History,
    Trades,
    Losses,
    Handover,
    Member(Address),
    Log(u32),
    /// Tokens set aside for someone: (owner, token).
    Owed(Address, Address),
    /// Sum of `Owed` for a token. Never counted as strategy value.
    Reserved(Address),
}

pub fn extend_instance(e: &Env) {
    e.storage().instance().extend_ttl(THRESHOLD, EXTEND_TO);
}

pub fn set_mandate(e: &Env, v: &Mandate) {
    e.storage().instance().set(&Key::Mandate, v);
}

pub fn mandate(e: &Env) -> Mandate {
    e.storage().instance().get(&Key::Mandate).unwrap()
}

pub fn set_terms(e: &Env, v: &Terms) {
    e.storage().instance().set(&Key::Terms, v);
}

pub fn terms(e: &Env) -> Terms {
    e.storage().instance().get(&Key::Terms).unwrap()
}

pub fn set_state(e: &Env, v: &State) {
    e.storage().instance().set(&Key::State, v);
}

pub fn state(e: &Env) -> State {
    e.storage().instance().get(&Key::State).unwrap()
}

pub fn losses(e: &Env) -> Losses {
    let stored = e.storage().instance().get(&Key::Losses);
    stored.unwrap_or_default()
}

pub fn set_losses(e: &Env, v: &Losses) {
    e.storage().instance().set(&Key::Losses, v);
}

/// The next operator. Stays here once it has taken over, until it is replaced.
pub fn handover(e: &Env) -> Option<Handover> {
    e.storage().instance().get(&Key::Handover)
}

pub fn set_handover(e: &Env, v: Option<&Handover>) {
    match v {
        Some(v) => e.storage().instance().set(&Key::Handover, v),
        None => e.storage().instance().remove(&Key::Handover),
    }
}

pub fn reserved(e: &Env, token: &Address) -> i128 {
    let key = Key::Reserved(token.clone());
    e.storage().instance().get(&key).unwrap_or(0)
}

fn set_reserved(e: &Env, token: &Address, v: i128) {
    e.storage()
        .instance()
        .set(&Key::Reserved(token.clone()), &v);
}

pub fn member(e: &Env, who: &Address) -> Member {
    let key = Key::Member(who.clone());
    e.storage().persistent().get(&key).unwrap_or_default()
}

pub fn set_member(e: &Env, who: &Address, v: &Member) {
    let key = Key::Member(who.clone());
    if v.shares == 0 {
        e.storage().persistent().remove(&key);
    } else {
        put(e, &key, v);
    }
}

pub fn owed(e: &Env, who: &Address, token: &Address) -> i128 {
    let key = Key::Owed(who.clone(), token.clone());
    e.storage().persistent().get(&key).unwrap_or(0)
}

/// Set tokens aside for `who`, to be collected with `claim`.
pub fn owe(e: &Env, who: &Address, token: &Address, amount: i128) {
    let total = owed(e, who, token) + amount;
    put(e, &Key::Owed(who.clone(), token.clone()), &total);
    set_reserved(e, token, reserved(e, token) + amount);
}

/// Clear what is set aside for `who` and return it.
pub fn take_owed(e: &Env, who: &Address, token: &Address) -> i128 {
    let amount = owed(e, who, token);
    if amount > 0 {
        let key = Key::Owed(who.clone(), token.clone());
        e.storage().persistent().remove(&key);
        set_reserved(e, token, reserved(e, token) - amount);
    }
    amount
}

pub fn log(e: &Env, index: u32) -> Option<LogEntry> {
    e.storage().persistent().get(&Key::Log(index))
}

pub fn set_log(e: &Env, index: u32, v: &LogEntry) {
    put(e, &Key::Log(index), v);
}

pub fn history(e: &Env) -> Vec<Checkpoint> {
    let stored = e.storage().persistent().get(&Key::History);
    stored.unwrap_or_else(|| Vec::new(e))
}

pub fn set_history(e: &Env, v: &Vec<Checkpoint>) {
    put(e, &Key::History, v);
}

pub fn trades(e: &Env) -> Vec<Trade> {
    let stored = e.storage().persistent().get(&Key::Trades);
    stored.unwrap_or_else(|| Vec::new(e))
}

pub fn set_trades(e: &Env, v: &Vec<Trade>) {
    put(e, &Key::Trades, v);
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(e: &Env, key: &Key, v: &V) {
    e.storage().persistent().set(key, v);
    e.storage()
        .persistent()
        .extend_ttl(key, THRESHOLD, EXTEND_TO);
}
