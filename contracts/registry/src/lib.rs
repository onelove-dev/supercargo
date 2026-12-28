//! Deploys strategies and keeps the public list of them.
//!
//! Publishing is open to everyone. The admin only decides which pools and
//! assets are safe to use, where prices come from, and the protocol fee for strategies published from
//! then on. It has no power over a strategy that already exists.
#![no_std]
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN,
    ContractExecutable, Env, Vec,
};
use supercargo_interfaces::strategy::{Feed, Mandate, Memo, Plan, StrategyClient, Terms};

#[cfg(test)]
mod test;

pub const MAX_PROTOCOL_FEE_BPS: u32 = 1_000;
const MAX_PAGE: u32 = 50;
const DAY: u32 = 17_280;
const EXTEND_TO: u32 = 120 * DAY;
const THRESHOLD: u32 = EXTEND_TO - 7 * DAY;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The protocol fee is above the hard cap.
    FeeTooHigh = 101,
    /// A lending or exchange pool in the mandate is not approved.
    VenueNotApproved = 102,
    /// An asset in the mandate is not approved.
    AssetNotApproved = 103,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Settings {
    pub admin: Address,
    /// Code deployed for new strategies.
    pub strategy_code: BytesN<32>,
    pub protocol: Address,
    pub protocol_fee_bps: u32,
}

#[contracttype]
enum Key {
    Settings,
    Count,
    Venue(Address),
    Market(Address),
    /// Approved assets, each with its reference price feed.
    Asset(Address),
    Strategy(u32),
    Known(Address),
}

#[contractevent]
pub struct Published {
    #[topic]
    pub strategy: Address,
    #[topic]
    pub creator: Address,
    pub index: u32,
}

#[contract]
pub struct Registry;

#[contractimpl]
impl Registry {
    pub fn __constructor(
        e: Env,
        settings: Settings,
        venues: Vec<Address>,
        markets: Vec<Address>,
        assets: Vec<(Address, Feed)>,
    ) -> Result<(), Error> {
        check_fee(settings.protocol_fee_bps)?;
        e.storage().instance().set(&Key::Settings, &settings);
        for venue in venues.iter() {
            e.storage().instance().set(&Key::Venue(venue), &true);
        }
        for market in markets.iter() {
            e.storage().instance().set(&Key::Market(market), &true);
        }
        for (asset, feed) in assets.iter() {
            e.storage().instance().set(&Key::Asset(asset), &feed);
        }
        Ok(())
    }

    /// Deploy a strategy, list it, and make the creator's first deposit, in one
    /// transaction. That deposit stays in while the strategy is open to others.
    pub fn publish(
        e: Env,
        creator: Address,
        operator: Address,
        mandate: Mandate,
        plan: Plan,
        memo: Memo,
        bond: i128,
    ) -> Result<Address, Error> {
        creator.require_auth();
        extend_instance(&e);
        let venues_ok = mandate.venues.iter().all(|v| has(&e, &Key::Venue(v)));
        let mut markets = mandate.markets.iter();
        if !venues_ok || markets.any(|m| !has(&e, &Key::Market(m.pool))) {
            return Err(Error::VenueNotApproved);
        }
        let mut feeds = Vec::new(&e);
        for asset in core::iter::once(&mandate.asset).chain(mandate.quote.iter()) {
            let feed: Option<Feed> = e.storage().instance().get(&Key::Asset(asset.clone()));
            feeds.push_back(feed.ok_or(Error::AssetNotApproved)?);
        }

        let settings = Self::settings(e.clone());
        let index = Self::count(e.clone());
        let terms = Terms {
            registry: e.current_contract_address(),
            creator: creator.clone(),
            operator,
            protocol: settings.protocol,
            protocol_fee_bps: settings.protocol_fee_bps,
            feeds,
        };
        let mut salt = [0u8; 32];
        salt[..4].copy_from_slice(&index.to_be_bytes());
        let strategy = e
            .deployer()
            .with_current_contract(BytesN::from_array(&e, &salt))
            .deploy_contract(
                ContractExecutable::Wasm(settings.strategy_code),
                (terms, mandate, plan, memo),
            );

        put(&e, &Key::Strategy(index), &strategy);
        put(&e, &Key::Known(strategy.clone()), &index);
        e.storage().instance().set(&Key::Count, &(index + 1));
        StrategyClient::new(&e, &strategy).join(&creator, &bond, &0);
        Published {
            strategy: strategy.clone(),
            creator,
            index,
        }
        .publish(&e);
        Ok(strategy)
    }

