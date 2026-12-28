# Encryption key rotation runbook (Slice 3)

Status: dual-read code shipped; **v2 writes gated OFF**. Do not enable
until key custody is confirmed and Sarah approves.

Formats: v1 `v1:<iv>:<tag>:<ct>` (current writes, keyId k1 implicit);
v2 `v2:<keyId>:<aad_b64url>:<iv>:<tag>:<ct>` AES-256-GCM, AAD
`table:rowId:field` (re-encrypt job) — readers may assert expected AAD.

Env names (values are Hassan custody only, never in chat/PRs):
`VAR_ENCRYPTION_KEY` current, `VAR_ENCRYPTION_KEY_NEXT` +
`VAR_ENCRYPTION_KEY_ID` next key, `VAR_ENCRYPTION_WRITE_V2` write gate.

## Gates (hard)
1. Key backup custody confirmed (loss of key = loss of stored credentials).
2. Sarah approval for write-enable and for re-encrypt --apply, separately.
3. Dual-read code deployed and verified one release before write-enable
   (v2 writes are the point of no return for a pure revert).

## Steps
1. Set NEXT key + ID in Vercel env; deploy; verify sign-in, Query Studio,
   env injection still work (dual-read, writes still v1).
2. Dry-run: `npx tsx scripts/reencrypt-secrets.ts` — counts only.
3. After approval: set `VAR_ENCRYPTION_WRITE_V2=true`, deploy, then
   `npx tsx scripts/reencrypt-secrets.ts --apply` (idempotent, resumable).
4. Verify zero v1/plaintext in dry-run counts; spot-check sign-in,
   Query Studio SELECT 1, one service env injection.
5. Promote: NEXT becomes `VAR_ENCRYPTION_KEY` (keep ID), remove NEXT and
   WRITE_V2, deploy, re-verify. Retain old key until verification window
   closes, then destroy per custody policy.

Rollback before promotion: unset WRITE_V2/NEXT; v1 rows untouched.
After v2 writes exist, rollback must keep dual-read code deployed.
