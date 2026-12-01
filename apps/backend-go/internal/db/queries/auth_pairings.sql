-- auth_pairings is identity-plane (no RLS): run these on the plain pool. Statements a signed-in caller reaches
-- filter by user_id and created_session_id; the phone's statements find a row only by the hash of a secret it holds.

-- A session shows one code at a time: creating a new challenge withdraws the ones it left open.
-- name: CancelOpenAuthPairings :exec
UPDATE auth_pairings SET status = 'cancelled', decided_at = now()
WHERE created_session_id = sqlc.arg(created_session_id)::text AND status IN ('pending', 'claimed', 'approved');

-- name: InsertAuthPairing :one
INSERT INTO auth_pairings (id, user_id, created_session_id, workspace_id, amr, code_hash, expires_at)
VALUES (gen_random_uuid()::text, sqlc.arg(user_id)::int, sqlc.arg(created_session_id)::text, sqlc.narg(workspace_id)::text,
        sqlc.arg(amr)::json, sqlc.arg(code_hash)::text, now() + make_interval(secs => sqlc.arg(ttl_seconds)::float8))
RETURNING *;

-- name: AuthPairingForOwner :one
SELECT sqlc.embed(p), (p.expires_at <= now())::bool AS expired FROM auth_pairings p
WHERE p.id = sqlc.arg(id)::text AND p.user_id = sqlc.arg(user_id)::int
  AND p.created_session_id = sqlc.arg(created_session_id)::text;

-- The phone presents the code: the first presentation of a pending, unexpired code claims it.
-- name: ClaimAuthPairing :one
UPDATE auth_pairings
SET status = 'claimed', claimed_at = now(), claim_hash = sqlc.arg(claim_hash)::text,
    verification_code = sqlc.arg(verification_code)::text, device_label = sqlc.arg(device_label)::text,
    platform = sqlc.arg(platform)::text
WHERE code_hash = sqlc.arg(code_hash)::text AND status = 'pending' AND expires_at > now()
RETURNING *;

-- Why a claim found nothing to claim.
-- name: AuthPairingStateByCode :one
SELECT status, (expires_at <= now())::bool AS expired FROM auth_pairings WHERE code_hash = sqlc.arg(code_hash)::text;

-- Approval gives the phone two minutes to collect its session even when the code was about to expire.
-- name: ApproveAuthPairing :one
UPDATE auth_pairings
SET status = 'approved', decided_at = now(), expires_at = GREATEST(expires_at, now() + interval '2 minutes')
WHERE id = sqlc.arg(id)::text AND user_id = sqlc.arg(user_id)::int
  AND created_session_id = sqlc.arg(created_session_id)::text AND status = 'claimed' AND expires_at > now()
RETURNING *;

-- name: DenyAuthPairing :one
UPDATE auth_pairings SET status = 'denied', decided_at = now()
WHERE id = sqlc.arg(id)::text AND user_id = sqlc.arg(user_id)::int
  AND created_session_id = sqlc.arg(created_session_id)::text AND status IN ('pending', 'claimed', 'approved')
RETURNING *;

-- name: AuthPairingByClaimForUpdate :one
SELECT sqlc.embed(p), (p.expires_at <= now())::bool AS expired FROM auth_pairings p
WHERE p.claim_hash = sqlc.arg(claim_hash)::text FOR UPDATE;

-- name: UseAuthPairing :exec
UPDATE auth_pairings SET status = 'used', used_at = now(), session_id = sqlc.arg(session_id)::text
WHERE id = sqlc.arg(id)::text;

-- name: EndAuthPairing :exec
UPDATE auth_pairings SET status = sqlc.arg(status)::text, decided_at = now() WHERE id = sqlc.arg(id)::text;

-- Finished and expired challenges are removed a day later, when the same user next creates one.
-- name: PruneAuthPairings :exec
DELETE FROM auth_pairings WHERE user_id = sqlc.arg(user_id)::int AND expires_at < now() - interval '1 day';
