//! Shared LiteSVM test setup: the REAL pm-AMM and Metaplex binaries plus the built settler.
//!
//! Signature verification is disabled so tests can act as the hard-coded
//! `MARKET_CREATOR` without its secret key. Signer *requirements* are still
//! enforced by the programs (they check the signer flags in the instruction).
#![allow(dead_code)]

use anchor_lang::{prelude::Pubkey, AccountDeserialize, InstructionData, ToAccountMetas};
use litesvm::LiteSVM;
use litesvm_token::{get_spl_account, spl_token, CreateAssociatedTokenAccount, CreateMint, MintTo};
use settler::{pm_amm, Comparator, Outcome, RegisterMarketArgs, SourceKind};
use solana_sdk::{
    clock::Clock,
    compute_budget::ComputeBudgetInstruction,
    instruction::Instruction,
    message::Message,
    signature::{Keypair, Signature, Signer},
    system_program,
    transaction::Transaction,
};
use std::{
    path::PathBuf,
    str::FromStr,
    sync::atomic::{AtomicU64, Ordering},
};

pub const PM_AMM_ID: &str = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
pub const MPL_METADATA_ID: &str = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
pub const TOKEN_PROGRAM: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
pub const ATA_PROGRAM: &str = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
pub const RENT_SYSVAR: &str = "SysvarRent111111111111111111111111111111111";
/// pm-AMM protocol DAO; its USDC ATA receives half of the 2% swap fee.
pub const PROTOCOL_DAO: &str = "4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph";
pub const USDC: u64 = 1_000_000;

pub fn pk(s: &str) -> Pubkey {
    Pubkey::from_str(s).unwrap()
}

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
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

static SIG_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Send `ix` with `fee_payer` as the only declared payer (no real signatures).
pub fn send(svm: &mut LiteSVM, fee_payer: &Pubkey, ix: Instruction) -> Result<(), String> {
    let ixs = [
        ComputeBudgetInstruction::set_compute_unit_limit(1_400_000),
        ix,
    ];
    let mut msg = Message::new(&ixs, Some(fee_payer));
    msg.recent_blockhash = svm.latest_blockhash();
    let mut tx = Transaction::new_unsigned(msg);
    // LiteSVM de-duplicates by first signature, so make each one unique.
    let mut sig = [0u8; 64];
    sig[..8].copy_from_slice(&SIG_COUNTER.fetch_add(1, Ordering::Relaxed).to_le_bytes());
    tx.signatures[0] = Signature::from(sig);
    let r = svm
        .send_transaction(tx)
        .map(|_| ())
        .map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")));
    svm.expire_blockhash();
    r
}

/// Tunable market rules (defaults: GOLD above 100.0, 2 sources, 2-minute window).
#[derive(Clone)]
pub struct Spec {
    pub market_id: u64,
    pub strike_e6: u64,
    pub comparator: Comparator,
    pub sources: Vec<SourceKind>,
    pub tolerance_bps: u16,
    pub dispute_window_secs: i64,
    pub bond: u64,
    pub end_in_secs: i64,
}

impl Default for Spec {
    fn default() -> Self {
        Spec {
            market_id: 1,
            strike_e6: 100 * USDC,
            comparator: Comparator::Above,
            sources: vec![SourceKind::PhoenixMark, SourceKind::PythPush],
            tolerance_bps: 50,
            dispute_window_secs: 120,
            bond: 5 * USDC,
            end_in_secs: 600,
        }
    }
}

pub struct Env {
    pub svm: LiteSVM,
    pub mint: Pubkey,
    pub mint_authority: Keypair,
    pub authority: Pubkey,
    pub creator: Pubkey,
    pub resolvers: [Keypair; 3],
    pub spec: Spec,
    pub market: Pubkey,
    pub end_ts: i64,
}

impl Env {
    pub fn new() -> Env {
        Env::with_spec(Spec::default())
    }

    /// Fresh chain with programs loaded, mint created and the market registered.
    pub fn with_spec(spec: Spec) -> Env {
        let mut e = Env::bare(spec);
        let ix = e.register_ix();
        let creator = e.creator;
        send(&mut e.svm, &creator, ix).expect("register_market");
        e
    }

