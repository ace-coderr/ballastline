//! Happy paths and the resolution routes of the settler, against the real pm-AMM.

mod common;

use common::*;
use settler::{Comparator, Outcome, SourceKind, Status};
use solana_sdk::signature::Signer;

#[test]
fn register_makes_the_pda_the_market_authority_and_stores_rules() {
    let e = Env::new();
    let m = e.pm_market();
    assert_eq!(
        m.authority, e.authority,
        "market.authority must be the settler PDA"
    );
    assert!(!m.resolved);
    assert_eq!(m.end_ts, e.end_ts);

    let r = e.rules();
    assert_eq!(r.pm_market, e.market);
    assert_eq!(r.collateral_mint, e.mint);
    assert_eq!(r.strike_e6, 100 * USDC);
    assert_eq!(r.comparator, Comparator::Above);
    assert_eq!(r.expiry_ts, e.end_ts);
    assert_eq!(r.bond_amount, 5 * USDC);
    assert_eq!(r.resolver_set, e.resolver_keys());
    assert!(!r.same_venue_only, "Phoenix + Pyth is cross-venue");
    assert_eq!(&r.underlying[..4], b"GOLD");
}

#[test]
fn phoenix_only_sources_are_flagged_as_same_venue() {
    let spec = Spec {
        sources: vec![SourceKind::PhoenixMark, SourceKind::PhoenixIndex],
        ..Spec::default()
    };
    let e = Env::with_spec(spec);
    assert!(e.rules().same_venue_only);
}

#[test]
fn undisputed_proposal_finalizes_and_returns_the_bond() {
    let mut e = Env::new();
    let proposer = e.user(100 * USDC);
    let p = proposer.pubkey();
    e.warp_past_expiry();

    e.propose_yes(&p).expect("propose");
    assert_eq!(e.usdc_of(&p), 95 * USDC, "bond escrowed");
    assert_eq!(e.balance(&e.bond_vault_pda()), 5 * USDC);
    let s = e.settlement().unwrap();
    assert_eq!(s.status, Status::Proposed);
    assert!(s.sources_agree);

    // Too early: the dispute window is still open.
    let ix = e.finalize_ix(&p, &p);
    assert!(
        e.send(&p, ix).is_err(),
        "finalize inside the window must fail"
    );
    assert!(!e.pm_market().resolved);

    let t = e.now() + e.spec.dispute_window_secs;
    e.warp_to(t);
    let ix = e.finalize_ix(&p, &p);
    e.send(&p, ix).expect("finalize");

    let m = e.pm_market();
    assert!(m.resolved);
    assert_eq!(m.winning_side, 1, "stored as 1 = Yes");
    assert_eq!(e.usdc_of(&p), 100 * USDC, "bond returned in full");
    assert_eq!(e.balance(&e.bond_vault_pda()), 0);
    assert_eq!(e.settlement().unwrap().status, Status::Finalized);
}

#[test]
fn below_comparator_resolves_yes_when_price_is_under_the_strike() {
    let mut e = Env::with_spec(Spec {
        comparator: Comparator::Below,
        ..Spec::default()
    });
    let proposer = e.user(100 * USDC);
    let p = proposer.pubkey();
    e.warp_past_expiry();
    // 99.0 and 99.1 are below the 100.0 strike, so "Below" => YES.
    let ix = e.propose_ix(&p, Outcome::Yes, 99 * USDC, 99_100_000, [1; 32]);
    e.send(&p, ix).expect("propose");
    let t = e.now() + e.spec.dispute_window_secs;
    e.warp_to(t);
    let ix = e.finalize_ix(&p, &p);
    e.send(&p, ix).expect("finalize");
    assert_eq!(e.pm_market().winning_side, 1);
}

#[test]
fn disputed_and_resolvers_side_with_the_proposer() {
    let mut e = Env::new();
    let proposer = e.user(100 * USDC);
    let disputer = e.user(100 * USDC);
    let (p, d) = (proposer.pubkey(), disputer.pubkey());
    let universe = [p, d];
    let before = e.total_usdc(&universe);
    e.warp_past_expiry();
    e.propose_yes(&p).unwrap();

    let ix = e.dispute_ix(&d, Outcome::No, [9; 32]);
    e.send(&d, ix).expect("dispute");
    let s = e.settlement().unwrap();
    assert_eq!(s.status, Status::Disputed);
    assert_eq!(s.disputer, Some(d));
    assert_eq!(
        e.balance(&e.bond_vault_pda()),
        10 * USDC,
        "both bonds escrowed"
    );

    // A disputed settlement can never be finalized permissionlessly.
    let t = e.now() + e.spec.dispute_window_secs;
    e.warp_to(t);
    let ix = e.finalize_ix(&p, &p);
    assert!(e.send(&p, ix).is_err());

    let (ra, rb) = (e.resolvers[0].pubkey(), e.resolvers[2].pubkey());
    e.svm.airdrop(&ra, 1_000_000_000).unwrap();
    let ix = e.escalate_ix(&ra, &rb, Outcome::Yes, &p, Some(&d));
    e.send(&ra, ix).expect("escalate");

    assert!(e.pm_market().resolved);
    assert_eq!(e.pm_market().winning_side, 1);
    assert_eq!(
        e.usdc_of(&p),
        105 * USDC,
        "proposer wins the disputer's bond"
    );
    assert_eq!(e.usdc_of(&d), 95 * USDC, "disputer is slashed");
    assert_eq!(e.balance(&e.bond_vault_pda()), 0);
    assert_eq!(e.total_usdc(&universe), before, "bonds are conserved");
    assert_eq!(e.settlement().unwrap().status, Status::Escalated);
}

