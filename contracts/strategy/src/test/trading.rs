//! Swaps, liquidity and arbitrage.
use supercargo_interfaces::exchange::{Kind, Market};
use supercargo_mock_pool::exchange::{
    aquarius::{MockAquarius, MockAquariusClient},
    soroswap::{MockSoroswap, MockSoroswapClient},
};

use super::*;

/// The usual world, with two exchanges that sell 1 USD for 2 XLM.
pub struct Sea<'a> {
    pub w: World<'a>,
    pub aqua: MockAquariusClient<'a>,
    soro: MockSoroswapClient<'a>,
}

const AQUA: u32 = 0;
const SORO: u32 = 1;

impl Sea<'_> {
    pub fn new() -> Self {
        let w = World::new();
        let e = w.e.clone();
        let (x, u) = (w.xlm.address.clone(), w.usd.address.clone());
        let (first, second) = if x < u { (x, u) } else { (u, x) };
        let share = e.register_stellar_asset_contract_v2(Address::generate(&e));
        let id = e.register(
            MockAquarius,
            (vec![&e, first.clone(), second.clone()], share.address()),
        );
        StellarAssetClient::new(&e, &share.address()).set_admin(&id);
        let aqua = MockAquariusClient::new(&e, &id);
        let id = e.register(MockSoroswap, (first.clone(), second));
        let soro = MockSoroswapClient::new(&e, &id);
        let sea = Sea { w, aqua, soro };

        let whale = Address::generate(&e);
        let (base, quote) = (200_000 * ONE, 100_000 * ONE);
        sea.mint(&whale, base, quote);
        let (a, b) = if first == sea.w.xlm.address {
            (base, quote)
        } else {
            (quote, base)
        };
        let desired = vec![&e, a as u128, b as u128];
        sea.aqua.deposit(&whale, &desired, &1);
        sea.mint(&sea.soro.address, base, quote);
        sea.soro.deposit(&whale);
        sea
    }

    pub fn mint(&self, who: &Address, base: i128, quote: i128) {
        StellarAssetClient::new(&self.w.e, &self.w.xlm.address).mint(who, &base);
        StellarAssetClient::new(&self.w.e, &self.w.usd.address).mint(who, &quote);
    }

    pub fn mandate(&self) -> Mandate {
        let market = |kind, pool: &Address| Market {
            kind,
            pool: pool.clone(),
        };
        Mandate {
            markets: vec![
                &self.w.e,
                market(Kind::Aquarius, &self.aqua.address),
                market(Kind::Soroswap, &self.soro.address),
            ],
            max_lp_bps: 8_000,
            max_gap_bps: 200,
            arbitrage: true,
            ..self.w.mandate()
        }
    }

    pub fn plan(&self, a: u32, aqua: u32, soro: u32) -> Plan {
        Plan {
            liquidity: vec![&self.w.e, aqua, soro],
            ..self.w.plan(a, 0)
        }
    }

    pub fn launch(&self, mandate: Mandate, plan: Plan) -> StrategyClient<'_> {
        let s = self.w.deploy(mandate, plan);
        self.mint(&self.w.creator, 100 * ONE, 0);
        s.join(&self.w.creator, &(100 * ONE), &0);
        s
    }

    /// Somebody trades on Soroswap and moves its price.
    fn push_soroswap(&self, sells_base: i128) {
        let whale = Address::generate(&self.w.e);
        self.mint(&self.soro.address, sells_base, 0);
        let (r0, r1) = self.soro.get_reserves();
        let first = self.soro.token_0() == self.w.xlm.address;
        let (ri, ro) = if first { (r0, r1) } else { (r1, r0) };
        let paid = sells_base - (sells_base * 3 + 999) / 1_000;
        let out = paid * ro / (ri + paid);
        let (a, b) = if first { (0, out) } else { (out, 0) };
        self.soro.swap(&a, &b, &whale);
    }
}

fn close(a: i128, b: i128, bps: i128) {
    assert!((a - b).abs() * 10_000 <= b * bps, "{a} is not close to {b}");
}

#[test]
fn a_deposit_becomes_loans_and_liquidity() {
    let sea = Sea::new();
    let s = sea.launch(sea.mandate(), sea.plan(5_000, 3_000, 2_000));
    let snap = s.snapshot();
    assert_eq!(snap.supplied, vec![&sea.w.e, 50 * ONE, 0]);
    close(snap.liquidity.get_unchecked(AQUA), 30 * ONE, 50);
    close(snap.liquidity.get_unchecked(SORO), 20 * ONE, 50);
    close(snap.nav, 100 * ONE, 20);
}

