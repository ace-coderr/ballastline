//! Ballastline Settler.
//!
//! Becomes the `authority` (through a PDA) of every Ballastline market on the
//! pm-AMM and resolves each market through a bonded, disputable process whose
//! rules are fixed when the market is created.
//!
//! Lifecycle: `register_market` -> (expiry) -> `propose` -> `dispute`? ->
//! `finalize` (undisputed) | `escalate_resolve` (disputed, or sources disagree)
//! | `refund_stalled` (resolvers never act).

use anchor_lang::prelude::*;
use anchor_spl::token::{self, CloseAccount, Mint, Token, TokenAccount, Transfer};

pub mod error;
pub mod state;

pub use error::SettlerError;
pub use state::*;

declare_id!("CgUmirq6x7UarksmdamirY1x7JrVkcdKaFSwzNkT2Fh6");

// Typed CPI client generated from idls/pm_amm.json (pm-AMM by PREDICT).
declare_program!(pm_amm);

/// Seed of the single PDA that is `authority` of every Ballastline market.
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const RULES_SEED: &[u8] = b"rules";
pub const SETTLEMENT_SEED: &[u8] = b"settlement";
pub const BOND_VAULT_SEED: &[u8] = b"bond_vault";

/// The only key allowed to register markets (the factory automation key).
/// It controls WHICH markets exist and their rules, never how they resolve.
/// Rotating it requires a redeploy; documented in the README.
pub const MARKET_CREATOR: Pubkey = pubkey!("5TcWbm5YGY7sB1hCuuswUhjKkG5Gxag3ERuxwBKoY1Gd");

pub const MIN_DISPUTE_WINDOW_SECS: i64 = 30;
pub const MAX_DISPUTE_WINDOW_SECS: i64 = 7 * 24 * 3600;
pub const MAX_TOLERANCE_BPS: u16 = 2_000;
/// After this long without a resolver decision, bonds can be refunded.
pub const ESCALATION_TIMEOUT_SECS: i64 = 7 * 24 * 3600;

#[program]
pub mod settler {
    use super::*;

    /// Create the pm-AMM market (settler PDA as authority) and store its
    /// immutable settlement rules.
    pub fn register_market(ctx: Context<RegisterMarket>, args: RegisterMarketArgs) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        validate_rules(&args, now)?;
        require_eq!(
            ctx.accounts.collateral_mint.decimals,
            6,
            SettlerError::WrongMint
        );

        let seeds: &[&[&[u8]]] = &[&[AUTHORITY_SEED, &[ctx.bumps.authority]]];
        let cpi_accounts = pm_amm::cpi::accounts::InitializeMarket {
            authority: ctx.accounts.authority.to_account_info(),
            market: ctx.accounts.market.to_account_info(),
            collateral_mint: ctx.accounts.collateral_mint.to_account_info(),
            yes_mint: ctx.accounts.yes_mint.to_account_info(),
            no_mint: ctx.accounts.no_mint.to_account_info(),
            vault: ctx.accounts.vault.to_account_info(),
            yes_metadata: ctx.accounts.yes_metadata.to_account_info(),
            no_metadata: ctx.accounts.no_metadata.to_account_info(),
            token_metadata_program: ctx.accounts.token_metadata_program.to_account_info(),
            system_program: ctx.accounts.system_program.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
            rent: ctx.accounts.rent.to_account_info(),
        };
        let cpi = CpiContext::new_with_signer(
            ctx.accounts.pm_amm_program.to_account_info(),
            cpi_accounts,
            seeds,
        );
        pm_amm::cpi::initialize_market(
            cpi,
            args.market_id,
            args.end_ts,
            args.name.clone(),
            args.initial_price_bps,
        )?;

