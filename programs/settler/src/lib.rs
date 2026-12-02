use anchor_lang::prelude::*;

declare_id!("CgUmirq6x7UarksmdamirY1x7JrVkcdKaFSwzNkT2Fh6");

// Typed CPI client generated from idls/pm_amm.json (pm-AMM by PREDICT).
declare_program!(pm_amm);

/// Seed of the single PDA that is `authority` of every Ballastline market.
pub const AUTHORITY_SEED: &[u8] = b"authority";

#[program]
pub mod settler {
    use super::*;

    /// Create a pm-AMM market whose `authority` is the settler's PDA.
    /// pm-AMM has no way to change a market's authority later, so the settler
    /// has to be the one that creates it.
    pub fn create_market(
        ctx: Context<CreateMarket>,
        market_id: u64,
        end_ts: i64,
        name: String,
        initial_price_bps: u16,
    ) -> Result<()> {
        let seeds: &[&[&[u8]]] = &[&[AUTHORITY_SEED, &[ctx.bumps.authority]]];
        let accounts = pm_amm::cpi::accounts::InitializeMarket {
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
            accounts,
            seeds,
        );
        pm_amm::cpi::initialize_market(cpi, market_id, end_ts, name, initial_price_bps)
    }

    /// Probe: resolve a market through CPI, signing with the authority PDA.
    pub fn resolve_probe(ctx: Context<ResolveProbe>, winning_side: pm_amm::types::Side) -> Result<()> {
        let seeds: &[&[&[u8]]] = &[&[AUTHORITY_SEED, &[ctx.bumps.authority]]];
        let accounts = pm_amm::cpi::accounts::ResolveMarket {
            signer: ctx.accounts.authority.to_account_info(),
            market: ctx.accounts.market.to_account_info(),
        };
        let cpi = CpiContext::new_with_signer(
            ctx.accounts.pm_amm_program.to_account_info(),
            accounts,
            seeds,
        );
        pm_amm::cpi::resolve_market(cpi, winning_side)
    }
}

#[derive(Accounts)]
pub struct CreateMarket<'info> {
    /// PDA that will own the market; pays rent via the CPI, so it must hold lamports.
    #[account(mut, seeds = [AUTHORITY_SEED], bump)]
    pub authority: SystemAccount<'info>,
    /// CHECK: created and validated by pm-AMM.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: validated by pm-AMM.
    pub collateral_mint: UncheckedAccount<'info>,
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
    /// CHECK: forwarded to pm-AMM, which pins the address.
    pub token_metadata_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: forwarded to pm-AMM, which pins the address.
    pub token_program: UncheckedAccount<'info>,
    pub rent: Sysvar<'info, Rent>,
    pub pm_amm_program: Program<'info, pm_amm::program::PmAmm>,
}

#[derive(Accounts)]
pub struct ResolveProbe<'info> {
    #[account(seeds = [AUTHORITY_SEED], bump)]
    pub authority: SystemAccount<'info>,
    /// CHECK: validated by pm-AMM.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    pub pm_amm_program: Program<'info, pm_amm::program::PmAmm>,
}
