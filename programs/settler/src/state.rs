use anchor_lang::prelude::*;

use crate::pm_amm;

/// Which side of a binary market won. Mirrors pm-AMM's `Side`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum Outcome {
    Yes,
    No,
}

impl Outcome {
    pub fn to_side(self) -> pm_amm::types::Side {
        match self {
            Outcome::Yes => pm_amm::types::Side::Yes,
            Outcome::No => pm_amm::types::Side::No,
        }
    }
}

/// "Above": YES wins when the reference price is >= strike.
/// "Below": YES wins when the reference price is < strike.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum Comparator {
    Above,
    Below,
}

/// Where a price used for settlement comes from.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum SourceKind {
    PhoenixMark,
    PhoenixIndex,
    PythPush,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum Status {
    /// Proposal posted, dispute window running (or waiting for escalation).
    Proposed,
    /// A counter-proposal was posted; only the resolver set can finish it.
    Disputed,
    /// Undisputed proposal settled the market.
    Finalized,
    /// Resolver set settled the market.
    Escalated,
}

pub const MAX_SOURCES: usize = 4;

/// Immutable rules fixed when the market is created. No instruction writes to
/// this account after `register_market`.
#[account]
#[derive(InitSpace)]
pub struct MarketRules {
    pub pm_market: Pubkey,
    /// Mint used for pm-AMM collateral AND for bonds.
    pub collateral_mint: Pubkey,
    /// Underlying symbol, ASCII, zero padded (e.g. "GOLD").
    pub underlying: [u8; 16],
    /// Strike price scaled by 1e6.
    pub strike_e6: u64,
    pub comparator: Comparator,
    pub expiry_ts: i64,
    #[max_len(MAX_SOURCES)]
    pub sources: Vec<SourceKind>,
    /// True when no source is independent of Phoenix (shown as weaker assurance).
    pub same_venue_only: bool,
    pub tolerance_bps: u16,
    pub dispute_window_secs: i64,
    pub bond_amount: u64,
    /// 2-of-3 escalation signers.
    pub resolver_set: [Pubkey; 3],
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Settlement {
    pub pm_market: Pubkey,
    pub proposer: Pubkey,
    pub outcome: Outcome,
    /// Two source prices (scaled 1e6) that the proposer attests to.
    pub price_a_e6: u64,
    pub price_b_e6: u64,
    /// Whether the two prices agree within the market's tolerance.
    pub sources_agree: bool,
    /// Whether both sources were fresh enough to count (proposer-attested; the
    /// evidence JSON committed by `evidence_hash` lists each source's age).
    pub sources_fresh: bool,
    pub evidence_hash: [u8; 32],
    pub proposed_at: i64,
    pub disputer: Option<Pubkey>,
    pub counter_outcome: Option<Outcome>,
    pub counter_evidence_hash: Option<[u8; 32]>,
    pub disputed_at: i64,
    pub status: Status,
    pub bump: u8,
}