    /// Everything except `register_market` itself.
    pub fn bare(spec: Spec) -> Env {
        let mut svm = LiteSVM::new().with_sigverify(false);
        svm.add_program_from_file(pk(PM_AMM_ID), fixture("pm_amm.so"))
            .expect("load pm_amm.so");
        svm.add_program_from_file(pk(MPL_METADATA_ID), fixture("mpl_token_metadata.so"))
            .expect("load mpl_token_metadata.so");
        svm.add_program_from_file(settler::ID, settler_so())
            .expect("load settler.so (run cargo build-sbf first)");

        let mint_authority = Keypair::new();
        svm.airdrop(&mint_authority.pubkey(), 100_000_000_000)
            .unwrap();
        let mint = CreateMint::new(&mut svm, &mint_authority)
            .decimals(6)
            .send()
            .unwrap();

        let creator = settler::MARKET_CREATOR;
        svm.airdrop(&creator, 100_000_000_000).unwrap();
        let (authority, _) = Pubkey::find_program_address(&[settler::AUTHORITY_SEED], &settler::ID);
        // The PDA pays pm-AMM rent for market/mint/vault accounts.
        svm.airdrop(&authority, 5_000_000_000).unwrap();

        let now = svm.get_sysvar::<Clock>().unix_timestamp;
        let (market, _) = Pubkey::find_program_address(
            &[b"market", &spec.market_id.to_le_bytes()],
            &pk(PM_AMM_ID),
        );
        let end_ts = now + spec.end_in_secs;
        Env {
            svm,
            mint,
            mint_authority,
            authority,
            creator,
            resolvers: [Keypair::new(), Keypair::new(), Keypair::new()],
            spec,
            market,
            end_ts,
        }
    }

    pub fn resolver_keys(&self) -> [Pubkey; 3] {
        [
            self.resolvers[0].pubkey(),
            self.resolvers[1].pubkey(),
            self.resolvers[2].pubkey(),
        ]
    }

    pub fn rules_pda(&self) -> Pubkey {
        Pubkey::find_program_address(&[settler::RULES_SEED, self.market.as_ref()], &settler::ID).0
    }

    pub fn settlement_pda(&self) -> Pubkey {
        Pubkey::find_program_address(
            &[settler::SETTLEMENT_SEED, self.market.as_ref()],
            &settler::ID,
        )
        .0
    }

    pub fn bond_vault_pda(&self) -> Pubkey {
        Pubkey::find_program_address(
            &[settler::BOND_VAULT_SEED, self.market.as_ref()],
            &settler::ID,
        )
        .0
    }

    pub fn args(&self) -> RegisterMarketArgs {
        let mut underlying = [0u8; 16];
        underlying[..4].copy_from_slice(b"GOLD");
        RegisterMarketArgs {
            market_id: self.spec.market_id,
            end_ts: self.end_ts,
            name: "GOLD ABOVE 100".to_string(),
            initial_price_bps: 5_000,
            underlying,
            strike_e6: self.spec.strike_e6,
            comparator: self.spec.comparator,
            sources: self.spec.sources.clone(),
            tolerance_bps: self.spec.tolerance_bps,
            dispute_window_secs: self.spec.dispute_window_secs,
            bond_amount: self.spec.bond,
            resolver_set: self.resolver_keys(),
        }
    }

    pub fn register_ix(&self) -> Instruction {
        self.register_ix_with(self.args(), self.creator)
    }

    pub fn register_ix_with(&self, args: RegisterMarketArgs, creator: Pubkey) -> Instruction {
        let (yes, no, vault) = market_pdas(&self.market);
        Instruction {
            program_id: settler::ID,
            accounts: settler::accounts::RegisterMarket {
                creator,
                authority: self.authority,
                market: self.market,
                collateral_mint: self.mint,
                yes_mint: yes,
                no_mint: no,
                vault,
                yes_metadata: metadata_pda(&yes),
                no_metadata: metadata_pda(&no),
                rules: self.rules_pda(),
                token_metadata_program: pk(MPL_METADATA_ID),
                system_program: system_program::ID,
                token_program: pk(TOKEN_PROGRAM),
                rent: pk(RENT_SYSVAR),
                pm_amm_program: pk(PM_AMM_ID),
            }
            .to_account_metas(None),
            data: settler::instruction::RegisterMarket { args }.data(),
        }
    }

