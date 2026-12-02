//! Attempts to break the settler: wrong signers, wrong accounts, wrong timing,
//! replays and bond theft. Every case here must fail (or leave funds unmoved).

mod common;

use anchor_lang::{prelude::Pubkey, InstructionData, ToAccountMetas};
use common::*;
use settler::{Comparator, Outcome, SourceKind};
use solana_sdk::{instruction::Instruction, signature::Signer};

/// Market past expiry with a funded proposer and disputer.
fn expired() -> (Env, Pubkey, Pubkey) {
    let mut e = Env::new();
    let p = e.user(100 * USDC).pubkey();
    let d = e.user(100 * USDC).pubkey();
    e.warp_past_expiry();
    (e, p, d)
}

fn disputed() -> (Env, Pubkey, Pubkey) {
    let (mut e, p, d) = expired();
    e.propose_yes(&p).unwrap();
    let ix = e.dispute_ix(&d, Outcome::No, [9; 32]);
    e.send(&d, ix).unwrap();
    (e, p, d)
}

fn fund(e: &mut Env, k: &Pubkey) {
    e.svm.airdrop(k, 1_000_000_000).unwrap();
}

// ---- register_market ------------------------------------------------------

#[test]
fn only_the_market_creator_can_register() {
    let mut e = Env::bare(Spec::default());
    let attacker = solana_sdk::signature::Keypair::new().pubkey();
    fund(&mut e, &attacker);
    let ix = e.register_ix_with(e.args(), attacker);
    assert!(e.send(&attacker, ix).is_err());
}

#[test]
fn register_rejects_bad_rules() {
    let cases: Vec<(&str, Box<dyn Fn(&mut settler::RegisterMarketArgs)>)> = vec![
        (
            "one source",
            Box::new(|a| a.sources = vec![SourceKind::PythPush]),
        ),
        (
            "duplicate sources",
            Box::new(|a| a.sources = vec![SourceKind::PythPush, SourceKind::PythPush]),
        ),
        ("zero strike", Box::new(|a| a.strike_e6 = 0)),
        ("zero bond", Box::new(|a| a.bond_amount = 0)),
        ("window too short", Box::new(|a| a.dispute_window_secs = 5)),
        (
            "window too long",
            Box::new(|a| a.dispute_window_secs = 30 * 24 * 3600),
        ),
        ("zero tolerance", Box::new(|a| a.tolerance_bps = 0)),
        ("huge tolerance", Box::new(|a| a.tolerance_bps = 9_000)),
        ("expiry in the past", Box::new(|a| a.end_ts = 1)),
        ("empty underlying", Box::new(|a| a.underlying = [0; 16])),
        ("non-ascii underlying", Box::new(|a| a.underlying[0] = 0xff)),
        (
            "duplicate resolver",
            Box::new(|a| {
                let r = a.resolver_set[0];
                a.resolver_set[1] = r;
            }),
        ),
        (
            "default resolver",
            Box::new(|a| a.resolver_set[2] = Pubkey::default()),
        ),
    ];
    for (label, mutate) in cases {
        let mut e = Env::bare(Spec::default());
        let mut args = e.args();
        mutate(&mut args);
        let ix = e.register_ix_with(args, e.creator);
        let c = e.creator;
        assert!(e.send(&c, ix).is_err(), "rules must be rejected: {label}");
    }
}

#[test]
fn a_market_cannot_be_registered_twice() {
    let mut e = Env::new();
    let ix = e.register_ix();
    let c = e.creator;
    assert!(e.send(&c, ix).is_err());
}

// ---- propose --------------------------------------------------------------

#[test]
fn cannot_propose_before_expiry() {
    let mut e = Env::new();
    let p = e.user(100 * USDC).pubkey();
    assert!(e.propose_yes(&p).is_err());
    assert!(e.settlement().is_none());
}

#[test]
fn cannot_propose_an_outcome_that_contradicts_the_attested_prices() {
    let (mut e, p, _) = expired();
    // Prices are above the strike, but the proposer claims NO.
    let ix = e.propose_ix(&p, Outcome::No, 105 * USDC, 105_100_000, [0; 32]);
    assert!(e.send(&p, ix).is_err());
    assert_eq!(e.usdc_of(&p), 100 * USDC, "no bond taken on failure");
}