#[test]
fn leaving_pays_the_deposit_asset_back() {
    let sea = Sea::new();
    let s = sea.launch(sea.mandate(), sea.plan(2_000, 4_000, 4_000));
    let user = sea.w.user(1_000 * ONE);
    let before = s.snapshot();
    let price = |snap: &supercargo_interfaces::strategy::Snapshot| {
        snap.nav * 1_000_000_000 / snap.total_shares
    };
    let shares = s.join(&user, &(1_000 * ONE), &0);
    // The newcomer paid for their own trades.
    assert!(price(&s.snapshot()) >= price(&before) - 1);
    let payout = s.exit(&user, &shares, &0);
    close(payout.base, 1_000 * ONE, 100);
    assert_eq!((payout.quote, sea.w.usd.balance(&user)), (0, 0));
    assert_eq!(sea.w.xlm.balance(&user), payout.base);

    s.close();
    let all = s.member(&sea.w.creator).shares;
    s.exit(&sea.w.creator, &all, &0);
    let end = s.snapshot();
    assert_eq!((end.members, end.total_shares), (0, 0));
}

#[test]
fn a_stopped_exchange_cannot_hold_a_member_back() {
    let sea = Sea::new();
    let s = sea.launch(sea.mandate(), sea.plan(5_000, 5_000, 0));
    let user = sea.w.user(100 * ONE);
    let shares = s.join(&user, &(100 * ONE), &0);
    sea.aqua.stop_trading();
    let payout = s.exit(&user, &shares, &0);
    close(payout.base, 75 * ONE, 50);
    // The rest is paid in the other asset, worth the same.
    assert_eq!(sea.w.usd.balance(&user), payout.quote);
    close(payout.quote * 2, 25 * ONE, 100);
}

#[test]
fn an_operator_can_move_between_loans_and_liquidity() {
    let sea = Sea::new();
    let s = sea.launch(sea.mandate(), sea.plan(10_000, 0, 0));
    for (plan, lent, aqua, soro) in [
        (sea.plan(4_000, 6_000, 0), 40, 60, 0),
        (sea.plan(4_000, 1_000, 5_000), 40, 10, 50),
        (sea.plan(10_000, 0, 0), 100, 0, 0),
    ] {
        sea.w.wait(3_600);
        s.rebalance(&plan, &sea.w.memo());
        let snap = s.snapshot();
        close(snap.supplied.get_unchecked(0), lent * ONE, 100);
        for (market, value) in [(AQUA, aqua), (SORO, soro)] {
            close(snap.liquidity.get_unchecked(market), value * ONE, 100);
        }
    }
    close(s.snapshot().nav, 100 * ONE, 100);
}

#[test]
fn the_creators_mix_is_kept() {
    let sea = Sea::new();
    let mandate = Mandate {
        min_lp_bps: 3_000,
        max_lp_bps: 6_000,
        ..sea.mandate()
    };
    let s = sea.launch(mandate, sea.plan(5_000, 5_000, 0));
    sea.w.wait(3_600);
    for plan in [sea.plan(8_000, 2_000, 0), sea.plan(1_000, 4_000, 3_000)] {
        let refused = s.try_rebalance(&plan, &sea.w.memo());
        assert_eq!(refused, Err(Ok(Error::BadPlan)));
    }
}

#[test]
fn liquidity_and_a_loan_cannot_be_mixed() {
    let sea = Sea::new();
    let s = sea.launch(sea.mandate(), sea.plan(10_000, 0, 0));
    sea.w.wait(3_600);
    let plan = Plan {
        weights: vec![&sea.w.e, 5_000, 0],
        liquidity: vec![&sea.w.e, 1_000, 0],
        ..sea.w.carry(0, 0, 1_000)
    };
    let refused = s.try_rebalance(&plan, &sea.w.memo());
    assert_eq!(refused, Err(Ok(Error::BadPlan)));
}

#[test]
fn it_does_not_trade_at_a_disputed_price() {
    let sea = Sea::new();
    let s = sea.launch(sea.mandate(), sea.plan(10_000, 0, 0));
    sea.w.wait(3_600);
    let plan = sea.plan(5_000, 5_000, 0);
    let refused = |s: &StrategyClient| s.try_rebalance(&plan, &sea.w.memo());

    // The oracle says something else than both pools.
    sea.w.feed.set(&symbol_short!("XLM"), &(ONE * 6 / 10));
    assert_eq!(refused(&s), Err(Ok(Error::PriceDisputed)));
    sea.w.feed.set(&symbol_short!("XLM"), &(ONE / 2));

    // Aquarius agrees with the oracle, but no second pool backs it.
    sea.push_soroswap(20_000 * ONE);
    assert_eq!(refused(&s), Err(Ok(Error::PriceDisputed)));

    // The oracle has gone quiet.
    sea.w
        .e
        .ledger()
        .set_timestamp(sea.w.e.ledger().timestamp() + 1_801);
    assert_eq!(refused(&s), Err(Ok(Error::NoPrice)));
}

