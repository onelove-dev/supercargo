//! Random sequences of everything people, the agent and the market can do.
//!
//! The other tests check cases we thought of. These look for the ones we did
//! not: after every step, nobody may have gained at somebody else's cost.
use proptest::prelude::{prop, prop_oneof, proptest, Just, ProptestConfig};
use proptest::strategy::Strategy as _;

use super::*;

const PEOPLE: usize = 4;
/// Rounding always favours the strategy, by at most a few units per transfer.
const ROUNDING: i128 = 40;

#[derive(Clone, Debug)]
enum Step {
    Join {
        who: usize,
        amount: i128,
    },
    Exit {
        who: usize,
        share_bps: u32,
    },
    Rebalance {
        a: u32,
        b: u32,
        carry: Option<(u32, u32)>,
    },
    /// Interest since the last step, in parts per 100,000, per pool and asset.
    Interest([i128; 4]),
    /// The price of the deposit asset, in cents.
    Price(i128),
    Deleverage,
    Checkpoint,
}

fn step() -> impl proptest::strategy::Strategy<Value = Step> {
    prop_oneof![
        4 => (0..PEOPLE, ONE..10_000 * ONE).prop_map(|(who, amount)| Step::Join { who, amount }),
        4 => (0..PEOPLE, 1..=10_000u32).prop_map(|(who, share_bps)| Step::Exit { who, share_bps }),
        3 => (0..=10_000u32, 0..=10_000u32, prop::option::of((0..2u32, 0..=6_000u32)))
            .prop_map(|(a, b, carry)| Step::Rebalance { a, b, carry }),
        3 => prop::array::uniform4(0..500i128).prop_map(Step::Interest),
        1 => (40..=60i128).prop_map(Step::Price),
        1 => Just(Step::Deleverage),
        1 => Just(Step::Checkpoint),
    ]
}

struct Voyage<'a> {
    w: World<'a>,
    s: StrategyClient<'a>,
    people: std::vec::Vec<Address>,
    price: i128,
}