#[test]
fn disputed_and_resolvers_side_with_the_disputer() {
    let mut e = Env::new();
    let proposer = e.user(100 * USDC);
    let disputer = e.user(100 * USDC);
    let (p, d) = (proposer.pubkey(), disputer.pubkey());
    let universe = [p, d];
    let before = e.total_usdc(&universe);
    e.warp_past_expiry();
    e.propose_yes(&p).unwrap();
    let ix = e.dispute_ix(&d, Outcome::No, [9; 32]);
    e.send(&d, ix).unwrap();

    let (ra, rb) = (e.resolvers[1].pubkey(), e.resolvers[2].pubkey());
    e.svm.airdrop(&ra, 1_000_000_000).unwrap();
    let ix = e.escalate_ix(&ra, &rb, Outcome::No, &p, Some(&d));
    e.send(&ra, ix).expect("escalate");

    assert_eq!(e.pm_market().winning_side, 2, "stored as 2 = No");
    assert_eq!(
        e.usdc_of(&d),
        105 * USDC,
        "disputer wins the proposer's bond"
    );
    assert_eq!(e.usdc_of(&p), 95 * USDC);
    assert_eq!(e.total_usdc(&universe), before);
}

#[test]
fn disagreeing_sources_block_finalize_and_need_the_resolvers() {
    let mut e = Env::new();
    let proposer = e.user(100 * USDC);
    let p = proposer.pubkey();
    e.warp_past_expiry();
    // 100.0 vs 110.0 is far outside the 50 bps tolerance.
    let ix = e.propose_ix(&p, Outcome::Yes, 100 * USDC, 110 * USDC, [3; 32]);
    e.send(&p, ix).expect("propose is allowed, but flagged");
    assert!(!e.settlement().unwrap().sources_agree);

    let t = e.now() + e.spec.dispute_window_secs + 10;
    e.warp_to(t);
    let ix = e.finalize_ix(&p, &p);
    assert!(
        e.send(&p, ix).is_err(),
        "auto-finalize is disabled when sources disagree"
    );

    let (ra, rb) = (e.resolvers[0].pubkey(), e.resolvers[1].pubkey());
    e.svm.airdrop(&ra, 1_000_000_000).unwrap();
    // Resolvers may pick either outcome; nobody is slashed.
    let ix = e.escalate_ix(&ra, &rb, Outcome::No, &p, None);
    e.send(&ra, ix).expect("escalate");
    assert_eq!(e.pm_market().winning_side, 2);
    assert_eq!(
        e.usdc_of(&p),
        100 * USDC,
        "proposer's bond returned, not slashed"
    );
}

#[test]
fn stalled_dispute_refunds_both_bonds_and_allows_a_fresh_proposal() {
    let mut e = Env::new();
    let proposer = e.user(100 * USDC);
    let disputer = e.user(100 * USDC);
    let (p, d) = (proposer.pubkey(), disputer.pubkey());
    e.warp_past_expiry();
    e.propose_yes(&p).unwrap();
    let ix = e.dispute_ix(&d, Outcome::No, [9; 32]);
    e.send(&d, ix).unwrap();

    // Too early.
    let ix = e.refund_ix(&d, &p, Some(&d));
    assert!(e.send(&d, ix).is_err());

    let t = e.now() + settler::ESCALATION_TIMEOUT_SECS;
    e.warp_to(t);
    let ix = e.refund_ix(&d, &p, Some(&d));
    e.send(&d, ix).expect("refund_stalled");
    assert_eq!(e.usdc_of(&p), 100 * USDC);
    assert_eq!(e.usdc_of(&d), 100 * USDC);
    assert!(e.settlement().is_none(), "settlement closed");
    assert_eq!(e.balance(&e.bond_vault_pda()), 0, "vault closed");
    assert!(!e.pm_market().resolved, "market still resolvable");

    // A new proposal can now be made and finalized.
    e.propose_yes(&p).expect("fresh proposal after refund");
    let t = e.now() + e.spec.dispute_window_secs;
    e.warp_to(t);
    let ix = e.finalize_ix(&p, &p);
    e.send(&p, ix).expect("finalize");
    assert!(e.pm_market().resolved);
}