        let same_venue_only = !args.sources.contains(&SourceKind::PythPush);
        let rules = &mut ctx.accounts.rules;
        rules.pm_market = ctx.accounts.market.key();
        rules.collateral_mint = ctx.accounts.collateral_mint.key();
        rules.underlying = args.underlying;
        rules.strike_e6 = args.strike_e6;
        rules.comparator = args.comparator;
        rules.expiry_ts = args.end_ts;
        rules.sources = args.sources;
        rules.same_venue_only = same_venue_only;
        rules.tolerance_bps = args.tolerance_bps;
        rules.dispute_window_secs = args.dispute_window_secs;
        rules.bond_amount = args.bond_amount;
        rules.resolver_set = args.resolver_set;
        rules.bump = ctx.bumps.rules;
        Ok(())
    }

    /// After expiry anyone may propose an outcome by posting the bond and
    /// attesting to the two source prices behind it.
    pub fn propose(
        ctx: Context<Propose>,
        outcome: Outcome,
        price_a_e6: u64,
        price_b_e6: u64,
        sources_fresh: bool,
        evidence_hash: [u8; 32],
    ) -> Result<()> {
        let rules = &ctx.accounts.rules;
        let now = Clock::get()?.unix_timestamp;
        require!(now >= rules.expiry_ts, SettlerError::NotExpired);
        require!(
            !ctx.accounts.pm_market.resolved,
            SettlerError::AlreadyResolved
        );
        require!(price_a_e6 > 0 && price_b_e6 > 0, SettlerError::InvalidPrice);

        let agree = sources_agree(price_a_e6, price_b_e6, rules.tolerance_bps)?;
        if agree {
            let expected = compute_outcome(rules, price_a_e6, price_b_e6)?;
            require!(outcome == expected, SettlerError::OutcomeMismatch);
        }

        let s = &mut ctx.accounts.settlement;
        s.pm_market = ctx.accounts.pm_market.key();
        s.proposer = ctx.accounts.proposer.key();
        s.outcome = outcome;
        s.price_a_e6 = price_a_e6;
        s.price_b_e6 = price_b_e6;
        s.sources_agree = agree;
        // Attested by the proposer; the evidence hash commits to the per-source ages
        // behind it, so anyone can dispute a false claim.
        s.sources_fresh = sources_fresh;
        s.evidence_hash = evidence_hash;
        s.proposed_at = now;
        s.disputer = None;
        s.counter_outcome = None;
        s.counter_evidence_hash = None;
        s.disputed_at = 0;
        s.status = Status::Proposed;
        s.bump = ctx.bumps.settlement;

        deposit_bond(
            &ctx.accounts.token_program,
            &ctx.accounts.proposer,
            &ctx.accounts.proposer_token,
            &ctx.accounts.bond_vault,
            rules.bond_amount,
        )
    }

    /// Inside the dispute window anyone but the proposer may post a matching
    /// bond and the opposite outcome.
    pub fn dispute(
        ctx: Context<Dispute>,
        counter_outcome: Outcome,
        counter_evidence_hash: [u8; 32],
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let rules = &ctx.accounts.rules;
        let s = &mut ctx.accounts.settlement;
        require!(s.status == Status::Proposed, SettlerError::InvalidStatus);
        let window_end = s
            .proposed_at
            .checked_add(rules.dispute_window_secs)
            .ok_or(SettlerError::Overflow)?;
        require!(now < window_end, SettlerError::DisputeWindowClosed);
        require!(counter_outcome != s.outcome, SettlerError::SameOutcome);
        require_keys_neq!(
            ctx.accounts.disputer.key(),
            s.proposer,
            SettlerError::SelfDispute
        );

        s.status = Status::Disputed;
        s.disputer = Some(ctx.accounts.disputer.key());
        s.counter_outcome = Some(counter_outcome);
        s.counter_evidence_hash = Some(counter_evidence_hash);
        s.disputed_at = now;

        deposit_bond(
            &ctx.accounts.token_program,
            &ctx.accounts.disputer,
            &ctx.accounts.disputer_token,
            &ctx.accounts.bond_vault,
            rules.bond_amount,
        )
    }

    /// Permissionless. After an undisputed window, with sources in agreement,
    /// resolve the pm-AMM market and return the proposer's bond.
    pub fn finalize(ctx: Context<Finalize>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let rules = &ctx.accounts.rules;
        let s = &mut ctx.accounts.settlement;
        require!(s.status == Status::Proposed, SettlerError::InvalidStatus);
        require!(s.sources_agree, SettlerError::SourcesDisagree);
        require!(s.sources_fresh, SettlerError::SourcesStale);
        let window_end = s
            .proposed_at
            .checked_add(rules.dispute_window_secs)
            .ok_or(SettlerError::Overflow)?;
        require!(now >= window_end, SettlerError::DisputeWindowOpen);
        require!(
            !ctx.accounts.pm_market.resolved,
            SettlerError::AlreadyResolved
        );

        // State first, then the external calls (checks-effects-interactions).
        s.status = Status::Finalized;
        let outcome = s.outcome;
        let bond = rules.bond_amount;

        pay_from_vault(
            &ctx.accounts.token_program,
            &ctx.accounts.bond_vault,
            &ctx.accounts.proposer_token,
            s,
            bond,
        )?;
        resolve_pm_market(
            &ctx.accounts.pm_amm_program,
            &ctx.accounts.authority,
            ctx.bumps.authority,
            &ctx.accounts.pm_market,
            outcome,
        )
    }

    /// 2-of-3 resolver set settles a disputed market, or one whose sources
    /// disagree. In a dispute the winner takes both bonds.
    pub fn escalate_resolve(ctx: Context<EscalateResolve>, outcome: Outcome) -> Result<()> {
        let rules = &ctx.accounts.rules;
        let a = ctx.accounts.resolver_a.key();
        let b = ctx.accounts.resolver_b.key();
        require_keys_neq!(a, b, SettlerError::BadResolvers);
        require!(
            rules.resolver_set.contains(&a) && rules.resolver_set.contains(&b),
            SettlerError::BadResolvers
        );
        require!(
            !ctx.accounts.pm_market.resolved,
            SettlerError::AlreadyResolved
        );

        let s = &mut ctx.accounts.settlement;
        let vault_balance = ctx.accounts.bond_vault.amount;
        match s.status {
            Status::Disputed => {
                let disputer = s.disputer.ok_or(SettlerError::InvalidStatus)?;
                let proposer_wins = outcome == s.outcome;
                s.status = Status::Escalated;
                if proposer_wins {
                    pay_from_vault(
                        &ctx.accounts.token_program,
                        &ctx.accounts.bond_vault,
                        &ctx.accounts.proposer_token,
                        s,
                        vault_balance,
                    )?;
                } else {
                    let dest = ctx
                        .accounts
                        .disputer_token
                        .as_ref()
                        .ok_or(SettlerError::MissingDisputerAccount)?;
                    require_keys_eq!(dest.owner, disputer, SettlerError::WrongTokenOwner);
                    pay_from_vault(
                        &ctx.accounts.token_program,
                        &ctx.accounts.bond_vault,
                        dest,
                        s,
                        vault_balance,
                    )?;
                }
            }
            Status::Proposed => {
                // Only when the sources disagree beyond tolerance or are not both
                // fresh: nobody is slashed, the proposer simply gets the bond back.
                require!(
                    !(s.sources_agree && s.sources_fresh),
                    SettlerError::NotEscalatable
                );
                s.status = Status::Escalated;
                pay_from_vault(
                    &ctx.accounts.token_program,
                    &ctx.accounts.bond_vault,
                    &ctx.accounts.proposer_token,
                    s,
                    vault_balance,
                )?;
            }
            _ => return err!(SettlerError::InvalidStatus),
        }

        resolve_pm_market(
            &ctx.accounts.pm_amm_program,
            &ctx.accounts.authority,
            ctx.bumps.authority,
            &ctx.accounts.pm_market,
            outcome,
        )
    }

    /// Liveness escape hatch. If the resolver set never acts within the
    /// timeout, return each bond to its owner and clear the settlement so a
    /// fresh proposal can be made. Nobody is slashed.
    pub fn refund_stalled(ctx: Context<RefundStalled>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let s = &ctx.accounts.settlement;
        let started = match s.status {
            Status::Disputed => s.disputed_at,
            Status::Proposed if !(s.sources_agree && s.sources_fresh) => s.proposed_at,
            _ => return err!(SettlerError::NotEscalatable),
        };
        let deadline = started
            .checked_add(ESCALATION_TIMEOUT_SECS)
            .ok_or(SettlerError::Overflow)?;
        require!(now >= deadline, SettlerError::TimeoutNotElapsed);

        let bond = ctx.accounts.rules.bond_amount;
        pay_from_vault(
            &ctx.accounts.token_program,
            &ctx.accounts.bond_vault,
            &ctx.accounts.proposer_token,
            s,
            bond,
        )?;
        if s.status == Status::Disputed {
            let disputer = s.disputer.ok_or(SettlerError::InvalidStatus)?;
            let dest = ctx
                .accounts
                .disputer_token
                .as_ref()
                .ok_or(SettlerError::MissingDisputerAccount)?;
            require_keys_eq!(dest.owner, disputer, SettlerError::WrongTokenOwner);
            pay_from_vault(
                &ctx.accounts.token_program,
                &ctx.accounts.bond_vault,
                dest,
                s,
                bond,
            )?;
        }

        // Vault is empty now; close it, then `close = caller` closes the settlement.
        let market = s.pm_market;
        let seeds: &[&[u8]] = &[SETTLEMENT_SEED, market.as_ref(), &[s.bump]];
        token::close_account(CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            CloseAccount {
                account: ctx.accounts.bond_vault.to_account_info(),
                destination: ctx.accounts.caller.to_account_info(),
                authority: ctx.accounts.settlement.to_account_info(),
            },
            &[seeds],
        ))
    }
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested below)
// ---------------------------------------------------------------------------

