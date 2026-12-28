extern crate std;

mod random;
mod trading;

use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, Env, String, Vec,
};
use supercargo_interfaces::{
    blend::RATE_SCALE,
    strategy::{Carry, CarryPlan, Feed, Mandate, Memo, Plan, Terms},
};
use supercargo_mock_pool::{
    exchange::feed::{MockFeed, MockFeedClient},
    MockPool, MockPoolClient,
};

use crate::{Error, Strategy, StrategyClient};

const ONE: i128 = 10_000_000;
const RICH: i128 = 1_000_000 * ONE;

struct World<'a> {
    e: Env,
    xlm: TokenClient<'a>,
    usd: TokenClient<'a>,
    a: MockPoolClient<'a>,
    b: MockPoolClient<'a>,
    feed: MockFeedClient<'a>,
    creator: Address,
    operator: Address,
    protocol: Address,
}

impl World<'_> {
    fn new() -> Self {
        let e = Env::default();
        e.mock_all_auths();
        // The test host records authorizations under its own small budget, which
        // a carry exceeds. `the_heaviest_call_fits_in_a_transaction` checks the
        // limits that matter.
        e.cost_estimate().budget().reset_unlimited();
        e.ledger().set_timestamp(1_800_000_000);
        let issuer = Address::generate(&e);
        let token = || {
            e.register_stellar_asset_contract_v2(issuer.clone())
                .address()
        };
        let (xlm, usd) = (token(), token());
        let assets = vec![&e, xlm.clone(), usd.clone()];
        let pool = || {
            let id = e.register(MockPool, (assets.clone(),));
            StellarAssetClient::new(&e, &xlm).mint(&id, &RICH);
            StellarAssetClient::new(&e, &usd).mint(&id, &RICH);
            let pool = MockPoolClient::new(&e, &id);
            pool.set_price(&xlm, &(ONE / 2)); // 1 XLM = 0.5 USD
            pool
        };
        let feed = MockFeedClient::new(&e, &e.register(MockFeed, ()));
        feed.set(&symbol_short!("XLM"), &(ONE / 2));
        feed.set(&symbol_short!("USD"), &ONE);
        World {
            feed,
            a: pool(),
            b: pool(),
            xlm: TokenClient::new(&e, &xlm),
            usd: TokenClient::new(&e, &usd),
            creator: Address::generate(&e),
            operator: Address::generate(&e),
            protocol: Address::generate(&e),
            e: e.clone(),
        }
    }

    fn user(&self, amount: i128) -> Address {
        let user = Address::generate(&self.e);
        StellarAssetClient::new(&self.e, &self.xlm.address).mint(&user, &amount);
        user
    }

    fn mandate(&self) -> Mandate {
        Mandate {
            name: String::from_str(&self.e, "Test voyage"),
            asset: self.xlm.address.clone(),
            quote: Some(self.usd.address.clone()),
            venues: vec![&self.e, self.a.address.clone(), self.b.address.clone()],
            markets: vec![&self.e],
            min_lp_bps: 0,
            max_lp_bps: 0,
            max_gap_bps: 0,
            arbitrage: false,
            max_weight_bps: 10_000,
            max_ltv_bps: 5_000,
            cooldown: 3_600,
            creator_fee_bps: 1_000,
            min_deposit: ONE,
        }
    }

    fn memo(&self) -> Memo {
        Memo {
            note: String::from_str(&self.e, "because"),
            evidence: Bytes::from_slice(&self.e, b"{\"x\":1}"),
        }
    }

    fn plan(&self, a: u32, b: u32) -> Plan {
        Plan {
            weights: vec![&self.e, a, b],
            liquidity: vec![&self.e],
            carry: CarryPlan::Off,
        }
    }

    /// Base in A, borrow USD in A, lend it in B.
    fn carry(&self, a: u32, b: u32, ltv_bps: u32) -> Plan {
        Plan {
            weights: vec![&self.e, a, b],
            liquidity: vec![&self.e],
            carry: CarryPlan::On(Carry {
                borrow_from: 0,
                lend_to: 1,
                ltv_bps,
            }),
        }
    }

    fn deploy(&self, mandate: Mandate, plan: Plan) -> StrategyClient<'_> {
        let terms = Terms {
            registry: Address::generate(&self.e),
            creator: self.creator.clone(),
            operator: self.operator.clone(),
            protocol: self.protocol.clone(),
            protocol_fee_bps: 200,
            feeds: vec![
                &self.e,
                Feed {
                    oracle: self.feed.address.clone(),
                    symbol: symbol_short!("XLM"),
                },
                Feed {
                    oracle: self.feed.address.clone(),
                    symbol: symbol_short!("USD"),
                },
            ],
        };
        let id = self
            .e
            .register(Strategy, (terms, mandate, plan, self.memo()));
        StrategyClient::new(&self.e, &id)
    }

    /// A strategy with the creator's 100 XLM bond in it.
    fn launch(&self, plan: Plan) -> StrategyClient<'_> {
        let s = self.deploy(self.mandate(), plan);
        StellarAssetClient::new(&self.e, &self.xlm.address).mint(&self.creator, &(100 * ONE));
        s.join(&self.creator, &(100 * ONE), &0);
        s
    }

    fn wait(&self, seconds: u64) {
        let now = self.e.ledger().timestamp();
        self.e.ledger().set_timestamp(now + seconds);
        for pool in [&self.a, &self.b] {
            pool.set_price(&self.xlm.address, &(ONE / 2));
            pool.set_price(&self.usd.address, &ONE);
        }
        self.feed.set(&symbol_short!("XLM"), &(ONE / 2));
        self.feed.set(&symbol_short!("USD"), &ONE);
    }
}

