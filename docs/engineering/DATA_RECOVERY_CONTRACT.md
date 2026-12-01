# Data recovery contract

Barion learning backups remain format 4 and database schema 27. The recovery fixes preserve the production `ts-fsrs` scheduler and do not replace it with the separate study prototype.

## Backup integrity and snapshots

The importer verifies SHA-256 against the original versioned payload before adding tables introduced in later backup formats. Formats 1–4 therefore retain their original integrity contract. Normalized inspected envelopes receive a checksum of the normalized payload after the original check succeeds. Unsupported, fractional or unreadable format identifiers are rejected.

Exports read all supported tables through one compound SQLite statement. This gives the rows one statement snapshot, including Expo SQLite web where unrelated single statements can enter a connection-wide transaction. Export also waits in the existing repository transaction queue, so it cannot split a multi-statement review or generation publication.

Original source files and credentials remain excluded. Sources restored from learning backups retain the explicit `backup://` marker; extracted text and learning data do not imply the original PDF can be reopened.

## Merge policy

- Existing library content and local flags remain authoritative on ordinary row conflicts. New rows are inserted; newer study-profile settings retain the existing timestamp rule.
- A repeated review/activity ID must identify the same immutable event. Different ratings, card ownership, timestamps, modes or response details cause the complete merge to roll back.
- Reversion is monotonic during restore. An imported reversion can mark an existing active event reverted. An older active copy cannot resurrect a locally reverted event.
- Added or reverted review history triggers production FSRS replay from the preserved initial state. This prevents importing later history while retaining an earlier memory snapshot.
- Conflicting initial scheduling origins fail safely. An older backup lacking an initial state can be imported intact into an empty library, but cannot add history to an existing card without a trustworthy origin. Restore that backup separately rather than guessing.
- Review-backed session items and counters are reconciled with surviving events. Existing abandoned sessions stay abandoned.
- Foreign-key checks run before commit even if a native transaction connection does not enforce connection-local foreign-key settings.

These rules define backup merge, not cross-device synchronization. They do not reconcile every library edit between independently modified devices.

## Migrations and undo

A database newer than the supported schema is refused before changing its connection settings or schema. Schema creation, additive column changes, repair statements and `user_version` updates execute in one existing repository transaction. An interrupted upgrade rolls back its DDL and version; a later attempt can retry. A foreign-key violation prevents commit.

Undo selects memory and the latest unreverted review inside its transaction. Concurrent identical calls share one operation. The conditional revert and memory replay commit together. Activities match the review's timestamp, outcome, session, mode and response time, with consistent row ordering for equal timestamps. An unrelated newer activity is not selected merely because it belongs to the same card. If a legacy card has no trustworthy initial scheduling origin, undo refuses the operation and preserves both history and memory.

Review replay accepts optional `studyMode` metadata. A failed practice test retains the existing immediate-due rule after each replayed event, including when another review follows it. Scheduling weights and the `ts-fsrs` algorithm are unchanged.

Notification reconciliation happens after restore commits. A scheduling failure or denied OS permission returns `RestoreResult.warnings`; it does not misreport committed learner data as rolled back. Unsupported browser reminders are an expected platform limit and do not create a restore warning. The UI should show that data was restored and direct the learner to reminder settings when needed.

## Verification scope

`src/storage/__tests__/dataIntegrity.integration.test.ts` executes production migration, backup, restore, review and undo SQL against disposable in-memory SQLite through an Expo-compatible async adapter. It covers original checksums, tampering, future-schema refusal, additive upgrade interruption/retry, consistent export, duplicate undo, activity identity, restore conflicts, scheduling replay, foreign-key checks and post-commit reminder warnings.

These tests exercise SQL and transaction behavior. They do not replace an Expo SQLite web/native run, physical-device interruption test, or restore of a separately preserved real learner backup. The ordinary format and production review/session regression suites remain relevant and are run alongside the integration suite.
