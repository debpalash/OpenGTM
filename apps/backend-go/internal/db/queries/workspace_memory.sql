-- Workspace memory (migration 00011, FORCE RLS: run inside tenancy.InWorkspace). The statements also filter
-- workspace_id on top of RLS.

-- name: WsMemoryUpsert :one
INSERT INTO workspace_memory
    (workspace_id, kind, title, body, tags, subject_type, subject_id, source,
     created_by_token, created_by_user, updated_by_token, updated_by_user)
VALUES
    (sqlc.arg(workspace_id)::text, sqlc.arg(kind)::text, sqlc.arg(title)::text, sqlc.arg(body)::text,
     sqlc.arg(tags)::text[], sqlc.narg(subject_type)::text, sqlc.narg(subject_id)::text, sqlc.arg(source)::text,
     sqlc.narg(token_id)::text, sqlc.narg(user_id)::int, sqlc.narg(token_id)::text, sqlc.narg(user_id)::int)
ON CONFLICT (workspace_id, kind, lower(title)) WHERE archived_at IS NULL DO UPDATE SET
    title = EXCLUDED.title, body = EXCLUDED.body, tags = EXCLUDED.tags,
    subject_type = EXCLUDED.subject_type, subject_id = EXCLUDED.subject_id, source = EXCLUDED.source,
    updated_by_token = EXCLUDED.updated_by_token, updated_by_user = EXCLUDED.updated_by_user, updated_at = now()
RETURNING id::text AS id, (xmax = 0)::bool AS created, kind, title, body, tags, subject_type, subject_id, source,
    created_at, updated_at;

-- name: WsMemoryCountActive :one
SELECT count(*)::bigint FROM workspace_memory WHERE workspace_id = sqlc.arg(workspace_id)::text AND archived_at IS NULL;

-- name: WsMemoryFindActive :one
SELECT id::text AS id FROM workspace_memory
WHERE workspace_id = sqlc.arg(workspace_id)::text AND kind = sqlc.arg(kind)::text
  AND lower(title) = lower(sqlc.arg(title)::text) AND archived_at IS NULL;

-- name: WsMemorySearch :many
-- Every pattern must match the entry's title, body or tags (AND of terms). Patterns are built in Go with
-- sqllike.Contains; an empty array lists everything. kind '' means any kind.
SELECT id::text AS id, kind, title, body, tags, subject_type, subject_id, source, created_at, updated_at
FROM workspace_memory m
WHERE m.workspace_id = sqlc.arg(workspace_id)::text AND m.archived_at IS NULL
  AND (sqlc.arg(kind)::text = '' OR m.kind = sqlc.arg(kind)::text)
  AND (sqlc.arg(subject_type)::text = '' OR (m.subject_type = sqlc.arg(subject_type)::text AND m.subject_id = sqlc.arg(subject_id)::text))
  AND NOT EXISTS (
    SELECT 1 FROM unnest(sqlc.arg(patterns)::text[]) AS p(pattern)
    WHERE NOT ((m.title || ' ' || m.body || ' ' || array_to_string(m.tags, ' ')) ILIKE p.pattern ESCAPE '\')
  )
ORDER BY m.updated_at DESC, m.id
LIMIT sqlc.arg(row_limit)::int;

-- name: WsMemoryArchive :one
UPDATE workspace_memory SET archived_at = now(), updated_at = now(),
    updated_by_token = sqlc.narg(token_id)::text, updated_by_user = sqlc.narg(user_id)::int
WHERE workspace_id = sqlc.arg(workspace_id)::text AND id::text = sqlc.arg(id)::text AND archived_at IS NULL
RETURNING id::text AS id, kind, title;
