# Onestub: Threat Model and Verification Matrix

Every row names a test that exists in this repository. `tests/threat-matrix.mjs`
parses this table and fails when an ID is missing from `contracts/`, so the
matrix cannot drift away from the code.

| # | Threat | Invariant violated | Mitigation | Test case ID |
|---|--------|--------------------|------------|--------------|
| 1 | ML-DSA signature replay across networks | Domain separation of signatures | Context = `sha256(network_id ‖ contract_address ‖ "Onestub:v1")` passed to every `ml_dsa_*_verify` | `test_replay_cross_network_rejected` |
| 2 | Replay across vault instances | Per-contract binding | Contract address is inside the context; distinct vaults reject each other's signatures | `test_replay_cross_vault_rejected` |
| 3 | Parameter-set downgrade (Dsa87 signature verified as Dsa44) | Level agility without confusion | `MlDsaLevel` is inside the signed message; dispatch uses the stored level only | `test_level_confusion_rejected` |
| 4 | OR-mode bypass of the hybrid co-signer | AND-mode for admin, upgrade and high value | Both ML-DSA and Ed25519/secp256r1 are required; no skip path exists | `test_hybrid_and_mode_enforced` |
| 5 | CAP-71 delegate escalates to an admin function | Delegates limited to settlement | `__check_auth` rejects non-allowlisted functions for delegated sessions | `test_delegate_admin_escalation_blocked` |
| 6 | `CreateContractHostFn` / `CreateContractWithCtorHostFn` smuggled in `auth_contexts` | Context validation | Reject those variants unless root-authorized | `test_create_contract_context_blocked` |
| 7 | Delegate abuse via `AddressWithDelegates` carrying extra delegates | Delegate set integrity | Delegated branch enforces `delegates.len() == 1` (`DelegateSetInvalid`); non-empty delegate calls never run root admin functions (`DelegateAdminEscalationBlocked`) | `test_delegate_list_tamper_rejected` |
| 8 | Per-transaction cap bypass by splitting | Spend cap integrity | `per_tx_cap` enforced on every settlement; checked i128 arithmetic | `proptest_per_tx_cap_never_exceeded` |
| 9 | Fixed 24 h window limit bypass at the timestamp edge | Epoch accounting | Fixed 86,400 s window keyed on `env.ledger().timestamp()`; boundary ledgers tested | `proptest_epoch_24h_limit_holds` |
| 10 | Expired session still authorizes | Expiry enforcement | `expiry_ledger` compared with the current ledger, fail closed | `test_expired_session_rejected` |
| 11 | Frozen or revoked session transacts before propagation | Instant revocation | Root `freeze_session` / `revoke_session` take effect in the same ledger without a timelock; revoked sessions cannot be unfrozen (new delegation requires root AND-mode `register_session`) | `test_frozen_session_rejected_same_ledger` |
| 12 | Muxed sub-account accounting collision | CAP-84 keying | Storage keyed by `(muxed.address(), muxed.id())`, never by a raw muxed value | `test_muxed_id_collision_isolated` |
| 13 | Muxed strkey spoofing or wrong prefix | Address validation | Parse through the contract's muxed address type and require the `W…` form | `test_muxed_strkey_validation` |
| 14 | Fleet forces an unreviewed upgrade onto a vault | Opt-out guarantee | `detach_to_pinned_wasm` per vault; upgrades require a timelock and a root proposal signature | `test_forced_upgrade_rejected` |
| 15 | Upgrade executes before the timelock | Timelock integrity | `execute_upgrade` compares the ledger timestamp with proposal time + timelock | `test_early_upgrade_execute_rejected` |
| 16 | Executable reference tag left to expire by TTL inaction bricks vaults or hijacks upgrades | Reference lifecycle | No archive entrypoint exists (expiry occurs by TTL inaction); `extend_executable_ref_ttl` requires root AND-mode and `detach_to_pinned_wasm` lets any vault pin locally | `test_executable_ref_archive_requires_and_mode` |
| 17 | Storage TTL expiry bricks vault state | Persistence | Vault, merchant and fleet set the TTL threshold one day (17,280 ledgers) below the 518,400 ledger target. The network gives a new persistent entry about 120,960 ledgers (7 days), so the first write lifts entries to 518,400 (about 30 days). Owner actions extend the instance and the shared wasm code; `settle_invoice` and `deposit_muxed` extend only the instance, so an agent or a depositor never pays code rent. Earlier renewal uses `extend_executable_ref_ttl` / Soroban `ExtendFootprintTtl` | `test_first_write_lifts_ttl_above_network_minimum` |
| 18 | Integer overflow in amount accounting | Arithmetic safety | `overflow-checks = true`; checked math on every i128 path | `proptest_no_arithmetic_overflow` |
| 19 | Replay or delayed execution of signed fleet proofs | Fleet replay protection | Every `RootProof` binds a stored monotonic `nonce` and `expiry_ledger`; stale nonces and expired proofs are rejected | `test_fleet_replay_and_expiry_rejected` |
| 20 | Immediate tag overwrite bypassing upgrade timelock | Fleet timelock integrity | `register_executable` rejects existing tags (`TagAlreadyExists`); rotation requires `propose_upgrade` + timelock + `execute_upgrade` | `test_register_over_existing_tag_rejected` |
| 21 | Parameter substitution under an observed `deploy_vault` proof | Fleet deployment binding | Signed `deploy_vault` message binds `salt` and `sha256(constructor_args XDR)` | `test_deploy_constructor_args_substitution_rejected` |

