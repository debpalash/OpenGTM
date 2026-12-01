# Device sessions

Every sign-in creates one row in `auth_sessions` (schema 8). The access and refresh tokens of that sign-in carry the
row's id in the `sid` claim. The row is what a user sees under **Settings → Devices**, and revoking it ends that
device's access.

## What a session is

| Column | Meaning |
|---|---|
| `id` | UUID, the `sid` claim of the session's tokens |
| `user_id` | the owner; deleting the user deletes the rows |
| `workspace_id` | the SSO scope (`sso_ws`) of the tokens, `NULL` for a password sign-in, which is valid in every workspace the user belongs to |
| `device_label`, `platform` | what the client said about itself at sign-in (`device_label`, `device_platform` on `POST /auth/token` and `POST /auth/setup`); a missing label is derived from the `User-Agent`. Display only |
| `auth_method` | `pwd`, `sso`, or `pairing` ([device pairing](device-pairing.md)) |
| `refresh_gen`, `rotated_at` | generation of the newest refresh token, and when it was issued. `0`: the session has no refresh token (SSO browser sign-in) |
| `legacy_token_hash` | SHA-256 of the pre-upgrade refresh token this session was created from, see below |
| `created_at`, `last_used_at`, `expires_at` | `last_used_at` moves on every refresh and at most every five minutes on ordinary requests; `expires_at` is the last refresh plus `REFRESH_TOKEN_EXPIRE_MINUTES` |
| `revoked_at`, `revoked_reason` | `sign_out`, `revoked` (from another device), `refresh_reuse`, `password_reset` |

The table is identity-plane, like `users` and `workspace_members`: it has no row-level security, because a session
belongs to a user rather than to a workspace and is read before any workspace is known (`POST /auth/refresh`, the
bearer check). Every statement filters by `user_id`. Rows that nobody could use for thirty days are deleted when the
same user next signs in.

## What ends a session

- **Sign out**: the client calls `POST /auth/logout` with its refresh token, its access token, or both. Always `204`.
- **Revoke from another device**: `DELETE /auth/sessions/{id}`, or `POST /auth/sessions/revoke-others`.
- **An administrator sets a new password** for the user (`PUT /admin/users/{id}/password`): all of that user's
  sessions end. An administrator changing their own password keeps the session making the request.
- **A replaced refresh token comes back** (below).
- **It is not renewed** within `REFRESH_TOKEN_EXPIRE_MINUTES`.

A session that has ended is refused everywhere a token is accepted: the bearer check on every API request (`401
Could not validate credentials`), `POST /auth/refresh` (`401 Invalid refresh token`), and query-token authentication
for event streams and sockets. Revocation therefore takes effect at the device's next request, not at the end of
its access token. An event stream or socket that is already open is not cut; it ends when the client reconnects,
which needs a ticket or token the revoked session can no longer obtain.

The check costs one primary-key read per authenticated request.

## Refresh-token rotation

Each successful `POST /auth/refresh` replaces the refresh token: the response carries generation *n+1* and the
session remembers that *n+1* is now the newest.

- The newest generation rotates the session.
- The generation that was **just** replaced is still honoured for `REFRESH_TOKEN_REUSE_GRACE_SECONDS` (default 60,
  0 to 600) and receives the newest generation again, without rotating a second time. This is what makes two tabs or
  two desktop windows sharing one stored token, and a retry after a response was lost on a bad connection, work.
- Any other generation is a replaced token being presented again. Two parties hold tokens of the session and the
  server cannot tell which is the owner, so the session is revoked (`refresh_reuse`) and both must sign in again.

A stolen refresh token is therefore useful until the owner's next refresh at the latest, and using it after that
ends the session instead of extending it. The cost: a device that lost the response to a refresh and stays offline
for longer than the grace period has to sign in again. Raise the grace period if that happens on your network;
`0` makes refresh tokens strictly single-use.

## Tokens issued before the upgrade

Tokens minted before schema 8 have no `sid` claim.

- **Access tokens** stay valid until they expire (`ACCESS_TOKEN_EXPIRE_MINUTES`, 30 minutes by default). They belong to
  no session, so they are not listed and cannot be revoked individually.
- **Refresh tokens** are accepted **once**: the first refresh creates a session for the device (label from the
  `User-Agent`) and returns tokens bound to it. The same legacy token again is treated like a replaced generation:
  honoured within the grace period, and after it the adopted session is revoked.

Nobody is signed out by the upgrade. Every legacy refresh token has expired `REFRESH_TOKEN_EXPIRE_MINUTES` after the
upgrade at the latest (14 days by default), and from then on every refresh token names a session. To end all
pre-upgrade sessions at once instead, rotate `SECRET_KEY` together with the upgrade; that invalidates every token and
is the only way to do so, with the usual consequences of changing that key for encrypted workspace secrets.

Older desktop builds keep working: they already store the refresh token returned by each refresh. Browsers never
stored a refresh token and are unaffected.

## On the device

When a client learns that its session is gone (a `401` for its current token, or for its refresh token) it removes
the stored tokens, clears its in-memory data, and shows the sign-in page with a one-line notice. Features that keep
a user's data on the device outside that cache register with `onSessionEnded` (`apps/web/src/lib/session-end.ts`)
and delete it there; the same hook runs on **Sign out** and, on a phone, **Switch server**. The offline cache is
expected to register there.

## For other features

The session id is the stable identity of a signed-in device: `identity.Principal.Claims.SessionID` in a handler,
`auth_sessions.id` in the database. A table that hangs data off a device (a push token, for example) should reference
`auth_sessions(id) ON DELETE CASCADE` and treat `revoked_at IS NOT NULL OR expires_at <= now()` as "gone".

## Phone notifications

A push registration records the session that made it (`push_devices.session_id`). Once that session is signed out,
revoked or expired, the server sends it nothing, whether or not the phone can still be reached. A registration made
with a token that names no session is not tied to one.