/// True when the two prices are within `tolerance_bps` of their average.
pub fn sources_agree(a: u64, b: u64, tolerance_bps: u16) -> Result<bool> {
    let (a, b) = (a as u128, b as u128);
    let diff = a.abs_diff(b);
    // diff / ((a+b)/2) <= tol/10_000  <=>  diff * 20_000 <= tol * (a+b)
    let lhs = diff.checked_mul(20_000).ok_or(SettlerError::Overflow)?;
    let rhs = (tolerance_bps as u128)
        .checked_mul(a.checked_add(b).ok_or(SettlerError::Overflow)?)
        .ok_or(SettlerError::Overflow)?;
    Ok(lhs <= rhs)
}

/// Outcome implied by the rules for the average of the two attested prices.
pub fn compute_outcome(rules: &MarketRules, a: u64, b: u64) -> Result<Outcome> {
    let reference = (a as u128)
        .checked_add(b as u128)
        .ok_or(SettlerError::Overflow)?
        / 2;
    let strike = rules.strike_e6 as u128;
    let yes = match rules.comparator {
        Comparator::Above => reference >= strike,
        Comparator::Below => reference < strike,
    };
    Ok(if yes { Outcome::Yes } else { Outcome::No })
}

fn validate_rules(args: &RegisterMarketArgs, now: i64) -> Result<()> {
    let n = args.sources.len();
    require!((2..=MAX_SOURCES).contains(&n), SettlerError::InvalidSources);
    for i in 0..n {
        for j in (i + 1)..n {
            require!(
                args.sources[i] != args.sources[j],
                SettlerError::InvalidSources
            );
        }
    }
    require!(args.strike_e6 > 0, SettlerError::InvalidStrike);
    require!(args.end_ts > now, SettlerError::InvalidExpiry);
    require!(args.bond_amount > 0, SettlerError::InvalidBond);
    require!(
        (MIN_DISPUTE_WINDOW_SECS..=MAX_DISPUTE_WINDOW_SECS).contains(&args.dispute_window_secs),
        SettlerError::InvalidDisputeWindow
    );
    require!(
        args.tolerance_bps > 0 && args.tolerance_bps <= MAX_TOLERANCE_BPS,
        SettlerError::InvalidTolerance
    );
    let r = &args.resolver_set;
    require!(
        r.iter().all(|k| *k != Pubkey::default()) && r[0] != r[1] && r[0] != r[2] && r[1] != r[2],
        SettlerError::InvalidResolverSet
    );
    let sym = &args.underlying;
    let len = sym.iter().position(|c| *c == 0).unwrap_or(sym.len());
    require!(
        len >= 1
            && sym[..len].iter().all(|c| c.is_ascii_graphic())
            && sym[len..].iter().all(|c| *c == 0),
        SettlerError::InvalidUnderlying
    );
    Ok(())
}

