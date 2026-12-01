# Device pairing

A signed-in desktop window or browser can sign a phone in without the password being typed on the phone. The user
opens **Settings → Devices → Pair a phone**, the phone presents the one-time code shown there, and the user approves
that phone on the computer. The phone receives a [device session](device-sessions.md) of its own. Pairing needs a
server at schema 10 (v4.0.0).

## What the user does

1. On the computer: **Settings → Devices → Pair a phone**. The panel shows a QR code, the same code as text
   (`XXXX-XXXX-XXXX`), the server address, and where a phone must be to reach that address.
2. On the phone, one of:
   - Scan the QR code with the phone's camera app and open it in OpenGTM. The app shows the full server address and
     the code. Nothing is sent until the user chooses **Pair this phone**.
   - In OpenGTM, choose **Pair with a computer** on the connection screen or the sign-in screen and type the server
     address and the code.
3. The phone shows a six-digit number. The computer shows the phone's name and a number. If they match, choose
   **Approve** on the computer; otherwise **Deny**.
4. The phone opens the server, signed in. It is listed under **Settings → Devices** as **Paired from another device**.

The apps have no QR scanner of their own. Scanning relies on the phone's camera app offering to open an
`opengtm://` link, which not every camera or scanner app does; some only show the text. Typing the code always works.

## Protocol

| Route | Caller | Answers |
|---|---|---|
| `POST /auth/pairing` | signed-in device session | `201` with the code, once. Withdraws that session's previous open code. `403` for a token that names no session |
| `GET /auth/pairing/{id}` | the creating session | `200` status, and while a phone waits its name, platform and verification number |
| `POST /auth/pairing/{id}/approve`, `.../deny` | the creating session | `200`; `409` in the wrong state; `410` expired |
| `POST /auth/pairing/claim` `{code, device_label?, device_platform?}` | phone, no identity | `200` claim token and verification number; `404` unknown, `409` used, `410` expired |
| `POST /auth/pairing/redeem` `{claim_token}` | phone, no identity | `202` until approved, then `200` with the token pair, once; `403` denied, `404`, `409`, `410` |

Any other user, and any other session of the same user, gets `404` for a pairing id. Statuses are `pending`,
`claimed`, `approved`, `used`, `denied`, `cancelled` and `expired`.

The QR code holds `opengtm://pair?server=<origin>&code=<code>` and nothing else. The app accepts it over the custom
scheme only, with the same rules for `server` as for a typed address: an HTTPS origin, or HTTP on the device itself.
An `https://` link or a notification cannot start pairing.

## What protects it

- The code is 12 Crockford base32 symbols (60 bits), valid for 5 minutes, single use. Only its SHA-256 is stored, as
  is the phone's claim token.
- The first phone to present a code claims it. Nothing is issued until the creating session approves that claim, and
  the person compares the six-digit number on both screens. This is what stops someone who photographed the code.
- Approval counts only while the approving session is still signed in and the user active, checked when the phone
  collects its session.
- The paired session carries the approver's user, SSO workspace scope (`sso_ws`) and authentication methods
  (`amr`). It never reaches more than the approver does. It does have a refresh token and the ordinary session
  lifetime (`REFRESH_TOKEN_EXPIRE_MINUTES`), including when the approver is an SSO browser sign-in, which has none.
- Rate limits: 10 codes a minute per user; 10 claims a minute and 60 an hour per client address; 120 requests a
  minute for redeem (per address) and for the owner routes. Behind a reverse proxy, client addresses are only as
  accurate as the proxy headers the API trusts.

**Links from others.** Any app or web page can open an `opengtm://pair` link, naming a server and a code of its
choosing. If a user confirms such a link and its sender approves the claim, the phone is signed in to the sender's
account, or to the sender's server, and what the user then enters is visible there. The app therefore shows the full
address, says that nothing has been sent, and asks the user to continue only if their own computer is showing the
code. Tell users the same. The verification number protects the computer's owner; it cannot protect a user who has
no computer showing it.

A link for the server the phone is signed in to is refused: sign out first. A link for any other server says which
server the phone will leave. If the phone still holds an older session for that server, pairing replaces it and asks
the server to end it.

## After pairing

The paired session is an ordinary device session. **Sign out** on the phone, **Switch server**, revoking it from the
devices list, a password reset by an administrator, reuse of a replaced refresh token and expiry all end it: its
tokens are refused and the server stops sending it [push notifications](device-sessions.md#phone-notifications).
Signing out the computer that approved it does not end it. To cut off a lost phone, revoke its row.

## Which addresses work

The phone connects to the same HTTPS address the computer is using; no cleartext or certificate exception is added.

| Computer connected to | Pairing |
|---|---|
| A public HTTPS address | Offered |
| A private-network or VPN HTTPS address | Offered. The phone must be on that network and trust the certificate |
| `localhost`, `127.0.0.1`, including the Windows local engine | Not offered. A phone cannot reach it |
| Plain HTTP | Not offered |

Pairing with the Windows local engine over the LAN is not implemented. The phone's origin must be allowed if the
server restricts `CORS_ORIGINS` (`https://localhost` for Android, `capacitor://localhost` for iOS), as for signing in
with a password. A reverse proxy must pass `/auth/pairing` to the API; the bundled nginx configuration passes all of
`/auth/`.

## Storage

`auth_pairings` (migration 10) is identity-plane, like `auth_sessions`: no row-level security, every signed-in query
filters by user and creating session. Challenges that expired more than a day ago are deleted when the same user creates a new one.
Rows are deleted with their user, workspace scope or creating session. The migration only creates a table and
indexes.

## Troubleshooting

| Phone says | Cause |
|---|---|
| Could not reach the server | The phone cannot connect to that address: network, VPN, certificate or CORS |
| That code is not valid | Mistyped, or typed for another server. A server older than v4.0.0 answers this way too, or the app says it does not support pairing |
| That code has expired | Older than 5 minutes, or replaced by **New code** |
| That code was already used | Another phone presented it first, or this phone retried. Get a new code |
| Pairing was declined on the computer | **Deny**, or the approving session signed out before the phone collected |
| Too many attempts | Rate limit. Wait a minute |

If the computer says **This server does not support pairing yet**, upgrade the server. **Sign out and in again on
this device** means the computer's token predates device sessions.
