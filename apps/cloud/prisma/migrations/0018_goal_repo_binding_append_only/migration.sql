-- GoalRepoBinding rows are immutable authority snapshots. A GoalVersion may
-- legitimately receive multiple snapshots as a session authority epoch
-- advances (for example, Genesis placeholder -> provider Goal adoption).
-- Historical Genesis/attestation composite FKs remain ON UPDATE RESTRICT;
-- this migration only removes the one-binding-per-version cardinality fence.
DROP INDEX "GoalRepoBinding_goalVersionId_key";
