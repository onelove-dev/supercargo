extern crate std;

use soroban_sdk::{
    symbol_short,
    testutils::Address as _,
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, Env, String, Vec,
};
use supercargo_interfaces::strategy::{CarryPlan, Feed, Mandate, Memo, Plan};
use supercargo_mock_pool::MockPool;

use crate::{Error, Registry, RegistryClient, Settings};

mod strategy {
    soroban_sdk::contractimport!(
        file = "../../target/wasm32v1-none/release/supercargo_strategy.wasm"
    );
}

const ONE: i128 = 10_000_000;

struct World<'a> {
    e: Env,
    registry: RegistryClient<'a>,
    settings: Settings,
    asset: Address,
    pool: Address,
    creator: Address,
}

impl World<'_> {
    fn new() -> Self {
        let e = Env::default();
        e.mock_all_auths();
        // See the strategy tests for why.
        e.cost_estimate().budget().reset_unlimited();
        let issuer = Address::generate(&e);
        let asset = e.register_stellar_asset_contract_v2(issuer).address();
        let pool = e.register(MockPool, (vec![&e, asset.clone()],));
        let creator = Address::generate(&e);
        StellarAssetClient::new(&e, &asset).mint(&creator, &(1_000 * ONE));
        let settings = Settings {
            admin: Address::generate(&e),
            strategy_code: e.deployer().upload_contract_wasm(strategy::WASM),
            protocol: Address::generate(&e),
            protocol_fee_bps: 200,
        };
        let id = e.register(
            Registry,
            (
                settings.clone(),
                vec![&e, pool.clone()],
                Vec::<Address>::new(&e),
                vec![
                    &e,
                    (
                        asset.clone(),
                        Feed {
                            oracle: pool.clone(),
                            symbol: symbol_short!("XLM"),
                        },
                    ),
                ],
            ),
        );
        World {
            registry: RegistryClient::new(&e, &id),
            settings,
            asset,
            pool,
            creator,
            e,
        }
    }

    fn mandate(&self) -> Mandate {
        Mandate {
            name: String::from_str(&self.e, "First voyage"),
            asset: self.asset.clone(),
            quote: None,
            venues: vec![&self.e, self.pool.clone()],
            markets: vec![&self.e],
            min_lp_bps: 0,
            max_lp_bps: 0,
            max_gap_bps: 0,
            arbitrage: false,
            max_weight_bps: 10_000,
            max_ltv_bps: 0,
            cooldown: 0,
            creator_fee_bps: 1_000,
            min_deposit: ONE,
        }
    }

    fn publish(&self, mandate: &Mandate) -> Result<Address, Error> {
        let plan = Plan {
            weights: vec![&self.e, 10_000],
            liquidity: vec![&self.e],
            carry: CarryPlan::Off,
        };
        let memo = Memo {
            note: String::from_str(&self.e, "because"),
            evidence: Bytes::new(&self.e),
        };
        let c = &self.creator;
        match self
            .registry
            .try_publish(c, c, mandate, &plan, &memo, &(10 * ONE))
        {
            Ok(address) => Ok(address.unwrap()),
            Err(error) => Err(error.unwrap()),
        }
    }
}

#[test]
fn publishing_deploys_lists_and_funds_a_strategy() {
    let w = World::new();
    let address = w.publish(&w.mandate()).unwrap();
    let snap = strategy::Client::new(&w.e, &address).snapshot();
    assert_eq!((snap.nav, snap.members), (10 * ONE, 1));
    assert_eq!(snap.terms.protocol_fee_bps, 200);
    assert!(w.registry.is_strategy(&address));
    assert_eq!(w.registry.list(&0, &10), vec![&w.e, address]);
    let balance = TokenClient::new(&w.e, &w.asset).balance(&w.creator);
    assert_eq!(balance, 990 * ONE);
}

#[test]
fn unapproved_pools_and_assets_are_refused() {
    let w = World::new();
    let mut mandate = w.mandate();
    mandate.venues = vec![&w.e, Address::generate(&w.e)];
    assert_eq!(w.publish(&mandate), Err(Error::VenueNotApproved));
    w.registry.remove_asset(&w.asset);
    assert_eq!(w.publish(&w.mandate()), Err(Error::AssetNotApproved));
}

#[test]
fn a_new_fee_does_not_touch_published_strategies() {
    let w = World::new();
    let old = w.publish(&w.mandate()).unwrap();
    let mut settings = w.settings.clone();
    settings.protocol_fee_bps = 1_000;
    w.registry.set_settings(&settings);
    let new = w.publish(&w.mandate()).unwrap();
    let fee = |a| {
        strategy::Client::new(&w.e, a)
            .snapshot()
            .terms
            .protocol_fee_bps
    };
    assert_eq!((fee(&old), fee(&new)), (200, 1_000));
}

#[test]
fn the_fee_is_capped_and_only_the_admin_changes_settings() {
    let w = World::new();
    let mut settings = w.settings.clone();
    settings.protocol_fee_bps = 1_001;
    let result = w.registry.try_set_settings(&settings);
    assert_eq!(result, Err(Ok(Error::FeeTooHigh)));
    w.e.set_auths(&[]);
    assert!(w.registry.try_set_venue(&w.pool, &false).is_err());
    assert!(w.registry.try_set_settings(&w.settings).is_err());
}

#[test]
fn the_list_is_paged() {
    let w = World::new();
    for _ in 0..3 {
        w.publish(&w.mandate()).unwrap();
    }
    assert_eq!(w.registry.count(), 3);
    assert_eq!(w.registry.list(&1, &1).len(), 1);
    assert_eq!(w.registry.list(&1, &u32::MAX).len(), 2);
    assert_eq!(w.registry.list(&9, &10).len(), 0);
    let unknown = BytesN::from_array(&w.e, &[0; 32]);
    assert_ne!(w.settings.strategy_code, unknown);
}
