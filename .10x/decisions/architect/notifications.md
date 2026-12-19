# notifications — Architect [DISCOVERED]
- Manual email: `/api/notify` re-derives the report server-side via `findReport` (never trusts client content).
- Digests: `notification_subscriptions` + `lib/digestScheduler.js` + `lib/sendDigest.js`; schedules immediate/daily/monthly.
- Push: `push_subscriptions` + `lib/sendPush.js` + `sw.js`.
- Feeds: `/api/feed` (RSS, `lib/buildFeed.js`), `/api/calendar.ics` (`lib/buildIcs.js`).
