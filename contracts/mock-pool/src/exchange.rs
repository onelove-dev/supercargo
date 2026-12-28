//! Stand-ins for an Aquarius pool, a Soroswap pair and a price feed, for tests
//! only. They keep the real fees, rounding, transfers and authorization.
use soroban_sdk::{token::StellarAssetClient, token::TokenClient, vec, Address, Env, Vec};

const FEE_BPS: u128 = 30;

fn root(a: u128, b: u128) -> u128 {
    (a * b).isqrt()
}

pub mod aquarius {
    use super::*;
    use soroban_sdk::{contract, contractimpl, contracttype};

    #[contracttype]
    enum Key {
        Tokens,
        Share,
        Total,
        Stopped,
    }

    #[contract]
    pub struct MockAquarius;

    #[contractimpl]
    impl MockAquarius {
        /// `share` is a token this contract administers.
        pub fn __constructor(e: Env, tokens: Vec<Address>, share: Address) {
            e.storage().instance().set(&Key::Tokens, &tokens);
            e.storage().instance().set(&Key::Share, &share);
            e.storage().instance().set(&Key::Total, &0u128);
        }

        pub fn stop_trading(e: Env) {
            e.storage().instance().set(&Key::Stopped, &true);
        }

        pub fn get_tokens(e: Env) -> Vec<Address> {
            e.storage().instance().get(&Key::Tokens).unwrap()
        }

        pub fn share_id(e: Env) -> Address {
            e.storage().instance().get(&Key::Share).unwrap()
        }

        pub fn get_total_shares(e: Env) -> u128 {
            e.storage().instance().get(&Key::Total).unwrap()
        }

        pub fn get_user_shares(e: Env, user: Address) -> u128 {
            TokenClient::new(&e, &Self::share_id(e.clone())).balance(&user) as u128
        }

        pub fn get_reserves(e: Env) -> Vec<u128> {
            let me = e.current_contract_address();
            let mut held = Vec::new(&e);
            for token in Self::get_tokens(e.clone()).iter() {
                held.push_back(TokenClient::new(&e, &token).balance(&me) as u128);
            }
            held
        }

        pub fn deposit(
            e: Env,
            user: Address,
            desired_amounts: Vec<u128>,
            min_shares: u128,
        ) -> (Vec<u128>, u128) {
            user.require_auth();
            let me = e.current_contract_address();
            let total = Self::get_total_shares(e.clone());
            let r = Self::get_reserves(e.clone());
            let (ra, rb) = (r.get_unchecked(0), r.get_unchecked(1));
            let (a, b) = (
                desired_amounts.get_unchecked(0),
                desired_amounts.get_unchecked(1),
            );
            let (a, b, minted) = if total == 0 {
                (a, b, root(a, b))
            } else {
                let fit = a * rb / ra;
                let (a, b) = if fit <= b { (a, fit) } else { (b * ra / rb, b) };
                (a, b, (a * total / ra).min(b * total / rb))
            };
            assert!(minted >= min_shares && minted > 0);
            let tokens = Self::get_tokens(e.clone());
            for (token, amount) in tokens.iter().zip([a, b]) {
                TokenClient::new(&e, &token).transfer(&user, &me, &(amount as i128));
            }
            StellarAssetClient::new(&e, &Self::share_id(e.clone())).mint(&user, &(minted as i128));
            e.storage().instance().set(&Key::Total, &(total + minted));
            (vec![&e, a, b], minted)
        }

        pub fn withdraw(
            e: Env,
            user: Address,
            share_amount: u128,
            min_amounts: Vec<u128>,
        ) -> Vec<u128> {
            user.require_auth();
            let me = e.current_contract_address();
            let total = Self::get_total_shares(e.clone());
            let reserves = Self::get_reserves(e.clone());
            TokenClient::new(&e, &Self::share_id(e.clone())).burn(&user, &(share_amount as i128));
            let mut out = Vec::new(&e);
            for (i, token) in Self::get_tokens(e.clone()).iter().enumerate() {
                let amount = reserves.get_unchecked(i as u32) * share_amount / total;
                assert!(amount >= min_amounts.get_unchecked(i as u32));
                TokenClient::new(&e, &token).transfer(&me, &user, &(amount as i128));
                out.push_back(amount);
            }
            e.storage()
                .instance()
                .set(&Key::Total, &(total - share_amount));
            out
        }

        pub fn swap(
            e: Env,
            user: Address,
            in_idx: u32,
            out_idx: u32,
            in_amount: u128,
            out_min: u128,
        ) -> u128 {
            user.require_auth();
            assert!(!e.storage().instance().has(&Key::Stopped));
            let me = e.current_contract_address();
            let r = Self::get_reserves(e.clone());
            let (ri, ro) = (r.get_unchecked(in_idx), r.get_unchecked(out_idx));
            let gross = ro * in_amount / (ri + in_amount);
            let out = gross - (gross * FEE_BPS).div_ceil(10_000);
            assert!(out >= out_min && out > 0);
            let tokens = Self::get_tokens(e.clone());
            let token = |i| TokenClient::new(&e, &tokens.get_unchecked(i));
            token(in_idx).transfer(&user, &me, &(in_amount as i128));
            token(out_idx).transfer(&me, &user, &(out as i128));
            out
        }
    }
}