    pub fn propose_ix(
        &self,
        proposer: &Pubkey,
        outcome: Outcome,
        a: u64,
        b: u64,
        hash: [u8; 32],
    ) -> Instruction {
        self.propose_ix_fresh(proposer, outcome, a, b, true, hash)
    }

    pub fn propose_ix_fresh(
        &self,
        proposer: &Pubkey,
        outcome: Outcome,
        a: u64,
        b: u64,
        fresh: bool,
        hash: [u8; 32],
    ) -> Instruction {
        Instruction {
            program_id: settler::ID,
            accounts: settler::accounts::Propose {
                proposer: *proposer,
                rules: self.rules_pda(),
                pm_market: self.market,
                authority: self.authority,
                collateral_mint: self.mint,
                settlement: self.settlement_pda(),
                bond_vault: self.bond_vault_pda(),
                proposer_token: ata(proposer, &self.mint),
                token_program: pk(TOKEN_PROGRAM),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: settler::instruction::Propose {
                outcome,
                price_a_e6: a,
                price_b_e6: b,
                sources_fresh: fresh,
                evidence_hash: hash,
            }
            .data(),
        }
    }

    pub fn dispute_ix(&self, disputer: &Pubkey, counter: Outcome, hash: [u8; 32]) -> Instruction {
        Instruction {
            program_id: settler::ID,
            accounts: settler::accounts::Dispute {
                disputer: *disputer,
                rules: self.rules_pda(),
                settlement: self.settlement_pda(),
                bond_vault: self.bond_vault_pda(),
                disputer_token: ata(disputer, &self.mint),
                token_program: pk(TOKEN_PROGRAM),
            }
            .to_account_metas(None),
            data: settler::instruction::Dispute {
                counter_outcome: counter,
                counter_evidence_hash: hash,
            }
            .data(),
        }
    }

    pub fn finalize_ix(&self, caller: &Pubkey, proposer: &Pubkey) -> Instruction {
        Instruction {
            program_id: settler::ID,
            accounts: settler::accounts::Finalize {
                caller: *caller,
                rules: self.rules_pda(),
                settlement: self.settlement_pda(),
                pm_market: self.market,
                authority: self.authority,
                bond_vault: self.bond_vault_pda(),
                proposer_token: ata(proposer, &self.mint),
                token_program: pk(TOKEN_PROGRAM),
                pm_amm_program: pk(PM_AMM_ID),
            }
            .to_account_metas(None),
            data: settler::instruction::Finalize {}.data(),
        }
    }

    pub fn escalate_ix(
        &self,
        a: &Pubkey,
        b: &Pubkey,
        outcome: Outcome,
        proposer: &Pubkey,
        disputer: Option<&Pubkey>,
    ) -> Instruction {
        Instruction {
            program_id: settler::ID,
            accounts: settler::accounts::EscalateResolve {
                resolver_a: *a,
                resolver_b: *b,
                rules: self.rules_pda(),
                settlement: self.settlement_pda(),
                pm_market: self.market,
                authority: self.authority,
                bond_vault: self.bond_vault_pda(),
                proposer_token: ata(proposer, &self.mint),
                disputer_token: disputer.map(|d| ata(d, &self.mint)),
                token_program: pk(TOKEN_PROGRAM),
                pm_amm_program: pk(PM_AMM_ID),
            }
            .to_account_metas(None),
            data: settler::instruction::EscalateResolve { outcome }.data(),
        }
    }

    pub fn refund_ix(
        &self,
        caller: &Pubkey,
        proposer: &Pubkey,
        disputer: Option<&Pubkey>,
    ) -> Instruction {
        Instruction {
            program_id: settler::ID,
            accounts: settler::accounts::RefundStalled {
                caller: *caller,
                rules: self.rules_pda(),
                settlement: self.settlement_pda(),
                bond_vault: self.bond_vault_pda(),
                proposer_token: ata(proposer, &self.mint),
                disputer_token: disputer.map(|d| ata(d, &self.mint)),
                token_program: pk(TOKEN_PROGRAM),
            }
            .to_account_metas(None),
            data: settler::instruction::RefundStalled {}.data(),
        }
    }

    pub fn pm_market(&self) -> pm_amm::accounts::Market {
        let acct = self
            .svm
            .get_account(&self.market)
            .expect("market account exists");
        assert_eq!(acct.owner, pk(PM_AMM_ID), "market must be owned by pm-AMM");
        pm_amm::accounts::Market::try_deserialize(&mut acct.data.as_slice()).expect("decode market")
    }

    pub fn rules(&self) -> settler::MarketRules {
        let acct = self
            .svm
            .get_account(&self.rules_pda())
            .expect("rules account exists");
        settler::MarketRules::try_deserialize(&mut acct.data.as_slice()).expect("decode rules")
    }

    pub fn settlement(&self) -> Option<settler::Settlement> {
        let acct = self.svm.get_account(&self.settlement_pda())?;
        if acct.data.is_empty() {
            return None;
        }
        settler::Settlement::try_deserialize(&mut acct.data.as_slice()).ok()
    }

    pub fn warp_to(&mut self, ts: i64) {
        let mut clock = self.svm.get_sysvar::<Clock>();
        clock.unix_timestamp = ts;
        self.svm.set_sysvar(&clock);
    }

    pub fn warp_past_expiry(&mut self) {
        let t = self.end_ts + 1;
        self.warp_to(t);
    }

    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    pub fn balance(&self, token_account: &Pubkey) -> u64 {
        // Closed accounts (pm-AMM and the settler close token accounts) read as zero.
        match self.svm.get_account(token_account) {
            Some(a) if !a.data.is_empty() => {
                get_spl_account::<spl_token::state::Account>(&self.svm, token_account)
                    .map(|t| t.amount)
                    .unwrap_or(0)
            }
            _ => 0,
        }
    }

    pub fn usdc_of(&self, owner: &Pubkey) -> u64 {
        self.balance(&ata(owner, &self.mint))
    }

    /// Wallet with SOL and a USDC token account holding `usdc_raw`.
    pub fn user(&mut self, usdc_raw: u64) -> Keypair {
        let user = Keypair::new();
        self.svm.airdrop(&user.pubkey(), 10_000_000_000).unwrap();
        let mint = self.mint;
        self.create_ata(&user.pubkey(), &mint);
        let auth = self.mint_authority.insecure_clone();
        let dest = ata(&user.pubkey(), &mint);
        MintTo::new(&mut self.svm, &auth, &mint, &dest, usdc_raw)
            .send()
            .expect("mint usdc");
        user
    }

    pub fn create_ata(&mut self, owner: &Pubkey, mint: &Pubkey) -> Pubkey {
        let payer = self.mint_authority.insecure_clone();
        CreateAssociatedTokenAccount::new(&mut self.svm, &payer, mint)
            .owner(owner)
            .send()
            .expect("create ata")
    }

    /// Total of every USDC token account the test knows about, for conservation checks.
    pub fn total_usdc(&self, owners: &[Pubkey]) -> u64 {
        let mut total: u64 = owners.iter().map(|o| self.usdc_of(o)).sum();
        total += self.balance(&self.bond_vault_pda());
        total
    }

    // --- scripted flows -----------------------------------------------------

    pub fn send(&mut self, fee_payer: &Pubkey, ix: Instruction) -> Result<(), String> {
        send(&mut self.svm, fee_payer, ix)
    }

    /// Honest proposal after expiry: prices 105.0 and 105.1 against a 100.0 "Above" strike.
    pub fn propose_yes(&mut self, proposer: &Pubkey) -> Result<(), String> {
        let ix = self.propose_ix(proposer, Outcome::Yes, 105 * USDC, 105_100_000, [7; 32]);
        self.send(proposer, ix)
    }

    /// register -> expire -> propose YES -> wait out the window -> finalize.
    pub fn settle_yes_undisputed(&mut self) -> Keypair {
        let proposer = self.user(100 * USDC);
        self.warp_past_expiry();
        self.propose_yes(&proposer.pubkey()).expect("propose");
        let t = self.now() + self.spec.dispute_window_secs;
        self.warp_to(t);
        let ix = self.finalize_ix(&proposer.pubkey(), &proposer.pubkey());
        self.send(&proposer.pubkey(), ix).expect("finalize");
        proposer
    }
}

pub fn market_pdas(market: &Pubkey) -> (Pubkey, Pubkey, Pubkey) {
    let p = pk(PM_AMM_ID);
    let (yes, _) = Pubkey::find_program_address(&[b"yes_mint", market.as_ref()], &p);
    let (no, _) = Pubkey::find_program_address(&[b"no_mint", market.as_ref()], &p);
    let (vault, _) = Pubkey::find_program_address(&[b"vault", market.as_ref()], &p);
    (yes, no, vault)
}

pub fn metadata_pda(mint: &Pubkey) -> Pubkey {
    let mpl = pk(MPL_METADATA_ID);
    Pubkey::find_program_address(&[b"metadata", mpl.as_ref(), mint.as_ref()], &mpl).0
}

pub fn ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[owner.as_ref(), pk(TOKEN_PROGRAM).as_ref(), mint.as_ref()],
        &pk(ATA_PROGRAM),
    )
    .0
}