#[test]
fn cannot_propose_zero_prices() {
    let (mut e, p, _) = expired();
    let ix = e.propose_ix(&p, Outcome::No, 0, 0, [0; 32]);
    assert!(e.send(&p, ix).is_err());
}

#[test]
fn cannot_propose_twice() {
    let (mut e, p, d) = expired();
    e.propose_yes(&p).unwrap();
    assert!(
        e.propose_yes(&d).is_err(),
        "second proposal must fail while one is live"
    );
    assert_eq!(e.balance(&e.bond_vault_pda()), 5 * USDC);
}

#[test]
fn cannot_propose_without_enough_bond() {
    let mut e = Env::new();
    let poor = e.user(USDC).pubkey(); // bond is 5 USDC
    e.warp_past_expiry();
    assert!(e.propose_yes(&poor).is_err());
}

#[test]
fn cannot_propose_after_the_market_is_resolved() {
    let mut e = Env::new();
    e.settle_yes_undisputed();
    let late = e.user(100 * USDC).pubkey();
    assert!(e.propose_yes(&late).is_err());
}

// ---- dispute --------------------------------------------------------------

#[test]
fn cannot_dispute_without_a_proposal() {
    let (mut e, _, d) = expired();
    let ix = e.dispute_ix(&d, Outcome::No, [1; 32]);
    assert!(e.send(&d, ix).is_err());
}

#[test]
fn cannot_dispute_after_the_window() {
    let (mut e, p, d) = expired();
    e.propose_yes(&p).unwrap();
    let t = e.now() + e.spec.dispute_window_secs; // window is [proposed, proposed+window)
    e.warp_to(t);
    let ix = e.dispute_ix(&d, Outcome::No, [1; 32]);
    assert!(e.send(&d, ix).is_err());
    assert_eq!(e.usdc_of(&d), 100 * USDC);
}

#[test]
fn can_dispute_in_the_last_second_of_the_window() {
    let (mut e, p, d) = expired();
    e.propose_yes(&p).unwrap();
    let t = e.now() + e.spec.dispute_window_secs - 1;
    e.warp_to(t);
    let ix = e.dispute_ix(&d, Outcome::No, [1; 32]);
    e.send(&d, ix)
        .expect("last second is still inside the window");
}

#[test]
fn dispute_must_propose_the_opposite_outcome() {
    let (mut e, p, d) = expired();
    e.propose_yes(&p).unwrap();
    let ix = e.dispute_ix(&d, Outcome::Yes, [1; 32]);
    assert!(e.send(&d, ix).is_err());
}

#[test]
fn proposer_cannot_dispute_themselves() {
    let (mut e, p, _) = expired();
    e.propose_yes(&p).unwrap();
    let ix = e.dispute_ix(&p, Outcome::No, [1; 32]);
    assert!(e.send(&p, ix).is_err());
}

#[test]
fn cannot_dispute_twice() {
    let (mut e, _p, _d) = disputed();
    let third = e.user(100 * USDC).pubkey();
    let ix = e.dispute_ix(&third, Outcome::No, [2; 32]);
    assert!(e.send(&third, ix).is_err());
    assert_eq!(
        e.balance(&e.bond_vault_pda()),
        10 * USDC,
        "only two bonds in the vault"
    );
}

// ---- finalize -------------------------------------------------------------

#[test]
fn cannot_finalize_twice() {
    let mut e = Env::new();
    let proposer = e.settle_yes_undisputed();
    let p = proposer.pubkey();
    let ix = e.finalize_ix(&p, &p);
    assert!(e.send(&p, ix).is_err());
    assert_eq!(e.usdc_of(&p), 100 * USDC, "bond must not be paid out twice");
}

#[test]
fn cannot_finalize_without_a_proposal() {
    let (mut e, p, _) = expired();
    let ix = e.finalize_ix(&p, &p);
    assert!(e.send(&p, ix).is_err());
}