> **Fixed 24h Epoch Window Boundary Note:** `epoch_limit` uses a fixed (tumbling) 86,400-second window starting at `window_start` rather than a sliding ring buffer so per-session persistent state remains O(1). Across a boundary (`window_start + 86_399` and `window_start + 86_400`), a delegate can spend up to `2 × epoch_limit`; pair `epoch_limit` with `per_tx_cap` and vault `budget` to bound burst exposure.

## Vertical slice

The product guarantee, at most one settlement of one approved merchant invoice
through this vault, is tested directly:

- `one_invoice_two_workers_one_debit`: two independent workers race; one debit,
  one merchant receipt, duplicate rejected with `AlreadyPaid (22)`.
- `delegated_duplicate_rejected_across_two_independent_workers`: the delegated
  path reaches the same paid state.
- `failed_transfer_leaves_budget_and_payable_state_unchanged`: a rejected
  settlement rolls back.
- `reapproval_cannot_reset_paid_state`: approving again does not reopen a paid
  invoice.
- `revoke_before_settlement_blocks_the_signed_request`: revocation wins even
  when the worker already holds a valid signed request.
- `test_muxed_none_and_max_are_distinct_invoices`: `None`, `Some(0)` and
  `u64::MAX` are distinct identities.

Additional settlement tests cover merchant types and TTL behavior:

- `settlement_pays_a_contract_without_a_receipt_book_once`: a contract without
  `record_receipt` is paid once and `receipt_recorded` is false.
- `settlement_reports_the_merchant_receipt`: a merchant contract with a receipt
  book records the receipt and `receipt_recorded` is true.
- `merchant_refusal_reverts_the_settlement`: a merchant that has a receipt book
  and returns a contract error reverts the settlement with
  `MerchantRejectedReceipt (44)`.
- `test_first_write_lifts_ttl_above_network_minimum`: the first write lifts
  persistent and instance entries to 518,400 ledgers above the network minimum.
- `settlement_never_charges_an_agent_for_code_rent`: `settle_invoice` extends
  only the instance, so the wasm code TTL is unchanged.

The duplicate is also refused on the ledger itself. `evidence.onLedgerRace` in
`evidence/testnet/proof.json` has two `settle_invoice` transactions for invoice 5
in the same ledger, one SUCCESS and one FAILED with `AlreadyPaid (22)`.
`node scripts/check-testnet-proof.mjs --live` verifies the FAILED transaction on
Horizon.
