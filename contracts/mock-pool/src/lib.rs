//! A small stand-in for a Blend pool and its oracle, for tests only. The
//! exchanges and the price feed are in `exchange`.
//!
//! It keeps Blend's share accounting, rounding directions, token transfers and
//! health check. Rates move only when a test moves them.
#![no_std]
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, token::TokenClient,
    Address, Env, Map, Vec,
};
use supercargo_interfaces::blend::*;

pub mod exchange;

#[contracttype]
enum Key {
    Assets,
    Reserve(Address),
    Positions(Address),
    Price(Address),
    BorrowingOff,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum MockError {
    BadRequest = 1200,
    InvalidHf = 1205,
    InvalidUtil = 1207,
    ZeroShares = 1216,
}

const SCALAR_7: i128 = 10_000_000;

#[contract]
pub struct MockPool;

#[contractimpl]
impl MockPool {
    pub fn __constructor(e: Env, assets: Vec<Address>) {
        for (index, asset) in assets.iter().enumerate() {
            let reserve = Reserve {
                asset: asset.clone(),
                config: ReserveConfig {
                    index: index as u32,
                    decimals: 7,
                    c_factor: 9_000_000,
                    l_factor: 9_500_000,
                    util: 7_000_000,
                    max_util: 9_500_000,
                    r_base: 5_000,
                    r_one: 300_000,
                    r_two: 1_000_000,
                    r_three: 10_000_000,
                    reactivity: 20,
                    supply_cap: i128::MAX,
                    enabled: true,
                },
                data: ReserveData {
                    d_rate: RATE_SCALE,
                    b_rate: RATE_SCALE,
                    ir_mod: SCALAR_7,
                    b_supply: 0,
                    d_supply: 0,
                    backstop_credit: 0,
                    last_time: 0,
                },
                scalar: SCALAR_7,
            };
            e.storage()
                .persistent()
                .set(&Key::Reserve(asset.clone()), &reserve);
            Self::set_price(e.clone(), asset, SCALAR_7);
        }
        e.storage().persistent().set(&Key::Assets, &assets);
    }

    // Controls for tests.

    pub fn set_rates(e: Env, asset: Address, b_rate: i128, d_rate: i128) {
        let mut reserve = Self::get_reserve(e.clone(), asset.clone());
        reserve.data.b_rate = b_rate;
        reserve.data.d_rate = d_rate;
        e.storage().persistent().set(&Key::Reserve(asset), &reserve);
    }

    pub fn set_totals(e: Env, asset: Address, supplied: i128, borrowed: i128) {
        let mut reserve = Self::get_reserve(e.clone(), asset.clone());
        reserve.data.b_supply = supplied;
        reserve.data.d_supply = borrowed;
        e.storage().persistent().set(&Key::Reserve(asset), &reserve);
    }

    pub fn set_price(e: Env, asset: Address, price: i128) {
        let data = PriceData {
            price,
            timestamp: e.ledger().timestamp(),
        };
        e.storage().persistent().set(&Key::Price(asset), &data);
    }

    pub fn stop_borrowing(e: Env) {
        e.storage().persistent().set(&Key::BorrowingOff, &true);
    }

    // Oracle.

    pub fn lastprice(e: Env, asset: Asset) -> Option<PriceData> {
        match asset {
            Asset::Stellar(asset) => e.storage().persistent().get(&Key::Price(asset)),
            Asset::Other(_) => None,
        }
    }

    // Pool.

    pub fn get_config(e: Env) -> PoolConfig {
        PoolConfig {
            oracle: e.current_contract_address(),
            min_collateral: 0,
            bstop_rate: 1_000_000,
            status: 0,
            max_positions: 8,
        }
    }

    pub fn get_reserve(e: Env, asset: Address) -> Reserve {
        let key = Key::Reserve(asset);
        e.storage().persistent().get(&key).unwrap()
    }

    pub fn get_positions(e: Env, address: Address) -> Positions {
        let stored = e.storage().persistent().get(&Key::Positions(address));
        stored.unwrap_or(Positions {
            liabilities: Map::new(&e),
            collateral: Map::new(&e),
            supply: Map::new(&e),
        })
    }

