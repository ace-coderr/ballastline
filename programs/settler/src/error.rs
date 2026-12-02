use anchor_lang::prelude::*;

#[error_code]
pub enum SettlerError {
    #[msg("Only the configured market creator may register markets")]
    NotMarketCreator,
    #[msg("Invalid rules: need 2-4 distinct sources")]
    InvalidSources,
    #[msg("Invalid rules: strike must be positive")]
    InvalidStrike,
    #[msg("Invalid rules: expiry must be in the future")]
    InvalidExpiry,
    #[msg("Invalid rules: bond must be positive")]
    InvalidBond,
    #[msg("Invalid rules: dispute window out of range")]
    InvalidDisputeWindow,
    #[msg("Invalid rules: tolerance out of range")]
    InvalidTolerance,
    #[msg("Invalid rules: resolver set must be 3 distinct, non-default keys")]
    InvalidResolverSet,
    #[msg("Invalid rules: underlying symbol must be 1-16 ASCII characters")]
    InvalidUnderlying,
    #[msg("Market has not expired yet")]
    NotExpired,
    #[msg("pm-AMM market is already resolved")]
    AlreadyResolved,
    #[msg("pm-AMM market does not match the rules account")]
    MarketMismatch,
    #[msg("Market authority is not the settler PDA")]
    WrongMarketAuthority,
    #[msg("Collateral mint does not match the rules")]
    WrongMint,
    #[msg("Token account is not owned by the expected wallet")]
    WrongTokenOwner,
    #[msg("Prices must be positive")]
    InvalidPrice,
    #[msg("Proposed outcome contradicts the attested prices")]
    OutcomeMismatch,
    #[msg("Settlement is not in the right state for this action")]
    InvalidStatus,
    #[msg("Dispute window is closed")]
    DisputeWindowClosed,
    #[msg("Dispute window is still open")]
    DisputeWindowOpen,
    #[msg("A dispute must propose the opposite outcome")]
    SameOutcome,
    #[msg("The proposer cannot dispute their own proposal")]
    SelfDispute,
    #[msg("Sources disagree beyond tolerance: only the resolver set can settle")]
    SourcesDisagree,
    #[msg("A source was too old to count: only the resolver set can settle")]
    SourcesStale,
    #[msg("Not a member of the resolver set, or signers are not distinct")]
    BadResolvers,
    #[msg("Escalation is not available for this settlement")]
    NotEscalatable,
    #[msg("Escalation timeout has not elapsed")]
    TimeoutNotElapsed,
    #[msg("Missing the disputer's token account")]
    MissingDisputerAccount,
    #[msg("Arithmetic overflow")]
    Overflow,
}