fn deposit_bond<'info>(
    token_program: &Program<'info, Token>,
    from_owner: &Signer<'info>,
    from: &Account<'info, TokenAccount>,
    vault: &Account<'info, TokenAccount>,
    amount: u64,
) -> Result<()> {
    token::transfer(
        CpiContext::new(
            token_program.to_account_info(),
            Transfer {
                from: from.to_account_info(),
                to: vault.to_account_info(),
                authority: from_owner.to_account_info(),
            },
        ),
        amount,
    )
}

fn pay_from_vault<'info>(
    token_program: &Program<'info, Token>,
    vault: &Account<'info, TokenAccount>,
    dest: &Account<'info, TokenAccount>,
    settlement: &Account<'info, Settlement>,
    amount: u64,
) -> Result<()> {
    let market = settlement.pm_market;
    let seeds: &[&[u8]] = &[SETTLEMENT_SEED, market.as_ref(), &[settlement.bump]];
    token::transfer(
        CpiContext::new_with_signer(
            token_program.to_account_info(),
            Transfer {
                from: vault.to_account_info(),
                to: dest.to_account_info(),
                authority: settlement.to_account_info(),
            },
            &[seeds],
        ),
        amount,
    )
}

fn resolve_pm_market<'info>(
    pm_amm_program: &Program<'info, pm_amm::program::PmAmm>,
    authority: &SystemAccount<'info>,
    authority_bump: u8,
    market: &Account<'info, pm_amm::accounts::Market>,
    outcome: Outcome,
) -> Result<()> {
    let seeds: &[&[&[u8]]] = &[&[AUTHORITY_SEED, &[authority_bump]]];
    let accounts = pm_amm::cpi::accounts::ResolveMarket {
        signer: authority.to_account_info(),
        market: market.to_account_info(),
    };
    let cpi = CpiContext::new_with_signer(pm_amm_program.to_account_info(), accounts, seeds);
    pm_amm::cpi::resolve_market(cpi, outcome.to_side())
}