pub mod soroswap {
    use super::*;
    use soroban_sdk::{contract, contractimpl, contracttype};

    #[contracttype]
    enum Key {
        Token0,
        Token1,
        Reserves,
        Total,
        Balance(Address),
    }

    #[contract]
    pub struct MockSoroswap;

    impl MockSoroswap {
        fn held(e: &Env) -> (i128, i128) {
            let me = e.current_contract_address();
            let held = |token: Address| TokenClient::new(e, &token).balance(&me);
            (
                held(Self::token_0(e.clone())),
                held(Self::token_1(e.clone())),
            )
        }

        fn add(e: &Env, who: &Address, change: i128) {
            let key = Key::Balance(who.clone());
            let now = e.storage().instance().get(&key).unwrap_or(0) + change;
            assert!(now >= 0);
            e.storage().instance().set(&key, &now);
        }

        fn mint(e: &Env, who: &Address, change: i128) {
            Self::add(e, who, change);
            let total = Self::total_supply(e.clone()) + change;
            e.storage().instance().set(&Key::Total, &total);
        }

        fn sync(e: &Env) {
            e.storage().instance().set(&Key::Reserves, &Self::held(e));
        }
    }

    #[contractimpl]
    impl MockSoroswap {
        pub fn __constructor(e: Env, token_0: Address, token_1: Address) {
            e.storage().instance().set(&Key::Token0, &token_0);
            e.storage().instance().set(&Key::Token1, &token_1);
            e.storage().instance().set(&Key::Reserves, &(0i128, 0i128));
        }

        pub fn token_0(e: Env) -> Address {
            e.storage().instance().get(&Key::Token0).unwrap()
        }

        pub fn token_1(e: Env) -> Address {
            e.storage().instance().get(&Key::Token1).unwrap()
        }

        pub fn get_reserves(e: Env) -> (i128, i128) {
            e.storage().instance().get(&Key::Reserves).unwrap()
        }

        pub fn total_supply(e: Env) -> i128 {
            e.storage().instance().get(&Key::Total).unwrap_or(0)
        }

        pub fn deposit(e: Env, to: Address) -> i128 {
            let (r0, r1) = Self::get_reserves(e.clone());
            let (h0, h1) = Self::held(&e);
            let (a, b) = (h0 - r0, h1 - r1);
            let total = Self::total_supply(e.clone());
            let minted = if total == 0 {
                root(a as u128, b as u128) as i128
            } else {
                (a * total / r0).min(b * total / r1)
            };
            assert!(minted > 0);
            Self::mint(&e, &to, minted);
            Self::sync(&e);
            minted
        }

        pub fn withdraw(e: Env, to: Address) -> (i128, i128) {
            let me = e.current_contract_address();
            let shares = Self::balance(e.clone(), me.clone());
            let total = Self::total_supply(e.clone());
            let (h0, h1) = Self::held(&e);
            let (a, b) = (h0 * shares / total, h1 * shares / total);
            assert!(a > 0 && b > 0);
            Self::mint(&e, &me, -shares);
            TokenClient::new(&e, &Self::token_0(e.clone())).transfer(&me, &to, &a);
            TokenClient::new(&e, &Self::token_1(e.clone())).transfer(&me, &to, &b);
            Self::sync(&e);
            (a, b)
        }

        pub fn swap(e: Env, amount_0_out: i128, amount_1_out: i128, to: Address) {
            let me = e.current_contract_address();
            let (r0, r1) = Self::get_reserves(e.clone());
            for (token, out) in [
                (Self::token_0(e.clone()), amount_0_out),
                (Self::token_1(e.clone()), amount_1_out),
            ] {
                if out > 0 {
                    TokenClient::new(&e, &token).transfer(&me, &to, &out);
                }
            }
            let (h0, h1) = Self::held(&e);
            let fee = |amount: i128| (amount * 3 + 999) / 1_000;
            let (in0, in1) = (h0 - r0 + amount_0_out, h1 - r1 + amount_1_out);
            assert!((h0 - fee(in0)) * (h1 - fee(in1)) >= r0 * r1);
            Self::sync(&e);
        }

        pub fn balance(e: Env, id: Address) -> i128 {
            e.storage().instance().get(&Key::Balance(id)).unwrap_or(0)
        }

        pub fn transfer(e: Env, from: Address, to: Address, amount: i128) {
            from.require_auth();
            Self::add(&e, &from, -amount);
            Self::add(&e, &to, amount);
        }
    }
}

pub mod feed {
    use super::*;
    use soroban_sdk::{contract, contractimpl, Symbol};
    use supercargo_interfaces::blend::{Asset, PriceData};

    #[contract]
    pub struct MockFeed;

    #[contractimpl]
    impl MockFeed {
        pub fn set(e: Env, symbol: Symbol, price: i128) {
            let timestamp = e.ledger().timestamp();
            e.storage()
                .instance()
                .set(&symbol, &PriceData { price, timestamp });
        }

        pub fn lastprice(e: Env, asset: Asset) -> Option<PriceData> {
            match asset {
                Asset::Other(symbol) => e.storage().instance().get(&symbol),
                Asset::Stellar(_) => None,
            }
        }
    }
}
