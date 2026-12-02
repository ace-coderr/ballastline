# Test fixtures

Binary fixtures are not committed. Fetch them from devnet before running the Rust tests:

```sh
solana program dump -u devnet GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y pm_amm.so
solana program dump -u devnet metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s mpl_token_metadata.so
```

`scripts/fetch-fixtures.sh` does the same. These are the real deployed programs, so the tests exercise the actual pm-AMM and Metaplex code.