// ---------------------------------------------------------------------------
// Instruction arguments and account contexts
// ---------------------------------------------------------------------------

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct RegisterMarketArgs {
    pub market_id: u64,
    pub end_ts: i64,
    pub name: String,
    pub initial_price_bps: u16,
    pub underlying: [u8; 16],
    pub strike_e6: u64,
    pub comparator: Comparator,
    pub sources: Vec<SourceKind>,
    pub tolerance_bps: u16,
    pub dispute_window_secs: i64,
    pub bond_amount: u64,
    pub resolver_set: [Pubkey; 3],
}

#[derive(Accounts)]
#[instruction(args: RegisterMarketArgs)]
pub struct RegisterMarket<'info> {
    #[account(mut, address = MARKET_CREATOR @ SettlerError::NotMarketCreator)]
    pub creator: Signer<'info>,
    /// PDA that owns every market; pays pm-AMM rent via the CPI, so it must hold lamports.
    #[account(mut, seeds = [AUTHORITY_SEED], bump)]
    pub authority: SystemAccount<'info>,
    /// CHECK: created and validated by pm-AMM (address derived from market_id).
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    /// CHECK: created and validated by pm-AMM.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: created and validated by pm-AMM.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: created and validated by pm-AMM.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: created by the Metaplex program via pm-AMM.
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,
    /// CHECK: created by the Metaplex program via pm-AMM.
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,
    #[account(
        init,
        payer = creator,
        space = 8 + MarketRules::INIT_SPACE,
        seeds = [RULES_SEED, market.key().as_ref()],
        bump
    )]
    pub rules: Box<Account<'info, MarketRules>>,
    /// CHECK: forwarded to pm-AMM, which pins the address.
    pub token_metadata_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub rent: Sysvar<'info, Rent>,
    pub pm_amm_program: Program<'info, pm_amm::program::PmAmm>,
}

