//! Attempts to drain a strategy with many moves, and the change of operator.
use super::{trading::Sea, *};

const DAY: u64 = 86_400;

/// A strategy with 10,000 XLM and the limits the website uses.
fn trader<'a>(sea: &'a Sea) -> StrategyClient<'a> {
    let mandate = Mandate {
        max_lp_bps: 6_000,
        max_gap_bps: 500,
        cooldown: 600,
        ..sea.mandate()
    };
    let s = sea.launch(mandate, sea.plan(10_000, 0, 0));
    let member = sea.w.user(9_900 * ONE);
    s.join(&member, &(9_900 * ONE), &0);
    s
}

/// Trade on Aquarius until USD costs `price_bps` of 2 XLM there.
fn push_aquarius(sea: &Sea, price_bps: i128) {
    let base_first = sea.aqua.get_tokens().get_unchecked(0) == sea.w.xlm.address;
    let r = sea.aqua.get_reserves();
    let (a, b) = (r.get_unchecked(0) as i128, r.get_unchecked(1) as i128);
    let (base, quote) = if base_first { (a, b) } else { (b, a) };
    let want = ((base * quote / 10_000 * (2 * price_bps)) as u128).isqrt() as i128;
    let (sells_base, amount) = if want > base {
        (true, want - base)
    } else {
        (false, base * quote / want - quote)
    };
    if amount > ONE {
        let thief = Address::generate(&sea.w.e);
        sea.mint(&thief, amount, amount);
        let (from, to) = if sells_base == base_first {
            (0, 1)
        } else {
            (1, 0)
        };
        sea.aqua.swap(&thief, &from, &to, &(amount as u128), &0);
    }
}

/// The operator makes the pool dear before the strategy buys and cheap before
/// it sells, again and again. Returns what members keep, in basis points.
fn drain(sea: &Sea, s: &StrategyClient, push_bps: i128, moves: u32, every: u64) -> i128 {
    let start = s.snapshot().nav;
    let mut buying = true;
    for _ in 0..moves {
        sea.w.wait(every);
        push_aquarius(sea, 10_000 + if buying { push_bps } else { -push_bps });
        let plan = if buying {
            sea.plan(4_000, 6_000, 0)
        } else {
            sea.plan(10_000, 0, 0)
        };
        if s.try_rebalance(&plan, &sea.w.memo()).is_ok() {
            buying = !buying;
        }
    }
    s.snapshot().nav * 10_000 / start
}

/// A day of moves, as often as the rules allow.
fn a_day_of_draining(push_bps: i128) {
    let sea = Sea::new();
    let s = trader(&sea);
    let kept = drain(&sea, &s, push_bps, 144, 600);
    assert!(kept >= 9_800, "pushing {push_bps} left {kept}");
}

// One test each, so that they run side by side.
#[test]
fn a_day_of_needless_moves_costs_little() {
    a_day_of_draining(0);
}

#[test]
fn a_day_of_small_pushes_cannot_drain_it() {
    a_day_of_draining(50);
}

#[test]
fn a_day_of_medium_pushes_cannot_drain_it() {
    a_day_of_draining(100);
}

#[test]
fn a_day_of_large_pushes_cannot_drain_it() {
    a_day_of_draining(300);
}

#[test]
fn a_patient_operator_cannot_drain_it_either() {
    let sea = Sea::new();
    let s = trader(&sea);
    let kept = drain(&sea, &s, 100, 60, DAY);
    // Ten percent for life, of a value that shrinks along the way.
    assert!((9_000..9_200).contains(&kept), "{kept}");
    let safety = s.safety();
    assert!(safety.total_loss_ppm > 90_000, "{safety:?}");
    assert!(safety.total_loss_ppm <= safety.max_total_loss_ppm);

    // Waiting does not help any more, and everyone can still leave.
    let value = s.snapshot().nav;
    assert_eq!(drain(&sea, &s, 100, 10, 30 * DAY), 10_000);
    assert!(s.snapshot().nav >= value);
    s.close();
    let all = s.member(&sea.w.creator).shares;
    assert!(s.exit(&sea.w.creator, &all, &0).base > 85 * ONE);
}

#[test]
fn the_allowance_refills_evenly_and_the_total_does_not() {
    let sea = Sea::new();
    let s = trader(&sea);
    sea.w.wait(600);
    push_aquarius(&sea, 10_100);
    s.rebalance(&sea.plan(4_000, 6_000, 0), &sea.w.memo());
    let first = s.safety();
    assert!(first.recent_loss_ppm > 2_500, "{first:?}");
    assert_eq!(first.recent_loss_ppm, first.total_loss_ppm);

    sea.w.wait(DAY / 10);
    let later = s.safety();
    assert_eq!(later.recent_loss_ppm, first.recent_loss_ppm - 1_000);
    assert_eq!(later.total_loss_ppm, first.total_loss_ppm);
    sea.w.wait(DAY);
    assert_eq!(s.safety().recent_loss_ppm, 0);
}

#[test]
fn moves_that_only_lend_do_not_count() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    for plan in [w.plan(0, 10_000), w.plan(3_333, 6_667)] {
        w.wait(3_600);
        s.rebalance(&plan, &w.memo());
    }
    assert_eq!(s.safety().total_loss_ppm, 0);
}

#[test]
fn a_new_operator_has_to_wait_a_day() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    let next = Address::generate(&w.e);
    let signer = |plan: Plan| {
        s.rebalance(&plan, &w.memo());
        w.e.auths()[0].0.clone()
    };
    s.set_operator(&next);
    let from = w.e.ledger().timestamp() + DAY;
    let safety = s.safety();
    assert_eq!(safety.next_operator, Some(next.clone()));
    assert_eq!(safety.takes_over_at, from);

    w.wait(DAY - 1);
    assert_eq!(s.snapshot().terms.operator, w.operator);
    assert_eq!(signer(w.plan(0, 10_000)), w.operator);
    w.wait(3_600);
    assert_eq!(s.snapshot().terms.operator, next);
    assert_eq!(s.safety().next_operator, None);
    assert_eq!(signer(w.plan(10_000, 0)), next);

    // Naming a third does not bring the first one back in the meantime.
    s.set_operator(&Address::generate(&w.e));
    assert_eq!(s.snapshot().terms.operator, next);
}

#[test]
fn a_change_of_operator_can_be_called_off() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    s.set_operator(&Address::generate(&w.e));
    w.wait(DAY / 2);
    s.set_operator(&w.operator);
    assert_eq!(s.safety().next_operator, None);
    w.wait(2 * DAY);
    assert_eq!(s.snapshot().terms.operator, w.operator);
}

#[test]
fn only_the_creator_names_the_operator() {
    let w = World::new();
    let s = w.launch(w.plan(10_000, 0));
    s.set_operator(&Address::generate(&w.e));
    assert_eq!(w.e.auths()[0].0, w.creator);
    w.e.set_auths(&[]);
    assert!(s.try_set_operator(&w.operator).is_err());
}
