-- auth_sessions is identity-plane (no RLS): run these on the plain pool. Every statement that a caller reaches with
-- an id of its own choosing filters by user_id.

-- name: InsertAuthSession :one
INSERT INTO auth_sessions
    (id, user_id, workspace_id, device_label, platform, auth_method, refresh_gen, rotated_at, legacy_token_hash, expires_at)
VALUES
    (gen_random_uuid()::text, sqlc.arg(user_id)::int, sqlc.narg(workspace_id)::text, sqlc.arg(device_label)::text,
     sqlc.arg(platform)::text, sqlc.arg(auth_method)::text, sqlc.arg(refresh_gen)::int,
     CASE WHEN sqlc.arg(refresh_gen)::int > 0 THEN now() END, sqlc.narg(legacy_token_hash)::text,
     now() + make_interval(secs => sqlc.arg(ttl_seconds)::float8))
RETURNING *;

-- name: AuthSessionForUpdate :one
SELECT sqlc.embed(s), now()::timestamptz AS db_now FROM auth_sessions s WHERE s.id = sqlc.arg(id)::text FOR UPDATE;

-- name: AuthSessionByLegacyHash :one
SELECT sqlc.embed(s), now()::timestamptz AS db_now FROM auth_sessions s
WHERE s.legacy_token_hash = sqlc.arg(legacy_token_hash)::text;

-- name: RotateAuthSession :exec
UPDATE auth_sessions
SET refresh_gen = refresh_gen + 1, rotated_at = now(), last_used_at = now(),
    expires_at = now() + make_interval(secs => sqlc.arg(ttl_seconds)::float8)
WHERE id = sqlc.arg(id)::text;

-- The bearer check: is the session of this access token still good? The same statement records the use, at most
-- once every five minutes per session, so an ordinary request costs one read.
-- name: CheckAuthSession :one
WITH touched AS (
    UPDATE auth_sessions SET last_used_at = now()
    WHERE id = sqlc.arg(id)::text AND revoked_at IS NULL AND expires_at > now()
      AND last_used_at < now() - interval '5 minutes'
    RETURNING id
)
SELECT s.user_id, (s.revoked_at IS NULL AND s.expires_at > now())::bool AS active,
       (SELECT count(*) FROM touched)::int AS touched
FROM auth_sessions s WHERE s.id = sqlc.arg(id)::text;

-- name: ListAuthSessions :many
SELECT * FROM auth_sessions
WHERE user_id = sqlc.arg(user_id)::int AND revoked_at IS NULL AND expires_at > now()
  AND (sqlc.narg(workspace_id)::text IS NULL OR workspace_id = sqlc.narg(workspace_id)::text)
ORDER BY last_used_at DESC, id;

-- name: RevokeAuthSession :execrows
UPDATE auth_sessions SET revoked_at = now(), revoked_reason = sqlc.arg(reason)::text
WHERE id = sqlc.arg(id)::text AND user_id = sqlc.arg(user_id)::int AND revoked_at IS NULL AND expires_at > now()
  AND (sqlc.narg(workspace_id)::text IS NULL OR workspace_id = sqlc.narg(workspace_id)::text);

-- name: RevokeOtherAuthSessions :execrows
UPDATE auth_sessions SET revoked_at = now(), revoked_reason = sqlc.arg(reason)::text
WHERE user_id = sqlc.arg(user_id)::int AND id <> sqlc.arg(keep_id)::text AND revoked_at IS NULL AND expires_at > now()
  AND (sqlc.narg(workspace_id)::text IS NULL OR workspace_id = sqlc.narg(workspace_id)::text);

-- Rows nobody can use any more are kept for thirty days, then removed when the same user next signs in.
-- name: PruneAuthSessions :exec
DELETE FROM auth_sessions
WHERE user_id = sqlc.arg(user_id)::int
  AND (expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days');
