//! Probe: can the settler PDA create a pm-AMM market and later resolve it via CPI?
//!
//! Runs the REAL pm-AMM and Metaplex binaries (dumped from devnet, see
//! tests/fixtures/README.md) inside LiteSVM, plus the settler built with
//! `cargo build-sbf`.

use anchor_lang::{
    prelude::Pubkey, AccountDeserialize, InstructionData, ToAccountMetas,
};
use litesvm::LiteSVM;
use litesvm_token::CreateMint;
use settler::pm_amm;
use solana_sdk::{
    clock::Clock,
    compute_budget::ComputeBudgetInstruction,
    instruction::Instruction,
    signature::{Keypair, Signer},
    system_program,
    transaction::Transaction,
};
use std::{path::PathBuf, str::FromStr};

const PM_AMM_ID: &str = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
const MPL_METADATA_ID: &str = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
const TOKEN_PROGRAM: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const RENT_SYSVAR: &str = "SysvarRent111111111111111111111111111111111";

fn pk(s: &str) -> Pubkey {
    Pubkey::from_str(s).unwrap()
}

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)
}

fn settler_so() -> PathBuf {
    if let Ok(p) = std::env::var("SETTLER_SO") {
        return PathBuf::from(p);
    }
    let target = std::env::var("CARGO_TARGET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target"));
    target.join("deploy/settler.so")
}

struct Env {
    svm: LiteSVM,
    payer: Keypair,
    mint: Pubkey,
    authority: Pubkey,
    market_id: u64,
    market: Pubkey,
    end_ts: i64,
}

fn send(svm: &mut LiteSVM, payer: &Keypair, ix: Instruction) -> Result<(), String> {
    let ixs = [ComputeBudgetInstruction::set_compute_unit_limit(1_400_000), ix];
    let tx = Transaction::new_signed_with_payer(&ixs, Some(&payer.pubkey()), &[payer], svm.latest_blockhash());
    let r = svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")));
    svm.expire_blockhash();
    r
}

fn setup() -> Env {
    let mut svm = LiteSVM::new();
    svm.add_program_from_file(pk(PM_AMM_ID), fixture("pm_amm.so")).expect("load pm_amm.so");
    svm.add_program_from_file(pk(MPL_METADATA_ID), fixture("mpl_token_metadata.so")).expect("load mpl");
    svm.add_program_from_file(settler::ID, settler_so()).expect("load settler.so (run cargo build-sbf)");

    let payer = Keypair::new();
    svm.airdrop(&payer.pubkey(), 100_000_000_000).unwrap();
    let mint = CreateMint::new(&mut svm, &payer).decimals(6).send().unwrap();

    let (authority, _) = Pubkey::find_program_address(&[settler::AUTHORITY_SEED], &settler::ID);
    // The PDA pays pm-AMM rent for market/mint/vault accounts.
    svm.airdrop(&authority, 5_000_000_000).unwrap();

    let now = svm.get_sysvar::<Clock>().unix_timestamp;
    let market_id = 1u64;
    let (market, _) = Pubkey::find_program_address(&[b"market", &market_id.to_le_bytes()], &pk(PM_AMM_ID));
    Env { svm, payer, mint, authority, market_id, market, end_ts: now + 600 }
}

fn market_pdas(market: &Pubkey) -> (Pubkey, Pubkey, Pubkey) {
    let p = pk(PM_AMM_ID);
    let (yes, _) = Pubkey::find_program_address(&[b"yes_mint", market.as_ref()], &p);
    let (no, _) = Pubkey::find_program_address(&[b"no_mint", market.as_ref()], &p);
    let (vault, _) = Pubkey::find_program_address(&[b"vault", market.as_ref()], &p);
    (yes, no, vault)
}

fn metadata_pda(mint: &Pubkey) -> Pubkey {
    let mpl = pk(MPL_METADATA_ID);
    Pubkey::find_program_address(&[b"metadata", mpl.as_ref(), mint.as_ref()], &mpl).0
}