#[test]
fn a_stale_source_blocks_finalize_even_when_prices_agree() {
    let mut e = Env::new();
    let proposer = e.user(100 * USDC);
    let p = proposer.pubkey();
    e.warp_past_expiry();
    // Prices agree (105.0 / 105.1) but the proposer attests that a source was stale.
    let ix = e.propose_ix_fresh(&p, Outcome::Yes, 105 * USDC, 105_100_000, false, [4; 32]);
    e.send(&p, ix)
        .expect("propose with stale sources is allowed, but flagged");
    let s = e.settlement().unwrap();
    assert!(s.sources_agree);
    assert!(!s.sources_fresh);

    let t = e.now() + e.spec.dispute_window_secs + 5;
    e.warp_to(t);
    let ix = e.finalize_ix(&p, &p);
    assert!(
        e.send(&p, ix).is_err(),
        "auto-finalize must be disabled on stale sources"
    );
    assert!(!e.pm_market().resolved);

    // The resolver set can settle it; the proposer's bond is returned, nobody slashed.
    let (ra, rb) = (e.resolvers[0].pubkey(), e.resolvers[1].pubkey());
    e.svm.airdrop(&ra, 1_000_000_000).unwrap();
    let ix = e.escalate_ix(&ra, &rb, Outcome::Yes, &p, None);
    e.send(&ra, ix)
        .expect("resolvers settle a stale-source market");
    assert!(e.pm_market().resolved);
    assert_eq!(e.usdc_of(&p), 100 * USDC);
    assert_eq!(e.balance(&e.bond_vault_pda()), 0);
}

#[test]
fn a_stale_proposal_can_be_disputed_like_any_other() {
    let mut e = Env::new();
    let proposer = e.user(100 * USDC);
    let disputer = e.user(100 * USDC);
    let (p, d) = (proposer.pubkey(), disputer.pubkey());
    e.warp_past_expiry();
    let ix = e.propose_ix_fresh(&p, Outcome::Yes, 105 * USDC, 105_100_000, false, [4; 32]);
    e.send(&p, ix).unwrap();
    let ix = e.dispute_ix(&d, Outcome::No, [9; 32]);
    e.send(&d, ix).expect("dispute a stale proposal");
    assert_eq!(e.settlement().unwrap().status, Status::Disputed);
}

#[test]
fn a_stale_proposal_refunds_after_the_timeout_if_resolvers_never_act() {
    let mut e = Env::new();
    let proposer = e.user(100 * USDC);
    let p = proposer.pubkey();
    e.warp_past_expiry();
    let ix = e.propose_ix_fresh(&p, Outcome::Yes, 105 * USDC, 105_100_000, false, [4; 32]);
    e.send(&p, ix).unwrap();
    let t = e.now() + settler::ESCALATION_TIMEOUT_SECS;
    e.warp_to(t);
    let ix = e.refund_ix(&p, &p, None);
    e.send(&p, ix).expect("refund_stalled on a stale proposal");
    assert_eq!(e.usdc_of(&p), 100 * USDC);
    assert!(e.settlement().is_none());
}

#[test]
fn full_trading_lifecycle_with_settler_resolution_and_claim() {
    use settler::pm_amm::types::SwapDirection;
    let mut e = Env::new();
    let (yes, no, _) = market_pdas(&e.market);
    let mint = e.mint;
    let authority = e.authority;
    e.create_ata(&authority, &mint); // creator-fee account owned by the PDA
    e.create_ata(&pk(PROTOCOL_DAO), &mint);

    let lp = e.user(1_000 * USDC);
    let trader = e.user(100 * USDC);
    for u in [&lp, &trader] {
        e.create_ata(&u.pubkey(), &yes);
        e.create_ata(&u.pubkey(), &no);
    }
    let ix = deposit_ix(&e, &lp.pubkey(), 500 * USDC);
    e.send(&lp.pubkey(), ix).expect("deposit liquidity");

    let ix = swap_ix(&e, &trader.pubkey(), SwapDirection::UsdcToYes, 10 * USDC, 1);
    e.send(&trader.pubkey(), ix).expect("buy YES protection");
    let yes_amount = e.balance(&ata(&trader.pubkey(), &yes));
    assert!(yes_amount > 0);
    // 2% fee split 50/50 between the DAO and the PDA creator.
    assert_eq!(e.usdc_of(&e.authority), USDC / 10);
    assert_eq!(e.usdc_of(&pk(PROTOCOL_DAO)), USDC / 10);

    let _proposer = e.settle_yes_undisputed();
    assert!(e.pm_market().resolved);

    let usdc_before = e.usdc_of(&trader.pubkey());
    let ix = claim_ix(&e, &trader.pubkey(), yes_amount);
    e.send(&trader.pubkey(), ix).expect("claim winnings");
    assert_eq!(
        e.usdc_of(&trader.pubkey()),
        usdc_before + yes_amount,
        "each winning token pays exactly 1 USDC (same 6 decimals)"
    );
}