fn near(a: i128, b: i128) {
    assert!((a - b).abs() <= 20, "{a} is not close to {b}");
}

// Joining and leaving

#[test]
fn a_deposit_is_spread_by_weight() {
    let w = World::new();
    let s = w.launch(w.plan(6_000, 3_000));
    let snap = s.snapshot();
    assert_eq!(snap.supplied, vec![&w.e, 60 * ONE, 30 * ONE]);
    assert_eq!(snap.idle, 10 * ONE);
    assert_eq!((snap.nav, snap.members), (100 * ONE, 1));
}

#[test]
fn interest_can_be_withdrawn() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    let user = w.user(100 * ONE);
    let shares = s.join(&user, &(100 * ONE), &0);
    w.a.set_rates(&w.xlm.address, &(RATE_SCALE * 11 / 10), &RATE_SCALE);

    let payout = s.exit(&user, &shares, &0);

    // 10 XLM profit: 1 to the creator, 0.2 to the protocol.
    near(payout.base, 108_8000000);
    assert_eq!(w.xlm.balance(&user), payout.base);
    near(s.owed(&w.creator, &w.xlm.address), ONE);
    near(s.owed(&w.protocol, &w.xlm.address), 2_000_000);
    near(s.snapshot().nav, 110 * ONE);
}

#[test]
fn a_late_member_does_not_share_earlier_profit() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    w.a.set_rates(&w.xlm.address, &(RATE_SCALE * 2), &RATE_SCALE);
    let user = w.user(100 * ONE);
    let shares = s.join(&user, &(100 * ONE), &0);
    near(shares, 50 * ONE);
    near(s.exit(&user, &shares, &0).base, 100 * ONE);
}

#[test]
fn a_loss_is_shared_and_pays_no_fee() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    let user = w.user(100 * ONE);
    let shares = s.join(&user, &(100 * ONE), &0);
    w.a.set_rates(&w.xlm.address, &(RATE_SCALE * 9 / 10), &RATE_SCALE);
    near(s.exit(&user, &shares, &0).base, 90 * ONE);
    assert_eq!(s.owed(&w.creator, &w.xlm.address), 0);
    assert_eq!(s.owed(&w.protocol, &w.xlm.address), 0);
}

#[test]
fn a_partial_exit_keeps_the_rest_of_the_basis() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    let user = w.user(100 * ONE);
    s.join(&user, &(100 * ONE), &0);
    s.exit(&user, &(40 * ONE), &0);
    let member = s.member(&user);
    assert_eq!((member.shares, member.basis), (60 * ONE, 60 * ONE));
}

