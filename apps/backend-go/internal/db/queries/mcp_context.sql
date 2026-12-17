-- MCP get_workspace_context (tenant tables: run inside tenancy.InWorkspace; workspaces is identity plane).

-- name: McpCtxWorkspace :one
SELECT name, slug, description FROM workspaces WHERE id = sqlc.arg(workspace_id)::text;

-- name: McpCtxCounts :one
SELECT
  (SELECT count(*) FROM company_entities c WHERE c.workspace_id = sqlc.arg(workspace_id)::text)::bigint AS companies,
  (SELECT count(*) FROM person_entities p WHERE p.workspace_id = sqlc.arg(workspace_id)::text)::bigint AS people,
  (SELECT count(*) FROM person_entities p WHERE p.workspace_id = sqlc.arg(workspace_id)::text
      AND lower(trim(coalesce(p.accepted_fields->>'email', ''))) NOT IN ('', 'n/a'))::bigint AS people_with_email,
  (SELECT count(*) FROM leads l WHERE l.workspace_id = sqlc.arg(workspace_id)::text)::bigint AS leads,
  (SELECT count(*) FROM workbooks w WHERE w.workspace_id = sqlc.arg(workspace_id)::text)::bigint AS workbooks,
  (SELECT count(*) FROM signals s WHERE s.workspace_id = sqlc.arg(workspace_id)::text AND coalesce(s.read, false) = false)::bigint AS unread_signals;

-- name: McpCtxCompanyFields :many
-- The accepted field names on Company records, most used first.
SELECT k.key::text AS field, count(*)::bigint AS records
FROM company_entities c, jsonb_object_keys(CASE WHEN jsonb_typeof(c.accepted_fields) = 'object' THEN c.accepted_fields ELSE '{}'::jsonb END) AS k(key)
WHERE c.workspace_id = sqlc.arg(workspace_id)::text
GROUP BY k.key ORDER BY count(*) DESC, k.key LIMIT sqlc.arg(row_limit)::int;

-- name: McpCtxPersonFields :many
SELECT k.key::text AS field, count(*)::bigint AS records
FROM person_entities p, jsonb_object_keys(CASE WHEN jsonb_typeof(p.accepted_fields) = 'object' THEN p.accepted_fields ELSE '{}'::jsonb END) AS k(key)
WHERE p.workspace_id = sqlc.arg(workspace_id)::text
GROUP BY k.key ORDER BY count(*) DESC, k.key LIMIT sqlc.arg(row_limit)::int;
