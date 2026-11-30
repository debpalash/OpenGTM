-- +goose Up
-- One row per signed-in device (a browser, a desktop window's server login, a phone). Access and refresh tokens carry
-- the row's id (claim "sid"), so revoking the row ends that device's access at its next request, and signing out
-- revokes it. refresh_gen is the generation of the newest refresh token issued for the session (0: none was issued,
-- as for an SSO browser sign-in); a refresh rotates it, see docs/go-port/runbooks/device-sessions.md.
--
-- Identity plane, like users and workspace_members: no row-level security. A session belongs to a user, not to a
-- workspace (a password sign-in is valid in every workspace the user belongs to), and it is read before any
-- workspace is known (POST /auth/refresh, the bearer check). Every query filters by user_id; another user's id
-- answers 404. workspace_id is only the SSO scope (sso_ws) the tokens of the session carry, NULL when unscoped.
CREATE TABLE public.auth_sessions (
    id character varying(36) PRIMARY KEY,
    user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    workspace_id character varying(64) REFERENCES public.workspaces(id) ON DELETE CASCADE,
    device_label character varying(120) DEFAULT ''::character varying NOT NULL,
    platform character varying(16) DEFAULT 'unknown'::character varying NOT NULL,
    auth_method character varying(16) DEFAULT 'pwd'::character varying NOT NULL,
    refresh_gen integer DEFAULT 0 NOT NULL,
    rotated_at timestamp with time zone,
    legacy_token_hash character varying(64),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    revoked_reason character varying(32)
);

CREATE INDEX ix_auth_sessions_user_id ON public.auth_sessions USING btree (user_id);
-- A refresh token issued before sessions existed is exchanged for a session at most once.
CREATE UNIQUE INDEX uq_auth_sessions_legacy_token_hash ON public.auth_sessions USING btree (legacy_token_hash)
    WHERE legacy_token_hash IS NOT NULL;
