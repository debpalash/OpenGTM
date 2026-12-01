-- +goose Up
-- Pairing a phone with a signed-in desktop or browser session. The signed-in session creates a challenge and shows
-- its one-time code (as a QR code and as text); the phone presents the code (claim), the signed-in session approves
-- that phone, and the phone then collects a device session of its own, once. Only hashes of the code and of the
-- phone's claim token are stored. status: pending -> claimed -> approved -> used, or denied; a row past expires_at
-- is expired whatever its status says. See docs/go-port/runbooks/device-pairing.md.
--
-- Identity plane, like auth_sessions: no row-level security. A challenge belongs to a user, the phone reads it
-- before it has any identity, and every statement a signed-in caller reaches filters by user_id and by the session
-- that created the row. workspace_id and amr are the creating session's SSO scope and authentication methods, which
-- the paired session inherits unchanged: pairing never grants more than the approver has.
CREATE TABLE public.auth_pairings (
    id character varying(36) PRIMARY KEY,
    user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    created_session_id character varying(36) NOT NULL REFERENCES public.auth_sessions(id) ON DELETE CASCADE,
    workspace_id character varying(64) REFERENCES public.workspaces(id) ON DELETE CASCADE,
    amr json DEFAULT '[]'::json NOT NULL,
    code_hash character varying(64) NOT NULL,
    claim_hash character varying(64),
    verification_code character varying(8),
    device_label character varying(120) DEFAULT ''::character varying NOT NULL,
    platform character varying(16) DEFAULT 'unknown'::character varying NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    claimed_at timestamp with time zone,
    decided_at timestamp with time zone,
    used_at timestamp with time zone,
    session_id character varying(36) REFERENCES public.auth_sessions(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX uq_auth_pairings_code_hash ON public.auth_pairings USING btree (code_hash);
CREATE UNIQUE INDEX uq_auth_pairings_claim_hash ON public.auth_pairings USING btree (claim_hash) WHERE claim_hash IS NOT NULL;
CREATE INDEX ix_auth_pairings_user_id ON public.auth_pairings USING btree (user_id);