#[derive(Accounts)]
pub struct Propose<'info> {
    #[account(mut)]
    pub proposer: Signer<'info>,
    #[account(seeds = [RULES_SEED, rules.pm_market.as_ref()], bump = rules.bump)]
    pub rules: Box<Account<'info, MarketRules>>,
    /// pm-AMM market: owner and discriminator are checked by the typed account.
    #[account(
        address = rules.pm_market @ SettlerError::MarketMismatch,
        constraint = pm_market.authority == authority.key() @ SettlerError::WrongMarketAuthority,
        constraint = pm_market.collateral_mint == rules.collateral_mint @ SettlerError::WrongMint,
    )]
    pub pm_market: Box<Account<'info, pm_amm::accounts::Market>>,
    #[account(seeds = [AUTHORITY_SEED], bump)]
    pub authority: SystemAccount<'info>,
    #[account(address = rules.collateral_mint @ SettlerError::WrongMint)]
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(
        init,
        payer = proposer,
        space = 8 + Settlement::INIT_SPACE,
        seeds = [SETTLEMENT_SEED, pm_market.key().as_ref()],
        bump
    )]
    pub settlement: Box<Account<'info, Settlement>>,
    #[account(
        init,
        payer = proposer,
        seeds = [BOND_VAULT_SEED, pm_market.key().as_ref()],
        bump,
        token::mint = collateral_mint,
        token::authority = settlement,
    )]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = collateral_mint,
        token::authority = proposer,
    )]
    pub proposer_token: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Dispute<'info> {
    #[account(mut)]
    pub disputer: Signer<'info>,
    #[account(seeds = [RULES_SEED, rules.pm_market.as_ref()], bump = rules.bump)]
    pub rules: Box<Account<'info, MarketRules>>,
    #[account(
        mut,
        seeds = [SETTLEMENT_SEED, rules.pm_market.as_ref()],
        bump = settlement.bump,
    )]
    pub settlement: Box<Account<'info, Settlement>>,
    #[account(
        mut,
        seeds = [BOND_VAULT_SEED, rules.pm_market.as_ref()],
        bump,
        token::mint = rules.collateral_mint,
        token::authority = settlement,
    )]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = rules.collateral_mint,
        token::authority = disputer,
    )]
    pub disputer_token: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Finalize<'info> {
    /// Anyone can crank a finalize.
    pub caller: Signer<'info>,
    #[account(seeds = [RULES_SEED, rules.pm_market.as_ref()], bump = rules.bump)]
    pub rules: Box<Account<'info, MarketRules>>,
    #[account(
        mut,
        seeds = [SETTLEMENT_SEED, rules.pm_market.as_ref()],
        bump = settlement.bump,
    )]
    pub settlement: Box<Account<'info, Settlement>>,
    #[account(
        mut,
        address = rules.pm_market @ SettlerError::MarketMismatch,
        constraint = pm_market.authority == authority.key() @ SettlerError::WrongMarketAuthority,
    )]
    pub pm_market: Box<Account<'info, pm_amm::accounts::Market>>,
    #[account(seeds = [AUTHORITY_SEED], bump)]
    pub authority: SystemAccount<'info>,
    #[account(
        mut,
        seeds = [BOND_VAULT_SEED, rules.pm_market.as_ref()],
        bump,
        token::mint = rules.collateral_mint,
        token::authority = settlement,
    )]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = rules.collateral_mint,
        constraint = proposer_token.owner == settlement.proposer @ SettlerError::WrongTokenOwner,
    )]
    pub proposer_token: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub pm_amm_program: Program<'info, pm_amm::program::PmAmm>,
}

