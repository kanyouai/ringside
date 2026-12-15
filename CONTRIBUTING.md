# Contributing

Thanks for helping. This project is maintained by KanyouAI. Bug reports, fixes,
documentation and new provider adapters are all welcome.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on the approach.
- Security problems: do **not** open a public issue. See [SECURITY.md](SECURITY.md).
- Out of scope: email campaigns, billing, a full CRM. The project stays a focused calling tool.

## Set up

```bash
npm ci
npm ci --prefix agent
npm run setup -- --local
npm run demo                  # synthetic data, simulated calls, no accounts needed
```

Node.js 22 LTS is what the Docker images use; the minimum for the app is 20.18.1. After switching Node major versions,
run `npm rebuild better-sqlite3`.

## Making a change

1. Branch from `main`.
2. Keep the stack: Express, plain-JS frontend (no build step, no framework), SQLite via
   `better-sqlite3`. Prefer small changes that read like the surrounding code.
3. Database changes go in a new entry at the end of `MIGRATIONS` in `server/db.js`. Migrations
   must be additive and safe to run on an existing database. Never edit an old one.
4. Add or update tests for behaviour you change, especially anything that decides whether a
   call is placed, retried or recorded.
5. Run everything:
   ```bash
   npm run check
   npm test
   npm test --prefix agent
   ```
6. Open a pull request using the template. Describe what you checked by hand.

## Ground rules for calling code

- Never place a real call, send a real text or contact real people in tests or examples.
  Use the fake Twilio client in `test/helpers.js`, demo mode, and numbers from fictional
  ranges (UK: `0113 496 0xxx`, `0161 496 0xxx`, `020 7946 0xxx`).
- Never commit secrets, real customer data, real phone numbers or real recordings.
  Screenshots must use synthetic data (demo mode).
- A timeout from a provider does not prove that nothing happened. Don't add automatic
  retries for call creation.
- AI output is an inference. Keep it labelled that way, and never let the agent claim an
  action succeeded unless the API confirmed it.
- Treat imported contact data as untrusted input everywhere (prompts, HTML, CSV exports).

## Style

- ES modules, 2-space indent, single quotes, semicolons.
- User-facing text: plain, short sentences. Say what happened and what to do next.
- UI: reuse the classes and tokens in `public/css/app.css`; keep labels on every field and
  visible focus states.

## Licence of contributions

Contributions to Ringside are released under the [MIT license](LICENSE).