impl Voyage<'_> {
    fn refresh_prices(&self) {
        for pool in [&self.w.a, &self.w.b] {
            pool.set_price(&self.w.xlm.address, &(self.price * ONE / 100));
            pool.set_price(&self.w.usd.address, &ONE);
        }
        self.w
            .feed
            .set(&symbol_short!("XLM"), &(self.price * ONE / 100));
        self.w.feed.set(&symbol_short!("USD"), &ONE);
    }

    fn pass_time(&self) {
        let now = self.w.e.ledger().timestamp();
        self.w.e.ledger().set_timestamp(now + 3_600);
        self.refresh_prices();
    }

    fn take(&mut self, step: &Step) {
        self.pass_time();
        let before = self.s.snapshot();
        let floor = match step {
            Step::Join { who, amount } => {
                let who = &self.people[*who];
                StellarAssetClient::new(&self.w.e, &self.w.xlm.address).mint(who, amount);
                self.s.join(who, amount, &0);
                before.nav + amount
            }
            Step::Exit { who, share_bps } => self.exit(*who, *share_bps, before.nav),
            Step::Rebalance { a, b, carry } => {
                self.rebalance(*a, *b, *carry);
                before.nav
            }
            Step::Interest(parts) => {
                self.earn(parts);
                return;
            }
            Step::Price(cents) => {
                self.price = *cents;
                self.refresh_prices();
                return;
            }
            Step::Deleverage => {
                let done = self.s.try_deleverage();
                assert!(matches!(done, Ok(_) | Err(Ok(Error::Healthy))), "{done:?}");
                before.nav
            }
            Step::Checkpoint => {
                self.s.checkpoint();
                before.nav
            }
        };
        let after = self.s.snapshot().nav;
        assert!(
            after >= floor - ROUNDING,
            "{step:?} left {after}, not {floor}"
        );
    }

    /// Returns what must be left for those who stay.
    fn exit(&self, who: usize, share_bps: u32, nav: i128) -> i128 {
        let who = &self.people[who];
        let shares = self.s.member(who).shares * share_bps as i128 / 10_000;
        if shares == 0 {
            return nav;
        }
        let total = self.s.snapshot().total_shares;
        let paid_before = self.w.xlm.balance(who);
        match self.s.try_exit(who, &shares, &0) {
            Ok(payout) => {
                let payout = payout.unwrap();
                assert_eq!(self.w.xlm.balance(who) - paid_before, payout.base);
                let worth = payout.base + payout.quote * 100 / self.price;
                let part = nav * shares / total;
                assert!(worth <= part + ROUNDING, "paid {worth} for {part}");
                nav - nav * shares / total
            }
            Err(Ok(Error::DustLeft | Error::BondLocked)) => nav,
            other => panic!("could not leave: {other:?}"),
        }
    }

    fn rebalance(&self, a: u32, b: u32, carry: Option<(u32, u32)>) {
        let mut plan = self.w.plan(a, b);
        if let Some((borrow_from, ltv_bps)) = carry {
            plan.carry = CarryPlan::On(Carry {
                borrow_from,
                lend_to: 1 - borrow_from,
                ltv_bps,
            });
        }
        let m = self.s.snapshot().mandate;
        let allowed = a + b <= 10_000
            && a.max(b) <= m.max_weight_bps
            && carry.is_none_or(|(from, ltv)| ltv <= m.max_ltv_bps && [a, b][from as usize] > 0);
        match self.s.try_rebalance(&plan, &self.w.memo()) {
            Ok(_) => assert!(allowed, "accepted {plan:?}"),
            Err(Ok(Error::BadPlan)) => assert!(!allowed, "refused {plan:?}"),
            Err(Ok(Error::Underwater)) => {}
            other => panic!("could not rebalance: {other:?}"),
        }
    }

    fn earn(&self, parts: &[i128; 4]) {
        let grow = |rate: i128, part: i128| rate + rate * part / 100_000;
        for (i, pool) in [&self.w.a, &self.w.b].into_iter().enumerate() {
            let xlm = pool.get_reserve(&self.w.xlm.address).data;
            pool.set_rates(
                &self.w.xlm.address,
                &grow(xlm.b_rate, parts[i]),
                &xlm.d_rate,
            );
            // Loans grow at their own pace, so a carry can win or lose.
            let usd = pool.get_reserve(&self.w.usd.address).data;
            let (lent, owed) = (parts[2 + i], parts[3 - i]);
            let rates = (grow(usd.b_rate, lent), grow(usd.d_rate, owed));
            pool.set_rates(&self.w.usd.address, &rates.0, &rates.1);
        }
    }

    fn check(&self) {
        let snap = self.s.snapshot();
        let shares = |who: &Address| self.s.member(who).shares;
        let everyone = self.people.iter().chain([&self.w.creator]);
        assert_eq!(everyone.map(shares).sum::<i128>(), snap.total_shares);
        for token in [&self.w.xlm, &self.w.usd] {
            assert_eq!(token.balance(&self.w.operator), 0);
            self.can_pay_what_it_owes(token);
        }
    }

    fn can_pay_what_it_owes(&self, token: &TokenClient) {
        let everyone = self.people.iter();
        let owed: i128 = everyone
            .chain([&self.w.creator, &self.w.protocol])
            .map(|who| self.s.owed(who, &token.address))
            .sum();
        assert!(token.balance(&self.s.address) >= owed);
    }

    fn everyone_leaves(&self) {
        self.pass_time();
        self.s.close();
        for who in self.people.iter().chain([&self.w.creator]) {
            let shares = self.s.member(who).shares;
            if shares > 0 {
                self.s.exit(who, &shares, &0);
            }
        }
        let snap = self.s.snapshot();
        assert_eq!((snap.total_shares, snap.members), (0, 0));
        for token in [&self.w.xlm, &self.w.usd] {
            self.can_pay_what_it_owes(token);
        }
    }
}

fn play(steps: &[Step]) {
    let w = World::new();
    let mut mandate = w.mandate();
    mandate.max_weight_bps = 8_000;
    let address = w.deploy(mandate, w.carry(6_000, 4_000, 4_000)).address;
    let s = StrategyClient::new(&w.e, &address);
    StellarAssetClient::new(&w.e, &w.xlm.address).mint(&w.creator, &(100 * ONE));
    s.join(&w.creator, &(100 * ONE), &0);
    let people = (0..PEOPLE).map(|_| Address::generate(&w.e)).collect();
    let mut voyage = Voyage {
        s,
        w,
        people,
        price: 50,
    };
    for step in steps {
        voyage.take(step);
        voyage.check();
    }
    voyage.everyone_leaves();
}

/// 64 random histories, in four tests so that they run side by side.
macro_rules! nobody_gains_at_the_cost_of_others {
    ($($name:ident)*) => {
        proptest! {
            #![proptest_config(ProptestConfig {
                cases: 16,
                failure_persistence: None,
                ..ProptestConfig::default()
            })]
            $(
                #[test]
                fn $name(steps in prop::collection::vec(step(), 1..24)) {
                    play(&steps);
                }
            )*
        }
    };
}
nobody_gains_at_the_cost_of_others! {
    nobody_gains_1
    nobody_gains_2
    nobody_gains_3
    nobody_gains_4
}
