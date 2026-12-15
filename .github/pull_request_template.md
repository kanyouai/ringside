## What and why

<!-- What does this change, and why is it needed? Link the issue if there is one. -->

## How it was checked

- [ ] `npm run check`
- [ ] `npm test`
- [ ] `cd agent && npm test` (if the agent changed)
- [ ] Tried it by hand in demo mode (`npm run demo`): <!-- which screens / flows -->
- [ ] Tested with a real provider account: <!-- what exactly, or "not tested live" -->

## Safety checklist

- [ ] No secrets, real phone numbers, real contact data or recordings in code, tests or screenshots
- [ ] Changes that decide whether a call is placed, retried or recorded have tests
- [ ] Database changes are a new, additive migration in `server/db.js`
- [ ] User-facing text is plain and says what to do next
