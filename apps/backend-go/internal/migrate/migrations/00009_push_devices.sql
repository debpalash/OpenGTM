-- +goose Up
-- Phones that opted in to push notifications, one row per workspace and device token. Additive: binaries built
-- for schema 8 keep working against it.
CREATE TABLE push_devices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id varchar NOT NULL,
 user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 -- The device session that registered the token: nothing is sent once it is signed out, revoked or expired.
 -- NULL for a token that names no session (minted before schema 8).
 session_id character varying(36) REFERENCES auth_sessions(id) ON DELETE CASCADE,
 platform text NOT NULL CHECK (platform IN ('android','ios')),
 token text NOT NULL,
 -- The server origin as the device knows it; sent back in the payload so a tap opens the right server.
 origin text NOT NULL DEFAULT '',
 events text[] NOT NULL DEFAULT '{}' CHECK (events <@ ARRAY['run.completed','run.failed','draft.review']),
 show_details boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (workspace_id, token)
);
CREATE INDEX push_devices_workspace_user ON push_devices(workspace_id, user_id);
ALTER TABLE push_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON push_devices USING (workspace_id = current_setting('app.workspace_id', true)) WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