#[test]
fn a_trade_too_big_for_the_pool_is_refused() {
    let sea = Sea::new();
    let s = sea.launch(sea.mandate(), sea.plan(5_000, 5_000, 0));
    let whale = sea.w.user(100_000 * ONE);
    let refused = s.try_join(&whale, &(100_000 * ONE), &0);
    assert!(refused.is_err());
    assert_eq!(sea.w.xlm.balance(&whale), 100_000 * ONE);
}

#[test]
fn pushing_a_pool_does_not_change_the_value() {
    let sea = Sea::new();
    let s = sea.launch(sea.mandate(), sea.plan(5_000, 0, 5_000));
    let before = s.snapshot().nav;
    sea.push_soroswap(100_000 * ONE);
    let after = s.snapshot().nav;
    assert!(after >= before);
    // Only the fee of that trade was earned.
    close(after, before, 20);
}

#[test]
fn arbitrage_keeps_the_difference() {
    let sea = Sea::new();
    let s = sea.launch(sea.mandate(), sea.plan(10_000, 0, 0));
    // Make USD cheap on Soroswap by buying XLM there.
    let whale = Address::generate(&sea.w.e);
    sea.mint(&sea.soro.address, 0, 10_000 * ONE);
    let (r0, r1) = sea.soro.get_reserves();
    let first = sea.soro.token_0() == sea.w.usd.address;
    let (ri, ro) = if first { (r0, r1) } else { (r1, r0) };
    let paid = 9_970 * ONE;
    let out = paid * ro / (ri + paid);
    let (a, b) = if first { (0, out) } else { (out, 0) };
    sea.soro.swap(&a, &b, &whale);

    let before = s.snapshot();
    let profit = s.arbitrage(&0, &SORO, &AQUA, &(50 * ONE), &ONE);
    let after = s.snapshot();
    assert!(profit > 5 * ONE);
    assert!((after.nav - before.nav - profit).abs() <= 5);
    assert_eq!((after.trades, after.trade_profit), (1, profit));
    let trade = s.trades().get_unchecked(0);
    assert_eq!((trade.buy, trade.sell), (SORO, AQUA));

    // The other way round loses money, so it does not happen.
    let lost = s.try_arbitrage(&0, &AQUA, &SORO, &(50 * ONE), &1);
    assert_eq!(lost, Err(Ok(Error::NoProfit)));
    assert_eq!(s.snapshot().nav, after.nav);
}

#[test]
fn arbitrage_needs_permission() {
    let sea = Sea::new();
    let mandate = Mandate {
        arbitrage: false,
        ..sea.mandate()
    };
    let s = sea.launch(mandate, sea.plan(10_000, 0, 0));
    let refused = s.try_arbitrage(&0, &SORO, &AQUA, &ONE, &1);
    assert_eq!(refused, Err(Ok(Error::TradeNotAllowed)));
}

#[test]
fn only_the_operator_can_ask_for_arbitrage() {
    let sea = Sea::new();
    let s = sea.launch(sea.mandate(), sea.plan(10_000, 0, 0));
    sea.w.e.set_auths(&[]);
    assert!(s.try_arbitrage(&0, &SORO, &AQUA, &ONE, &1).is_err());
}

#[test]
fn a_mandate_must_name_two_markets_that_trade_its_assets() {
    let sea = Sea::new();
    let mut one = sea.mandate();
    one.markets.pop_back();
    assert_eq!(crate::rules::check_mandate(&one), Err(Error::BadMandate));

    let mut wide = sea.mandate();
    wide.max_gap_bps = 801;
    assert_eq!(crate::rules::check_mandate(&wide), Err(Error::BadMandate));
    assert_eq!(crate::rules::check_mandate(&sea.mandate()), Ok(()));
}

#[test]
fn trading_fits_in_a_transaction() {
    let sea = Sea::new();
    let s = sea.launch(sea.mandate(), sea.plan(2_000, 4_000, 4_000));
    sea.w.wait(3_600);
    s.rebalance(&sea.plan(4_000, 0, 6_000), &sea.w.memo());
    let used = sea.w.e.cost_estimate().resources();
    assert!(used.instructions < 200_000_000, "{used:?}");
}
