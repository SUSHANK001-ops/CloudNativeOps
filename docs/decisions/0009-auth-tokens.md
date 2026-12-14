# ADR 0009: Short-lived JWTs plus rotating, hashed refresh tokens in HttpOnly cookies

Status: accepted

## Decision

- **Access token:** HS256 JWT valid for 15 minutes, with `iss`, `aud` and algorithm pinned on verification. The SPA keeps it in memory only, never in localStorage. Claims: `sub`, `email`, `role`, `type=access`.
- **Refresh token:** 48 random bytes, sent as cookie `tf_refresh` with `HttpOnly; SameSite=Strict; Path=/api/v1/auth` (`Secure` when `COOKIE_SECURE=true`). Only the SHA-256 hash is stored.
- **Rotation:** every refresh revokes the presented token with a compare-and-set (`UPDATE ... WHERE revoked_at IS NULL`) and issues a successor in the same family. If the presented token was already rotated, the whole family is revoked (`REFRESH_TOKEN_REUSED`), which logs out the thief and the victim alike.
- **Revocation:** logout revokes the family. Logout-all, a password change and a role change revoke every family of the user.
- **Passwords:** bcrypt (cost 12, via `bcryptjs`, which is the bcrypt algorithm in pure JavaScript and needs no native build in Alpine images). The policy is 10–72 characters with a letter and a digit (72 bytes is bcrypt's input limit). Logins for unknown emails are compared against a dummy hash, so response timing does not reveal which emails are registered.
- **Authorization:** roles are `USER` and `ADMIN`. Ownership is checked on every task route, and other users' tasks return 404 rather than 403, so task IDs cannot be probed.

## Consequences

- An access token cannot be revoked before it expires. The window is at most 15 minutes. A denylist keyed on `jti` would close it, at the cost of a Redis lookup per request.
- HS256 means every verifier holds the signing secret. Phase 2 should move to RS256/EdDSA with a JWKS endpoint, so that only auth-service can sign.
