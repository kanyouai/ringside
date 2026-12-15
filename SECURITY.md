# Security policy

## Reporting a vulnerability

Please report security problems **privately**, not in public issues:

- Use GitHub's **"Report a vulnerability"** button (Security → Advisories) on this repository
  (maintainers: enable private vulnerability reporting in the repository settings), or
- contact the KanyouAI maintainers through the contact listed on the [KanyouAI GitHub organisation](https://github.com/kanyouai).

Include what you found, how to reproduce it, and what an attacker could do with it. We aim to
acknowledge reports within 5 working days and will tell you what we plan to do. Please give us
reasonable time to fix the problem before you disclose it.

Never test against someone else's deployment, and never place calls or send messages to
real people while testing.

## Supported versions

Only the latest release receives security fixes during pre-release.

## How the app protects you (and what you must do)

| Area | Built in | Your part |
|---|---|---|
| Secrets | `SESSION_SECRET` and `AI_AGENT_SHARED_SECRET` are checked at start-up; production refuses placeholders and short values. API keys saved in the app are encrypted (AES-256-GCM) and never returned in full. | Generate secrets with `npm run setup`; keep `.env` out of git and backed up privately. |
| Sign-in | bcrypt passwords, rate-limited login, session cookie `HttpOnly` + `SameSite=Lax` (+ `Secure` over HTTPS), CSRF token on every state-changing request. Interactive first admin setup uses a code from the server log. The isolated in-memory demo signs in automatically on loopback. | Use HTTPS. Give teammates the `caller` role unless they need admin. |
| Twilio webhooks | `X-Twilio-Signature` checked against `APP_URL` on every webhook; switching it off is refused in production. Recording downloads only send credentials to `api.twilio.com`. | Set `APP_URL` to the exact public address. |
| Skills and MCP | Only administrators can configure tools, reporting access and skills. External bearer tokens are encrypted, and only a digest of the reporting token is stored. | Review imported text. Treat servers, descriptions and output as untrusted. Use read-only credentials and keep the private URL allowlist small. See [connection limits](docs/extensions.md). |
| Agent link | HMAC-signed requests with timestamp and nonce (replay protection); signed, expiring stream tokens. Agent tools are limited (template-only texts, max 2 per call). | Use a long random `AI_AGENT_SHARED_SECRET` shared only by the app and agent. |
| Data | Parameterised SQL, upload size limits (10–20 MB) and file-type checks, recordings served only to signed-in users from the recordings folder. Retention settings for recordings and transcripts. | Choose retention periods that fit your obligations; restrict server access. |
| Prompt injection | Imported contact fields are cleaned before going into prompts and are fenced as untrusted data; they cannot change tools or permissions. | Review your agent instructions; keep the default safety rules. |

## Known limitations

- Single-instance design; run one app container per database.
- No per-user permissions beyond `admin` / `caller`.
- The app's own tests mock Twilio and the AI providers; provider-side security settings
  (Twilio geo-permissions, spending limits) are yours to configure. Setting a spending limit
  in each provider account is strongly recommended.