#[test]
fn fees_are_kept_apart_and_can_be_claimed() {
    let w = World::new();
    let s = w.launch(w.plan(0, 0));
    let user = w.user(100 * ONE);
    let shares = s.join(&user, &(100 * ONE), &0);
    // A gift doubles the value while everything is idle.
    StellarAssetClient::new(&w.e, &w.xlm.address).mint(&s.address, &(200 * ONE));
    s.exit(&user, &shares, &0);

    assert_eq!(s.snapshot().nav, 200 * ONE);
    assert_eq!(s.claim(&w.creator, &w.xlm.address), 10 * ONE);
    assert_eq!(s.claim(&w.protocol, &w.xlm.address), 2 * ONE);
    assert_eq!(s.snapshot().nav, 200 * ONE);
    let again = s.try_claim(&w.creator, &w.xlm.address);
    assert_eq!(again, Err(Ok(Error::NothingToClaim)));
}

#[test]
fn limits_on_joining_and_leaving() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    let user = w.user(100 * ONE);
    let too_small = s.try_join(&user, &(ONE - 1), &0);
    assert_eq!(too_small, Err(Ok(Error::BelowMinimum)));
    let too_few = s.try_join(&user, &ONE, &(ONE + 1));
    assert_eq!(too_few, Err(Ok(Error::Slippage)));
    s.join(&user, &(10 * ONE), &0);
    let too_many = s.try_exit(&user, &(11 * ONE), &0);
    assert_eq!(too_many, Err(Ok(Error::NotEnoughShares)));
    let too_little = s.try_exit(&user, &(10 * ONE), &(11 * ONE));
    assert_eq!(too_little, Err(Ok(Error::Slippage)));
}

#[test]
fn the_creator_stays_until_the_strategy_closes() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    let user = w.user(10 * ONE);
    let shares = s.join(&user, &(10 * ONE), &0);
    let leave = s.try_exit(&w.creator, &(100 * ONE), &0);
    assert_eq!(leave, Err(Ok(Error::BondLocked)));

    s.close();
    assert_eq!(s.try_join(&user, &(10 * ONE), &0), Err(Ok(Error::Closed)));
    near(s.exit(&w.creator, &(100 * ONE), &0).base, 100 * ONE);
    near(s.exit(&user, &shares, &0).base, 10 * ONE);
    assert_eq!(s.snapshot().total_shares, 0);
}

#[test]
fn shares_cannot_be_reduced_to_dust() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    let dust = s.try_exit(&w.creator, &(100 * ONE - 1), &0);
    assert_eq!(dust, Err(Ok(Error::DustLeft)));
}

// The carry

#[test]
fn a_carry_borrows_in_one_venue_and_lends_in_the_other() {
    let w = World::new();
    let s = w.launch(w.carry(10_000, 0, 4_000));
    let snap = s.snapshot();
    // 100 XLM is worth 50 USD, and 40% of that is 20 USD.
    assert_eq!((snap.debt, snap.lent), (20 * ONE, 20 * ONE));
    assert_eq!((snap.ltv_bps, snap.nav), (4_000, 100 * ONE));
}

#[test]
fn a_winning_carry_pays_its_spread_in_the_quote_asset() {
    let w = World::new();
    let s = w.launch(w.carry(10_000, 0, 4_000));
    let user = w.user(100 * ONE);
    let shares = s.join(&user, &(100 * ONE), &0);
    w.b.set_rates(&w.usd.address, &(RATE_SCALE * 12 / 10), &RATE_SCALE);
    w.a.set_rates(&w.usd.address, &RATE_SCALE, &(RATE_SCALE * 11 / 10));
    // 40 USD out: lent is 48, owed is 44. Worth 8 XLM.
    near(s.snapshot().nav, 208 * ONE);

    let payout = s.exit(&user, &shares, &0);
    near(payout.base, 100 * ONE);
    near(payout.quote, 1_7600000); // 2 USD less 12%
    assert_eq!(w.usd.balance(&user), payout.quote);
    near(s.snapshot().nav, 104 * ONE);
}

#[test]
fn a_losing_carry_is_paid_by_whoever_leaves() {
    let w = World::new();
    let s = w.launch(w.carry(10_000, 0, 4_000));
    let user = w.user(100 * ONE);
    let shares = s.join(&user, &(100 * ONE), &0);
    w.a.set_rates(&w.usd.address, &RATE_SCALE, &(RATE_SCALE * 11 / 10));
    let before = s.snapshot();
    near(before.nav, 192 * ONE);

    // Their half of the loss is 2 USD, or 4 XLM, plus the 5% margin.
    let payout = s.exit(&user, &shares, &0);
    near(payout.base, 95_8000000);
    assert_eq!(payout.quote, 0);
    let after = s.snapshot();
    assert!(after.nav * before.total_shares >= before.nav * after.total_shares);
}