fn create_market_ix(e: &Env) -> Instruction {
    let (yes, no, vault) = market_pdas(&e.market);
    Instruction {
        program_id: settler::ID,
        accounts: settler::accounts::CreateMarket {
            authority: e.authority,
            market: e.market,
            collateral_mint: e.mint,
            yes_mint: yes,
            no_mint: no,
            vault,
            yes_metadata: metadata_pda(&yes),
            no_metadata: metadata_pda(&no),
            token_metadata_program: pk(MPL_METADATA_ID),
            system_program: system_program::ID,
            token_program: pk(TOKEN_PROGRAM),
            rent: pk(RENT_SYSVAR),
            pm_amm_program: pk(PM_AMM_ID),
        }
        .to_account_metas(None),
        data: settler::instruction::CreateMarket {
            market_id: e.market_id,
            end_ts: e.end_ts,
            name: "BALLASTLINE PROBE".to_string(),
            initial_price_bps: 5_000,
        }
        .data(),
    }
}

fn resolve_via_settler_ix(e: &Env, side: pm_amm::types::Side) -> Instruction {
    Instruction {
        program_id: settler::ID,
        accounts: settler::accounts::ResolveProbe {
            authority: e.authority,
            market: e.market,
            pm_amm_program: pk(PM_AMM_ID),
        }
        .to_account_metas(None),
        data: settler::instruction::ResolveProbe { winning_side: side }.data(),
    }
}

fn read_market(e: &Env) -> pm_amm::accounts::Market {
    let acct = e.svm.get_account(&e.market).expect("market account exists");
    assert_eq!(acct.owner, pk(PM_AMM_ID), "market must be owned by pm-AMM");
    pm_amm::accounts::Market::try_deserialize(&mut acct.data.as_slice()).expect("decode market")
}

fn warp_to(e: &mut Env, ts: i64) {
    let mut clock = e.svm.get_sysvar::<Clock>();
    clock.unix_timestamp = ts;
    e.svm.set_sysvar(&clock);
}

#[test]
fn settler_pda_creates_market_and_resolves_it_via_cpi() {
    let mut e = setup();

    // 1. Settler creates the market through CPI; the PDA must end up as authority.
    let ix = create_market_ix(&e);
    send(&mut e.svm, &e.payer, ix).expect("create_market via CPI should succeed");
    let m = read_market(&e);
    assert_eq!(m.authority, e.authority, "market.authority must be the settler PDA");
    assert!(!m.resolved);

    // 2. Resolving before expiry must fail even with the right authority.
    let ix = resolve_via_settler_ix(&e, pm_amm::types::Side::Yes);
    assert!(send(&mut e.svm, &e.payer, ix).is_err(), "resolve before end_ts must fail");
    assert!(!read_market(&e).resolved);

    // 3. After expiry the PDA-signed CPI resolves the market.
    let t = e.end_ts + 1;
    warp_to(&mut e, t);
    let ix = resolve_via_settler_ix(&e, pm_amm::types::Side::Yes);
    send(&mut e.svm, &e.payer, ix).expect("resolve_market via PDA CPI should succeed");
    let m = read_market(&e);
    assert!(m.resolved, "market must be resolved");
    assert_eq!(m.winning_side, 1, "stored as 1 = Yes (0 = unresolved)");
}

#[test]
fn a_non_authority_cannot_resolve_directly() {
    let mut e = setup();
    let ix = create_market_ix(&e);
    send(&mut e.svm, &e.payer, ix).expect("create");
    let t = e.end_ts + 1;
    warp_to(&mut e, t);

    // Control: the payer (not the PDA) calls pm-AMM directly. This must fail,
    // otherwise the CPI success above proves nothing.
    let ix = Instruction {
        program_id: pk(PM_AMM_ID),
        accounts: pm_amm::client::accounts::ResolveMarket { signer: e.payer.pubkey(), market: e.market }
            .to_account_metas(None),
        data: pm_amm::client::args::ResolveMarket { winning_side: pm_amm::types::Side::No }.data(),
    };
    assert!(send(&mut e.svm, &e.payer, ix).is_err(), "non-authority resolve must be rejected");
    assert!(!read_market(&e).resolved);
}

#[test]
fn resolving_no_stores_winning_side_two() {
    let mut e = setup();
    let ix = create_market_ix(&e);
    send(&mut e.svm, &e.payer, ix).expect("create");
    let t = e.end_ts + 1;
    warp_to(&mut e, t);
    let ix = resolve_via_settler_ix(&e, pm_amm::types::Side::No);
    send(&mut e.svm, &e.payer, ix).expect("resolve No via PDA CPI");
    let m = read_market(&e);
    assert!(m.resolved);
    assert_eq!(m.winning_side, 2, "stored as 2 = No");
}
