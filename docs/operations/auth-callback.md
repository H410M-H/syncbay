# Auth callback failures ("Authentication error: Callback")

GitHub/Google OAuth callback URL is `https://www.syncbay.app/api/auth/callback/<provider>`
(NEXTAUTH_URL host). The GitHub OAuth app's Authorization callback URL must
match it exactly.

A bare `Callback` error means an exception inside the NextAuth callback
handler. Since 2027-01-01 the handler is resilient + observable:

- `linkAccount` token encryption (`VAR_ENCRYPTION_KEY`, 64 hex chars) is
  fail-closed for storage but must not fail sign-in: on encryption error the
  account links with token fields nulled (never plaintext), the error is
  logged as `[auth] OAuth token encryption failed...`, and the jwt callback
  re-upserts encrypted tokens on a later sign-in once the key is fixed.
- The `signIn` callback's persisted-user DB lookup is wrapped: a transient
  DB failure logs `[auth] signIn persisted-user lookup failed...` and OAuth
  sign-in continues (suspended/workspace checks run only on a successful
  lookup).
- NextAuth `logger.error` emits `[auth][<code>]` to server logs (Vercel
  runtime logs; Sentry request-error capture) — check there first, with the
  exact timestamp of a failed attempt.

Env names (values never in chat/docs): `NEXTAUTH_URL`, `NEXTAUTH_SECRET`,
`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `VAR_ENCRYPTION_KEY`, optional
`AUTH_COOKIE_DOMAIN`.