#[test]
fn everyone_can_leave_a_losing_carry() {
    let w = World::new();
    let s = w.launch(w.carry(10_000, 0, 5_000));
    let user = w.user(100 * ONE);
    let shares = s.join(&user, &(100 * ONE), &0);
    w.a.set_rates(&w.usd.address, &RATE_SCALE, &(RATE_SCALE * 13 / 10));
    s.close();
    s.exit(&user, &shares, &0);
    s.exit(&w.creator, &(100 * ONE), &0);
    assert_eq!(s.snapshot().members, 0);
}

/// Found by the random tests: the margin on a loss of one unit rounded to zero.
#[test]
fn the_last_member_can_leave_after_losing_a_single_unit() {
    let w = World::new();
    let s = w.launch(w.carry(6_000, 4_000, 4_000));
    w.a.set_rates(
        &w.usd.address,
        &RATE_SCALE,
        &(RATE_SCALE + RATE_SCALE / 100_000_000),
    );
    s.close();
    s.exit(&w.creator, &(100 * ONE), &0);
    assert_eq!(s.snapshot().members, 0);
}

#[test]
fn a_stale_price_blocks_joining_but_not_leaving() {
    let w = World::new();
    let s = w.launch(w.carry(10_000, 0, 4_000));
    let user = w.user(200 * ONE);
    let shares = s.join(&user, &(100 * ONE), &0);
    w.b.set_rates(&w.usd.address, &(RATE_SCALE * 12 / 10), &RATE_SCALE);
    w.e.ledger().set_timestamp(w.e.ledger().timestamp() + 7_200);
    let join = s.try_join(&user, &(100 * ONE), &0);
    assert_eq!(join, Err(Ok(Error::NoPrice)));
    near(s.exit(&user, &shares, &0).base, 100 * ONE);
}

#[test]
fn a_full_pool_leaves_the_carry_smaller_instead_of_blocking() {
    let w = World::new();
    let s = w.launch(w.carry(10_000, 0, 4_000));
    w.a.stop_borrowing();
    let user = w.user(100 * ONE);
    s.join(&user, &(100 * ONE), &0);
    let snap = s.snapshot();
    assert_eq!((snap.debt, snap.ltv_bps), (20 * ONE, 2_000));
}

#[test]
fn a_price_move_cannot_change_the_value_of_principal() {
    let w = World::new();
    let s = w.launch(w.carry(10_000, 0, 4_000));
    w.a.set_price(&w.usd.address, &(ONE * 11 / 10));
    assert_eq!(s.snapshot().nav, 100 * ONE);
}

#[test]
fn anyone_can_reduce_debt_that_is_over_the_limit() {
    let w = World::new();
    let s = w.launch(w.carry(10_000, 0, 4_000));
    assert_eq!(s.try_deleverage(), Err(Ok(Error::Healthy)));
    w.a.set_price(&w.xlm.address, &(ONE * 3 / 10));
    assert!(s.snapshot().ltv_bps > 5_300);
    near(s.deleverage(), 12 * ONE);
    near(s.snapshot().ltv_bps as i128, 4_000);
}

// Rebalancing

#[test]
fn a_rebalance_moves_money_and_keeps_its_value() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    w.wait(3_600);
    s.rebalance(&w.plan(2_000, 7_000), &w.memo());
    let snap = s.snapshot();
    assert_eq!(snap.supplied, vec![&w.e, 20 * ONE, 70 * ONE]);
    assert_eq!((snap.idle, snap.nav), (10 * ONE, 100 * ONE));
}

#[test]
fn a_rebalance_can_open_resize_reverse_and_close_a_carry() {
    let w = World::new();
    let s = w.launch(w.plan(5_000, 5_000));
    let mut reversed = w.carry(0, 10_000, 2_000);
    reversed.carry = CarryPlan::On(Carry {
        borrow_from: 1,
        lend_to: 0,
        ltv_bps: 2_000,
    });
    for (plan, debt) in [
        (w.carry(10_000, 0, 5_000), 25 * ONE),
        (w.carry(4_000, 6_000, 5_000), 10 * ONE),
        (reversed, 10 * ONE),
        (w.plan(5_000, 5_000), 0),
    ] {
        w.wait(3_600);
        s.rebalance(&plan, &w.memo());
        let snap = s.snapshot();
        near(snap.debt, debt);
        near(snap.lent, debt);
        near(snap.nav, 100 * ONE);
    }
}

