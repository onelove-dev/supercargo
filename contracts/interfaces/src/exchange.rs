//! The parts of Aquarius and Soroswap that Supercargo calls.
//!
//! Both keep two tokens in a constant-product pool, sorted by address.
use soroban_sdk::{contractclient, contracttype, Address, Env, Vec};

/// Who built the pool, which decides how to talk to it.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Kind {
    Aquarius = 0,
    Soroswap = 1,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Market {
    pub kind: Kind,
    pub pool: Address,
}

#[contractclient(name = "AquariusClient")]
pub trait Aquarius {
    fn get_tokens(e: Env) -> Vec<Address>;
    fn get_reserves(e: Env) -> Vec<u128>;
    fn get_total_shares(e: Env) -> u128;
    fn share_id(e: Env) -> Address;
    fn get_user_shares(e: Env, user: Address) -> u128;
    fn deposit(
        e: Env,
        user: Address,
        desired_amounts: Vec<u128>,
        min_shares: u128,
    ) -> (Vec<u128>, u128);
    fn withdraw(e: Env, user: Address, share_amount: u128, min_amounts: Vec<u128>) -> Vec<u128>;
    fn swap(
        e: Env,
        user: Address,
        in_idx: u32,
        out_idx: u32,
        in_amount: u128,
        out_min: u128,
    ) -> u128;
}

/// A Soroswap pair works on what was sent to it just before the call, and is
/// its own share token.
#[contractclient(name = "SoroswapClient")]
pub trait Soroswap {
    fn token_0(e: Env) -> Address;
    fn token_1(e: Env) -> Address;
    fn get_reserves(e: Env) -> (i128, i128);
    fn total_supply(e: Env) -> i128;
    fn deposit(e: Env, to: Address) -> i128;
    fn withdraw(e: Env, to: Address) -> (i128, i128);
    fn swap(e: Env, amount_0_out: i128, amount_1_out: i128, to: Address);
}