#[test]
fn finalize_cannot_redirect_the_bond_to_someone_else() {
    let (mut e, p, d) = expired();
    e.propose_yes(&p).unwrap();
    let t = e.now() + e.spec.dispute_window_secs;
    e.warp_to(t);
    // Attacker passes their own token account as the "proposer" refund target.
    let ix = e.finalize_ix(&d, &d);
    assert!(e.send(&d, ix).is_err());
    assert_eq!(e.usdc_of(&d), 100 * USDC);
    assert!(!e.pm_market().resolved);
}

#[test]
fn finalize_requires_the_caller_to_sign() {
    let (mut e, p, _) = expired();
    e.propose_yes(&p).unwrap();
    let t = e.now() + e.spec.dispute_window_secs;
    e.warp_to(t);
    let mut ix = e.finalize_ix(&p, &p);
    ix.accounts[0].is_signer = false; // caller does not sign...
    let other_fee_payer = e.user(0).pubkey(); // ...and is not the fee payer either
    assert!(e.send(&other_fee_payer, ix).is_err());
}

#[test]
fn finalize_rejects_a_fake_pm_amm_program() {
    let (mut e, p, _) = expired();
    e.propose_yes(&p).unwrap();
    let t = e.now() + e.spec.dispute_window_secs;
    e.warp_to(t);
    let mut ix = e.finalize_ix(&p, &p);
    let last = ix.accounts.len() - 1;
    ix.accounts[last].pubkey = Pubkey::new_unique(); // pm_amm_program
    assert!(e.send(&p, ix).is_err());
}

// ---- escalate -------------------------------------------------------------

#[test]
fn escalate_needs_two_distinct_resolvers_from_the_set() {
    let (mut e, p, d) = disputed();
    let outsider = solana_sdk::signature::Keypair::new().pubkey();
    let (r0, r1) = (e.resolvers[0].pubkey(), e.resolvers[1].pubkey());
    for k in [&outsider, &r0] {
        fund(&mut e, k);
    }
    // One resolver signing twice.
    let ix = e.escalate_ix(&r0, &r0, Outcome::Yes, &p, Some(&d));
    assert!(e.send(&r0, ix).is_err(), "same resolver twice");
    // Resolver + outsider.
    let ix = e.escalate_ix(&r0, &outsider, Outcome::Yes, &p, Some(&d));
    assert!(
        e.send(&r0, ix).is_err(),
        "outsider is not in the resolver set"
    );
    // Two outsiders.
    let other = solana_sdk::signature::Keypair::new().pubkey();
    let ix = e.escalate_ix(&outsider, &other, Outcome::Yes, &p, Some(&d));
    assert!(e.send(&outsider, ix).is_err());
    // Second resolver does not sign.
    let mut ix = e.escalate_ix(&r0, &r1, Outcome::Yes, &p, Some(&d));
    ix.accounts[1].is_signer = false;
    assert!(e.send(&r0, ix).is_err(), "both resolvers must sign");

    assert!(!e.pm_market().resolved);
    assert_eq!(e.balance(&e.bond_vault_pda()), 10 * USDC, "bonds untouched");
}

#[test]
fn escalate_rejects_a_swapped_winner_account() {
    let (mut e, p, d) = disputed();
    let (ra, rb) = (e.resolvers[0].pubkey(), e.resolvers[1].pubkey());
    fund(&mut e, &ra);
    let thief = e.user(0).pubkey();
    // Disputer wins, but the attacker substitutes their own account for the disputer's.
    let mut ix = e.escalate_ix(&ra, &rb, Outcome::No, &p, Some(&d));
    let idx = ix
        .accounts
        .iter()
        .position(|m| m.pubkey == ata(&d, &e.mint))
        .unwrap();
    ix.accounts[idx].pubkey = ata(&thief, &e.mint);
    assert!(e.send(&ra, ix).is_err());
    assert_eq!(e.usdc_of(&thief), 0);
}

#[test]
fn escalate_requires_the_disputer_account_when_the_disputer_wins() {
    let (mut e, p, _d) = disputed();
    let (ra, rb) = (e.resolvers[0].pubkey(), e.resolvers[1].pubkey());
    fund(&mut e, &ra);
    let ix = e.escalate_ix(&ra, &rb, Outcome::No, &p, None);
    assert!(e.send(&ra, ix).is_err());
    assert!(!e.pm_market().resolved);
}