#[test]
fn a_carry_that_owes_more_than_it_has_cannot_be_dropped() {
    let w = World::new();
    let s = w.launch(w.carry(10_000, 0, 4_000));
    w.wait(3_600);
    w.a.set_rates(&w.usd.address, &RATE_SCALE, &(RATE_SCALE * 11 / 10));
    let drop = s.try_rebalance(&w.plan(10_000, 0), &w.memo());
    assert_eq!(drop, Err(Ok(Error::Underwater)));
    // Winding it down in place is still possible.
    s.rebalance(&w.carry(10_000, 0, 0), &w.memo());
    near(s.snapshot().debt, 2 * ONE);
}

#[test]
fn a_plan_must_obey_the_mandate() {
    let w = World::new();
    let mut mandate = w.mandate();
    mandate.max_weight_bps = 7_000;
    let s = w.deploy(mandate, w.plan(5_000, 5_000));
    w.wait(3_600);
    let mut same_venue = w.carry(5_000, 0, 1_000);
    same_venue.carry = CarryPlan::On(Carry {
        borrow_from: 0,
        lend_to: 0,
        ltv_bps: 1_000,
    });
    let mut short = w.plan(5_000, 0);
    short.weights = vec![&w.e, 5_000];
    for bad in [
        w.plan(7_001, 0),
        w.plan(6_000, 6_000),
        w.carry(5_000, 0, 5_001),
        w.carry(0, 5_000, 1_000),
        same_venue,
        short,
    ] {
        assert_eq!(s.try_rebalance(&bad, &w.memo()), Err(Ok(Error::BadPlan)));
    }
}

#[test]
fn rebalances_are_spaced_out() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    let early = s.try_rebalance(&w.plan(0, 10_000), &w.memo());
    assert_eq!(early, Err(Ok(Error::Cooldown)));
}

#[test]
fn only_the_operator_can_rebalance() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    w.wait(3_600);
    s.rebalance(&w.plan(0, 10_000), &w.memo());
    let signers: std::vec::Vec<Address> = w.e.auths().iter().map(|a| a.0.clone()).collect();
    assert_eq!(signers, [w.operator.clone()]);

    let next = Address::generate(&w.e);
    s.set_operator(&next);
    assert_eq!(s.snapshot().terms.operator, next);
    w.e.set_auths(&[]);
    assert!(s.try_rebalance(&w.plan(10_000, 0), &w.memo()).is_err());
}

#[test]
fn every_decision_is_stored_with_a_hash_of_its_evidence() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    let entry = s.decision(&0).unwrap();
    let hash: BytesN<32> = w.e.crypto().sha256(&entry.evidence).to_bytes();
    assert_eq!(entry.evidence_hash, hash);
    assert_eq!(entry.plan, w.plan(10_000, 0));
    assert_eq!(s.decision(&1), None);
}

/// The operator's memo says nothing about the market. The contract looks.
#[test]
fn a_decision_records_the_market_the_contract_saw() {
    let w = World::new();
    let s = w.launch(w.carry(6_000, 4_000, 4_000));
    let opening = s.decision(&0).unwrap().reading;
    assert_eq!((opening.value, opening.venues.len()), (0, 2));

    w.wait(3_600);
    s.rebalance(&w.plan(5_000, 5_000), &w.memo());
    let reading = s.decision(&1).unwrap().reading;
    assert_eq!(reading.value, 100 * ONE);
    assert_eq!((reading.base_price, reading.quote_price), (ONE / 2, ONE));
    let venue = reading.venues.get_unchecked(0);
    assert_eq!((venue.status, venue.take), (0, 1_000_000));
    let [xlm, usd] = [0, 1].map(|i| venue.reserves.get_unchecked(i));
    assert_eq!((xlm.target, xlm.c_factor), (7_000_000, 9_000_000));
    assert_eq!(usd.curve, vec![&w.e, 5_000, 300_000, 1_000_000, 10_000_000]);
}