// --- pm-AMM instructions used to trade the market ---------------------------

pub fn deposit_ix(e: &Env, lp: &Pubkey, amount: u64) -> Instruction {
    let (_, _, vault) = market_pdas(&e.market);
    let p = pk(PM_AMM_ID);
    let (lp_position, _) =
        Pubkey::find_program_address(&[b"lp", e.market.as_ref(), lp.as_ref()], &p);
    Instruction {
        program_id: p,
        accounts: pm_amm::client::accounts::DepositLiquidity {
            signer: *lp,
            market: e.market,
            collateral_mint: e.mint,
            vault,
            user_collateral: ata(lp, &e.mint),
            lp_position,
            system_program: system_program::ID,
            token_program: pk(TOKEN_PROGRAM),
        }
        .to_account_metas(None),
        data: pm_amm::client::args::DepositLiquidity { amount }.data(),
    }
}

pub fn swap_ix(
    e: &Env,
    trader: &Pubkey,
    direction: pm_amm::types::SwapDirection,
    amount_in: u64,
    min_output: u64,
) -> Instruction {
    let (yes, no, vault) = market_pdas(&e.market);
    Instruction {
        program_id: pk(PM_AMM_ID),
        accounts: pm_amm::client::accounts::Swap {
            signer: *trader,
            market: e.market,
            collateral_mint: e.mint,
            yes_mint: yes,
            no_mint: no,
            vault,
            user_collateral: ata(trader, &e.mint),
            user_yes: ata(trader, &yes),
            user_no: ata(trader, &no),
            dao_usdc: ata(&pk(PROTOCOL_DAO), &e.mint),
            creator_usdc: Some(ata(&e.authority, &e.mint)),
            token_program: pk(TOKEN_PROGRAM),
        }
        .to_account_metas(None),
        data: pm_amm::client::args::Swap {
            direction,
            amount_in,
            min_output,
        }
        .data(),
    }
}

pub fn claim_ix(e: &Env, user: &Pubkey, amount: u64) -> Instruction {
    let (yes, no, vault) = market_pdas(&e.market);
    Instruction {
        program_id: pk(PM_AMM_ID),
        accounts: pm_amm::client::accounts::ClaimWinnings {
            signer: *user,
            market: e.market,
            collateral_mint: e.mint,
            yes_mint: yes,
            no_mint: no,
            vault,
            user_yes: ata(user, &yes),
            user_no: ata(user, &no),
            user_collateral: ata(user, &e.mint),
            token_program: pk(TOKEN_PROGRAM),
        }
        .to_account_metas(None),
        data: pm_amm::client::args::ClaimWinnings { amount }.data(),
    }
}