    pub fn count(e: Env) -> u32 {
        e.storage().instance().get(&Key::Count).unwrap_or(0)
    }

    /// Strategies in the order they were published, up to 50 at a time.
    pub fn list(e: Env, start: u32, limit: u32) -> Vec<Address> {
        let end = Self::count(e.clone()).min(start.saturating_add(limit.min(MAX_PAGE)));
        let mut page = Vec::new(&e);
        for index in start..end {
            page.push_back(e.storage().persistent().get(&Key::Strategy(index)).unwrap());
        }
        page
    }

    /// Whether this registry deployed `strategy`. Check it before trusting an
    /// address someone sent you.
    pub fn is_strategy(e: Env, strategy: Address) -> bool {
        e.storage().persistent().has(&Key::Known(strategy))
    }

    pub fn settings(e: Env) -> Settings {
        e.storage().instance().get(&Key::Settings).unwrap()
    }

    pub fn is_venue(e: Env, venue: Address) -> bool {
        has(&e, &Key::Venue(venue))
    }

    pub fn is_market(e: Env, market: Address) -> bool {
        has(&e, &Key::Market(market))
    }

    pub fn is_asset(e: Env, asset: Address) -> bool {
        has(&e, &Key::Asset(asset))
    }

    /// Replace the settings used for strategies published from now on.
    pub fn set_settings(e: Env, settings: Settings) -> Result<(), Error> {
        Self::settings(e.clone()).admin.require_auth();
        check_fee(settings.protocol_fee_bps)?;
        e.storage().instance().set(&Key::Settings, &settings);
        Ok(())
    }

    pub fn set_venue(e: Env, venue: Address, approved: bool) {
        Self::settings(e.clone()).admin.require_auth();
        set_flag(&e, &Key::Venue(venue), approved);
    }

    pub fn set_market(e: Env, market: Address, approved: bool) {
        Self::settings(e.clone()).admin.require_auth();
        set_flag(&e, &Key::Market(market), approved);
    }

    /// Approve an asset, or change the feed its price comes from. Strategies
    /// that exist keep the feed they started with.
    pub fn set_asset(e: Env, asset: Address, feed: Feed) {
        Self::settings(e.clone()).admin.require_auth();
        e.storage().instance().set(&Key::Asset(asset), &feed);
    }

    pub fn remove_asset(e: Env, asset: Address) {
        Self::settings(e.clone()).admin.require_auth();
        e.storage().instance().remove(&Key::Asset(asset));
    }
}

fn check_fee(bps: u32) -> Result<(), Error> {
    (bps <= MAX_PROTOCOL_FEE_BPS)
        .then_some(())
        .ok_or(Error::FeeTooHigh)
}

fn has(e: &Env, key: &Key) -> bool {
    e.storage().instance().has(key)
}

fn set_flag(e: &Env, key: &Key, on: bool) {
    if on {
        e.storage().instance().set(key, &true);
    } else {
        e.storage().instance().remove(key);
    }
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(e: &Env, key: &Key, v: &V) {
    e.storage().persistent().set(key, v);
    e.storage()
        .persistent()
        .extend_ttl(key, THRESHOLD, EXTEND_TO);
}

fn extend_instance(e: &Env) {
    e.storage().instance().extend_ttl(THRESHOLD, EXTEND_TO);
}
