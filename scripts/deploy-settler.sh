#!/usr/bin/env bash
# Build and deploy the settler to devnet. Run inside WSL/Linux with Solana CLI 4.x.
# Keys live outside the repo: ~/.ballastline/keys/{settler-program,deployer}.json
set -euo pipefail
cd "$(dirname "$0")/.."
KEYS="${BALLASTLINE_KEYS:-$HOME/.ballastline/keys}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.ballastline/target}"

cargo build-sbf --tools-version v1.52 --manifest-path programs/settler/Cargo.toml
solana program deploy "$CARGO_TARGET_DIR/deploy/settler.so" \
  --url devnet \
  --keypair "$KEYS/deployer.json" \
  --program-id "$KEYS/settler-program.json" \
  --upgrade-authority "$KEYS/deployer.json"
solana program show --url devnet "$(solana-keygen pubkey "$KEYS/settler-program.json")"