#[derive(Accounts)]
pub struct EscalateResolve<'info> {
    pub resolver_a: Signer<'info>,
    pub resolver_b: Signer<'info>,
    #[account(seeds = [RULES_SEED, rules.pm_market.as_ref()], bump = rules.bump)]
    pub rules: Box<Account<'info, MarketRules>>,
    #[account(
        mut,
        seeds = [SETTLEMENT_SEED, rules.pm_market.as_ref()],
        bump = settlement.bump,
    )]
    pub settlement: Box<Account<'info, Settlement>>,
    #[account(
        mut,
        address = rules.pm_market @ SettlerError::MarketMismatch,
        constraint = pm_market.authority == authority.key() @ SettlerError::WrongMarketAuthority,
    )]
    pub pm_market: Box<Account<'info, pm_amm::accounts::Market>>,
    #[account(seeds = [AUTHORITY_SEED], bump)]
    pub authority: SystemAccount<'info>,
    #[account(
        mut,
        seeds = [BOND_VAULT_SEED, rules.pm_market.as_ref()],
        bump,
        token::mint = rules.collateral_mint,
        token::authority = settlement,
    )]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = rules.collateral_mint,
        constraint = proposer_token.owner == settlement.proposer @ SettlerError::WrongTokenOwner,
    )]
    pub proposer_token: Box<Account<'info, TokenAccount>>,
    /// Required when the settlement was disputed and the disputer wins.
    #[account(mut, token::mint = rules.collateral_mint)]
    pub disputer_token: Option<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub pm_amm_program: Program<'info, pm_amm::program::PmAmm>,
}

#[derive(Accounts)]
pub struct RefundStalled<'info> {
    /// Anyone; receives the closed accounts' rent.
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(seeds = [RULES_SEED, rules.pm_market.as_ref()], bump = rules.bump)]
    pub rules: Box<Account<'info, MarketRules>>,
    #[account(
        mut,
        close = caller,
        seeds = [SETTLEMENT_SEED, rules.pm_market.as_ref()],
        bump = settlement.bump,
    )]
    pub settlement: Box<Account<'info, Settlement>>,
    #[account(
        mut,
        seeds = [BOND_VAULT_SEED, rules.pm_market.as_ref()],
        bump,
        token::mint = rules.collateral_mint,
        token::authority = settlement,
    )]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = rules.collateral_mint,
        constraint = proposer_token.owner == settlement.proposer @ SettlerError::WrongTokenOwner,
    )]
    pub proposer_token: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = rules.collateral_mint)]
    pub disputer_token: Option<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(strike: u64, comparator: Comparator) -> MarketRules {
        MarketRules {
            pm_market: Pubkey::default(),
            collateral_mint: Pubkey::default(),
            underlying: [0; 16],
            strike_e6: strike,
            comparator,
            expiry_ts: 0,
            sources: vec![],
            same_venue_only: false,
            tolerance_bps: 50,
            dispute_window_secs: 60,
            bond_amount: 1,
            resolver_set: [Pubkey::default(); 3],
            bump: 0,
        }
    }

    #[test]
    fn agreement_uses_average_based_tolerance() {
        // 100.0 vs 100.5 => 0.4988% apart: inside 50 bps, outside 40 bps.
        assert!(sources_agree(100_000_000, 100_500_000, 50).unwrap());
        assert!(!sources_agree(100_000_000, 100_500_000, 40).unwrap());
        assert!(sources_agree(5, 5, 1).unwrap());
    }

    #[test]
    fn agreement_is_symmetric_and_overflow_safe() {
        assert_eq!(
            sources_agree(1_000_000, 1_010_000, 100).unwrap(),
            sources_agree(1_010_000, 1_000_000, 100).unwrap()
        );
        assert!(sources_agree(u64::MAX, u64::MAX, 1).unwrap());
        assert!(!sources_agree(1, u64::MAX, 2_000).unwrap());
    }

    #[test]
    fn outcome_follows_comparator_and_boundary_rules() {
        let above = rules(100_000_000, Comparator::Above);
        assert_eq!(
            compute_outcome(&above, 100_000_000, 100_000_000).unwrap(),
            Outcome::Yes
        );
        assert_eq!(
            compute_outcome(&above, 99_999_999, 99_999_999).unwrap(),
            Outcome::No
        );
        let below = rules(100_000_000, Comparator::Below);
        assert_eq!(
            compute_outcome(&below, 100_000_000, 100_000_000).unwrap(),
            Outcome::No
        );
        assert_eq!(
            compute_outcome(&below, 99_999_999, 99_999_999).unwrap(),
            Outcome::Yes
        );
    }

    #[test]
    fn outcome_average_does_not_overflow() {
        let above = rules(u64::MAX, Comparator::Above);
        assert_eq!(
            compute_outcome(&above, u64::MAX, u64::MAX).unwrap(),
            Outcome::Yes
        );
    }
}
