-- +goose Up
-- Workspace memory: what an agent (or a person) has learned about this workspace's go-to-market, kept across
-- sessions so the workspace gets more useful the longer it is used. Shared by the workspace, not per user; the
-- author of each write is recorded. Additive: binaries built for schema 10 keep working against it.
CREATE TABLE workspace_memory (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id varchar NOT NULL,
 kind text NOT NULL CHECK (kind IN ('icp','positioning','persona','playbook','learning','preference','note')),
 title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
 body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 8192),
 tags text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 20),
 -- Optional record the entry is about (a company, person, lead, sequence, workbook or audience id).
 subject_type text CHECK (subject_type IN ('company','person','lead','sequence','workbook','audience')),
 subject_id text CHECK (char_length(subject_id) <= 255),
 source text NOT NULL DEFAULT 'mcp' CHECK (source IN ('mcp','ui','api','copilot')),
 created_by_token text,
 created_by_user integer REFERENCES users(id) ON DELETE SET NULL,
 updated_by_token text,
 updated_by_user integer REFERENCES users(id) ON DELETE SET NULL,
 archived_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((subject_type IS NULL) = (subject_id IS NULL))
);
-- One active entry per (kind, title): writing the same title again updates it.
CREATE UNIQUE INDEX workspace_memory_active_title ON workspace_memory(workspace_id, kind, lower(title)) WHERE archived_at IS NULL;
CREATE INDEX workspace_memory_recent ON workspace_memory(workspace_id, updated_at DESC) WHERE archived_at IS NULL;
ALTER TABLE workspace_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_memory FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON workspace_memory USING (workspace_id = current_setting('app.workspace_id', true)) WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