    pub fn submit(
        e: Env,
        from: Address,
        spender: Address,
        to: Address,
        requests: Vec<Request>,
    ) -> Positions {
        spender.require_auth();
        if from != spender {
            from.require_auth();
        }
        let me = e.current_contract_address();
        let mut positions = Self::get_positions(e.clone(), from.clone());
        let mut check_health = false;

        for r in requests.iter() {
            let reserve = Self::get_reserve(e.clone(), r.address.clone());
            let (i, b, d) = (
                reserve.config.index,
                reserve.data.b_rate,
                reserve.data.d_rate,
            );
            let token = TokenClient::new(&e, &r.address);
            match r.request_type {
                SUPPLY | SUPPLY_COLLATERAL => {
                    let side = if r.request_type == SUPPLY {
                        &mut positions.supply
                    } else {
                        &mut positions.collateral
                    };
                    let minted = r.amount * RATE_SCALE / b;
                    if minted <= 0 {
                        panic_with_error!(&e, MockError::ZeroShares);
                    }
                    side.set(i, side.get(i).unwrap_or(0) + minted);
                    token.transfer(&spender, &me, &r.amount);
                }
                WITHDRAW | WITHDRAW_COLLATERAL => {
                    let side = if r.request_type == WITHDRAW {
                        &mut positions.supply
                    } else {
                        check_health = true;
                        &mut positions.collateral
                    };
                    let held = side.get(i).unwrap_or(0);
                    let mut burned = (r.amount * RATE_SCALE + b - 1) / b;
                    let mut out = r.amount;
                    if burned > held {
                        burned = held;
                        out = held * b / RATE_SCALE;
                    }
                    side.set(i, held - burned);
                    token.transfer(&me, &to, &out);
                }
                BORROW => {
                    if e.storage().persistent().has(&Key::BorrowingOff) {
                        panic_with_error!(&e, MockError::InvalidUtil);
                    }
                    check_health = true;
                    let minted = (r.amount * RATE_SCALE + d - 1) / d;
                    let owed = positions.liabilities.get(i).unwrap_or(0);
                    positions.liabilities.set(i, owed + minted);
                    token.transfer(&me, &to, &r.amount);
                }
                REPAY => {
                    let owed = positions.liabilities.get(i).unwrap_or(0);
                    let burned = r.amount * RATE_SCALE / d;
                    token.transfer(&spender, &me, &r.amount);
                    if burned > owed {
                        let due = (owed * d + RATE_SCALE - 1) / RATE_SCALE;
                        token.transfer(&me, &to, &(r.amount - due));
                        positions.liabilities.set(i, 0);
                    } else {
                        positions.liabilities.set(i, owed - burned);
                    }
                }
                _ => panic_with_error!(&e, MockError::BadRequest),
            }
        }

        if check_health && !Self::healthy(&e, &positions) {
            panic_with_error!(&e, MockError::InvalidHf);
        }
        let key = Key::Positions(from);
        e.storage().persistent().set(&key, &positions);
        positions
    }
}

impl MockPool {
    fn healthy(e: &Env, positions: &Positions) -> bool {
        let assets: Vec<Address> = e.storage().persistent().get(&Key::Assets).unwrap();
        let (mut collateral, mut debt) = (0, 0);
        for asset in assets.iter() {
            let r = Self::get_reserve(e.clone(), asset.clone());
            let price: PriceData = e.storage().persistent().get(&Key::Price(asset)).unwrap();
            let i = r.config.index;
            let held = positions.collateral.get(i).unwrap_or(0) * r.data.b_rate / RATE_SCALE;
            let owed = positions.liabilities.get(i).unwrap_or(0) * r.data.d_rate / RATE_SCALE;
            collateral += held * price.price / SCALAR_7 * r.config.c_factor as i128 / SCALAR_7;
            debt += owed * price.price / SCALAR_7 * SCALAR_7 / r.config.l_factor as i128;
        }
        // Blend asks for a hair more than the debt.
        debt == 0 || collateral >= debt + debt / 100_000 + 1
    }
}
