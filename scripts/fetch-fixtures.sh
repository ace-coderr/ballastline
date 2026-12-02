#!/usr/bin/env bash
# Dump the real pm-AMM and Metaplex programs from devnet for local Rust tests.
set -euo pipefail
dir="$(cd "$(dirname "$0")/.." && pwd)/programs/settler/tests/fixtures"
solana program dump -u devnet GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y "$dir/pm_amm.so"
solana program dump -u devnet metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s "$dir/mpl_token_metadata.so"
sha256sum "$dir"/*.so