#[test]
fn escalate_cannot_run_on_agreeing_undisputed_proposal() {
    let (mut e, p, _) = expired();
    e.propose_yes(&p).unwrap();
    let (ra, rb) = (e.resolvers[0].pubkey(), e.resolvers[1].pubkey());
    fund(&mut e, &ra);
    let ix = e.escalate_ix(&ra, &rb, Outcome::No, &p, None);
    assert!(
        e.send(&ra, ix).is_err(),
        "resolvers cannot override an agreeing, undisputed proposal"
    );
}

#[test]
fn escalate_cannot_run_twice() {
    let (mut e, p, d) = disputed();
    let (ra, rb) = (e.resolvers[0].pubkey(), e.resolvers[1].pubkey());
    fund(&mut e, &ra);
    let ix = e.escalate_ix(&ra, &rb, Outcome::Yes, &p, Some(&d));
    e.send(&ra, ix).unwrap();
    let ix = e.escalate_ix(&ra, &rb, Outcome::No, &p, Some(&d));
    assert!(e.send(&ra, ix).is_err());
    assert_eq!(e.pm_market().winning_side, 1, "first decision stands");
}

#[test]
fn escalate_without_a_proposal_fails() {
    let (mut e, p, d) = expired();
    let (ra, rb) = (e.resolvers[0].pubkey(), e.resolvers[1].pubkey());
    fund(&mut e, &ra);
    let ix = e.escalate_ix(&ra, &rb, Outcome::Yes, &p, Some(&d));
    assert!(e.send(&ra, ix).is_err());
}

// ---- refund_stalled -------------------------------------------------------

#[test]
fn cannot_refund_before_the_timeout() {
    let (mut e, p, d) = disputed();
    let t = e.now() + settler::ESCALATION_TIMEOUT_SECS - 1;
    e.warp_to(t);
    let ix = e.refund_ix(&d, &p, Some(&d));
    assert!(e.send(&d, ix).is_err());
    assert_eq!(e.balance(&e.bond_vault_pda()), 10 * USDC);
}

#[test]
fn cannot_refund_a_healthy_proposal() {
    let (mut e, p, _) = expired();
    e.propose_yes(&p).unwrap();
    let t = e.now() + settler::ESCALATION_TIMEOUT_SECS + 1;
    e.warp_to(t);
    let ix = e.refund_ix(&p, &p, None);
    assert!(
        e.send(&p, ix).is_err(),
        "agreeing, undisputed proposals use finalize"
    );
}

#[test]
fn refund_cannot_misdirect_bonds() {
    let (mut e, p, d) = disputed();
    let t = e.now() + settler::ESCALATION_TIMEOUT_SECS;
    e.warp_to(t);
    let thief = e.user(0).pubkey();
    let mut ix = e.refund_ix(&thief, &p, Some(&d));
    let idx = ix
        .accounts
        .iter()
        .position(|m| m.pubkey == ata(&d, &e.mint))
        .unwrap();
    ix.accounts[idx].pubkey = ata(&thief, &e.mint);
    assert!(e.send(&thief, ix).is_err());
    assert_eq!(e.usdc_of(&thief), 0);
}

// ---- pm-AMM authority -----------------------------------------------------

#[test]
fn nobody_can_resolve_the_pm_amm_market_directly() {
    let (mut e, p, _) = expired();
    let ix = Instruction {
        program_id: pk(PM_AMM_ID),
        accounts: settler::pm_amm::client::accounts::ResolveMarket {
            signer: p,
            market: e.market,
        }
        .to_account_metas(None),
        data: settler::pm_amm::client::args::ResolveMarket {
            winning_side: settler::pm_amm::types::Side::No,
        }
        .data(),
    };
    assert!(
        e.send(&p, ix).is_err(),
        "only the settler PDA is the authority"
    );
    assert!(!e.pm_market().resolved);
}

#[test]
fn rules_are_immutable_after_a_full_lifecycle() {
    let mut e = Env::new();
    let before = e.svm.get_account(&e.rules_pda()).unwrap().data;
    e.settle_yes_undisputed();
    let after = e.svm.get_account(&e.rules_pda()).unwrap().data;
    assert_eq!(before, after, "no instruction may modify the rules account");
    let _ = Comparator::Above;
}