/// Without this, a strategy would mistake its own deposit for the market's.
#[test]
fn a_reading_leaves_out_the_strategys_own_money() {
    let w = World::new();
    let s = w.launch(w.carry(6_000, 4_000, 4_000));
    // The pools say 1,000 of each. 60 and 40 XLM, and 12 USD, are ours.
    for pool in [&w.a, &w.b] {
        pool.set_totals(&w.xlm.address, &(1_000 * ONE), &(500 * ONE));
        pool.set_totals(&w.usd.address, &(1_000 * ONE), &(500 * ONE));
    }
    w.wait(3_600);
    s.rebalance(&w.plan(5_000, 5_000), &w.memo());
    let venues = s.decision(&1).unwrap().reading.venues;
    let amounts = |venue: u32, asset: u32| {
        let f = venues.get_unchecked(venue).reserves.get_unchecked(asset);
        (f.supplied / ONE, f.borrowed / ONE)
    };
    assert_eq!((amounts(0, 0), amounts(1, 0)), ((940, 500), (960, 500)));
    assert_eq!((amounts(0, 1), amounts(1, 1)), ((1_000, 488), (988, 500)));
}

#[test]
fn the_track_record_is_measured_and_bounded() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    for i in 1..=130 {
        w.a.set_rates(
            &w.xlm.address,
            &(RATE_SCALE + RATE_SCALE * i / 1_000),
            &RATE_SCALE,
        );
        w.wait(1_800);
        s.checkpoint();
    }
    let history = s.history();
    assert_eq!(history.len(), 120);
    let prices: std::vec::Vec<i128> = history.iter().map(|c| c.share_price).collect();
    assert!(prices.windows(2).all(|p| p[0] < p[1]));
    // Calling it again straight away replaces the last point.
    s.checkpoint();
    s.checkpoint();
    assert_eq!(s.history().len(), 120);
}

#[test]
fn bad_mandates_are_refused() {
    let w = World::new();
    let edits: [fn(&mut Mandate); 7] = [
        |m| m.max_ltv_bps = 6_001,
        |m| m.quote = None,
        |m| m.quote = Some(m.asset.clone()),
        |m| m.creator_fee_bps = 3_001,
        |m| m.min_deposit = 1,
        |m| m.venues = Vec::new(m.venues.env()),
        |m| m.venues.set(1, m.venues.get_unchecked(0)),
    ];
    for edit in edits {
        let mut mandate = w.mandate();
        edit(&mut mandate);
        assert_eq!(
            crate::rules::check_mandate(&mandate),
            Err(Error::BadMandate)
        );
    }
}

/// Contracts run natively here, so real instruction counts are higher. The
/// entry and byte counts are exact.
#[test]
fn the_heaviest_call_fits_in_a_transaction() {
    let w = World::new();
    let s = w.launch(w.carry(5_000, 5_000, 5_000));
    w.wait(3_600);
    let mut reversed = w.carry(5_000, 5_000, 5_000);
    reversed.carry = CarryPlan::On(Carry {
        borrow_from: 1,
        lend_to: 0,
        ltv_bps: 5_000,
    });
    let mut memo = w.memo();
    memo.evidence = Bytes::from_slice(&w.e, &[7; 4_096]);
    s.rebalance(&reversed, &memo);
    let used = w.e.cost_estimate().resources();
    assert!(used.instructions < 100_000_000, "{used:?}");
    assert!(used.disk_read_entries + used.memory_read_entries < 200);
    assert!(used.write_entries < 100, "{used:?}");
    assert!(used.write_bytes < 66_000, "{used:?}");
}

/// Entries an exit touches must not depend on how the carry is doing, or an exit
/// that was simulated a moment earlier fails on the ledger.
#[test]
fn an_exit_touches_the_same_entries_in_profit_and_in_loss() {
    let entries = |lent_rate: i128, owed_rate: i128| {
        let w = World::new();
        let s = w.launch(w.carry(10_000, 0, 4_000));
        let user = w.user(100 * ONE);
        let shares = s.join(&user, &(100 * ONE), &0);
        w.wait(5);
        w.b.set_rates(&w.usd.address, &lent_rate, &RATE_SCALE);
        w.a.set_rates(&w.usd.address, &RATE_SCALE, &owed_rate);
        s.exit(&user, &shares, &0);
        let used = w.e.cost_estimate().resources();
        (
            used.disk_read_entries,
            used.memory_read_entries,
            used.write_entries,
        )
    };
    let (even, up) = (RATE_SCALE, RATE_SCALE + RATE_SCALE / 1_000);
    let flat = entries(even, even);
    assert_eq!(entries(up, even), flat);
    assert_eq!(entries(even, up), flat);
}
