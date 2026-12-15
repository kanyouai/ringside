# Changelog

All notable changes are listed here. Dates are in UTC.

## [Unreleased] — open-source preparation

### Changed
- Renamed the app from Kanyou Dialer to **Ringside**. Internal names that existing installs
  depend on are unchanged: the `X-Kanyou-*` agent headers, Docker container, project and
  volume names, backup file names and the key used to encrypt saved API keys.

### Added
- Step-by-step [tutorial](docs/TUTORIAL.md) with fresh synthetic-data screenshots.
- MIT license for the dialer and bundled agent.
- Temporary local demo with automatic sign-in and a Windows launcher. Use `npm run demo -- --saved` for an existing demo database.
- Skill editor with Markdown import, starter examples, enable controls and per-call instruction snapshots.
- MCP tool discovery, read-only approvals and signed lookups. Separate, revocable reporting access at `/mcp`.
- Responsive activity charts, call history, grouped navigation and setup progress.
- **Guided setup**: `npm run setup` writes `.env` with random secrets; first administrator
  created in the browser with a one-time code from the server log; Set up page with Twilio
  connect (choose a number, preview every change, confirm), AI key entry with Test buttons,
  and readiness checks grouped by configuration, credentials, provider configuration,
  public endpoints, agent and live call.
- **Demo mode** (`npm run demo` / `DEMO_MODE=true`): synthetic contacts and simulated calls
  through the real call handlers; cannot reach a real phone.
- **Agent page** with structured fields (business, goal, approved offer, questions, FAQs,
  limits, escalation, language). Instructions are built from them without an AI call; raw
  editing under Advanced. Each call stores a snapshot and version of the configuration it used.
- **Campaigns page**: preview of eligible and excluded contacts with reasons, explicit
  confirmation, campaign time zone and start time, app-wide stop and resume, "end all live
  AI calls", app-wide concurrency limit.
- **Overview**: setup progress, items needing attention, recent calls and campaigns.
- **Calls**: line status shown separately from outcome; outcome source (person / automatic /
  AI-inferred); confirmed actions; cost basis or "Cost unavailable"; filters for status and source.
- **Contact import check step**: row-level problems with real spreadsheet row numbers,
  explicit country for numbers without a country code, Do-not-call count, example CSV.
- Agent API: `POST /api/agent/actions/do-not-call` (immediate opt-out); `X-Kanyou-Nonce`
  replay protection; `configVersion`, `language`, `businessName` in call context.
- Numbered database migrations (`PRAGMA user_version`); transcript retention setting.
- Tests: reliability, setup/security, demo isolation, backup/restore/upgrade, import check,
  agent failure handling. `npm run check` syntax check. CI workflow.
- CONTRIBUTING, SECURITY, issue and pull request templates, synthetic screenshots.

### Fixed
- Duplicate Twilio "completed" callbacks could finalise a call twice and queue duplicate
  campaign retries.
- A Twilio timeout or network error during call creation was recorded as a failure and could
  lead to a second call; such calls now go to **Needs review** and are reconciled.
- After a restart, AI campaign jobs left mid-dial could be re-queued and redialled.
- Late or out-of-order status callbacks could move a call back to an earlier status.
- Recording downloads could send Twilio credentials to a non-Twilio URL when signature
  checks were off.
- Production could start with placeholder secrets or with Twilio signature checks off.
- AI test calls skipped the Do-not-call list.
- Agent results could be re-applied; unknown agent outcomes became "Not interested".
- The agent told callers a meeting was "booked" when nothing was booked.
- Imported contact fields went into the agent prompt unescaped.
- A failing AI provider made the agent loop on "could you say that again?".
- Job claims were not atomic.
- Import row numbers drifted when files contained blank lines.
- Browser password managers could fill the login password into API key fields on Set up.
- Hard-coded personal names, a UK/Malaysia time-zone pair and a real-looking preview domain.

### Changed
- Navigation: Overview, Contacts, Agent, Campaigns, Calls, Dialer, Settings (the old
  "AI calls" page is split into Agent and Campaigns).
- Agent texts are template-only and limited to two per call.
- AI "meeting" outcomes are stored as **Meeting requested (to confirm)**.
- Default prompts, texts and scripts are neutral; no personal or company names.
- `sample_leads.csv` replaced with synthetic example data.
