// The due-check logic behind server.js's setInterval loop, pulled out into
// its own module so it's unit-testable against a fake store and a fake
// sender - no real Postgres, no real Resend, no waiting on real timers.
// Both `subscriptionStore` and `sendDigestForSubscription` are passed in
// (rather than required directly) for exactly that reason: a test can hand
// in stand-ins instead of the real lib/subscriptionStore.js and
// lib/sendDigest.js modules.

// Parses a subscription's "HH:MM" send_time_utc, falling back to 08:00 for
// anything malformed rather than letting a bad value wedge the scheduler.
function parseSendTimeUtc(sendTimeUtc) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(sendTimeUtc || '');
  if (!match) return { hour: 8, minute: 0 };
  const hour = Math.min(23, parseInt(match[1], 10));
  const minute = Math.min(59, parseInt(match[2], 10));
  return { hour, minute };
}

// The current period's scheduled instant in UTC: today's send_time_utc for
// "daily", the 1st of the current month's send_time_utc for "monthly". Not
// meaningful for "paused"/"immediate", which isDue() handles separately.
function currentScheduledInstant(subscription, nowMs) {
  const { hour, minute } = parseSendTimeUtc(subscription.sendTimeUtc);
  const now = new Date(nowMs);
  const day = subscription.scheduleType === 'monthly' ? 1 : now.getUTCDate();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day, hour, minute, 0, 0);
}

// A "daily"/"monthly" subscription is due once the current period's
// scheduled instant has passed and hasn't been sent yet - so a subscriber
// added after today's (or this month's) time has already gone by gets its
// first send right away, rather than waiting a full extra period, and a
// missed tick (the process was down) just sends slightly late instead of
// being skipped entirely. "immediate" ("as they occur") is always due to
// check - lib/sendDigest.js only actually emails it when there's fresh
// half-year/annual content, never an empty heartbeat. "paused" is never due.
function isDue(subscription, now) {
  const type = subscription.scheduleType;
  if (!type || type === 'paused') return false;
  if (type === 'immediate') return true;

  const target = currentScheduledInstant(subscription, now);
  const lastSentMs = subscription.lastSentAt ? new Date(subscription.lastSentAt).getTime() : 0;
  return now >= target && lastSentMs < target;
}

// `immediate` true runs only the "as they occur" subscriptions (after each refresh, ADR-032), false only the
// others (the 5-minute timer); left out, all of them.
async function runDueDigests({ subscriptionStore, sendDigestForSubscription, immediate, now = () => new Date(), log = console.log, logError = console.error }) {
  if (!subscriptionStore.enabled) return { checked: 0, sent: 0 };

  let subscriptions;
  try {
    subscriptions = await subscriptionStore.listSubscriptions();
  } catch (err) {
    logError('Failed to load subscriptions for digest run:', err.message || err);
    return { checked: 0, sent: 0 };
  }

  const nowMs = now().getTime();
  let sent = 0;
  for (const subscription of subscriptions) {
    if (immediate !== undefined && (subscription.scheduleType === 'immediate') !== immediate) continue;
    if (!isDue(subscription, nowMs)) continue;

    try {
      const result = await sendDigestForSubscription(subscription);
      // Only advance the cursor when something was actually emailed -
      // sendDigestForSubscription() can now decline to send a due but
      // empty digest (see lib/sendDigest.js's isEmptyDigestThrottled(),
      // capping empty ones to at most one per day). Leaving lastSentAt
      // untouched in that case is what makes the throttle's own "time
      // since last sent" check keep working on the next tick, and is
      // harmless either way since nothing new was found in this window to
      // begin with - there's nothing for a later, wider re-check to lose.
      if (result.sent) {
        await subscriptionStore.markSent(subscription.id, new Date(nowMs), result.until || null, result.told);
        sent++;
        log(`Digest sent to ${subscription.email}: ${result.count} report(s).`);
      }
    } catch (err) {
      logError(`Digest failed for ${subscription.email}:`, err.message || err);
    }
  }
  return { checked: subscriptions.length, sent };
}

// Push subscriptions (see lib/pushStore.js/lib/sendPush.js) have no
// schedule of their own to be "due" against - every one of them is checked
// after every refresh, the same way an "immediate" email subscription is. `gone` subscriptions (the push service has permanently
// invalidated them - see lib/webPush.js's sendPush()) are deleted here
// rather than left to fail forever on every future tick.
async function runDuePush({ pushStore, sendPushForSubscription, now = () => new Date(), log = console.log, logError = console.error }) {
  if (!pushStore.enabled) return { checked: 0, sent: 0 };

  let subscriptions;
  try {
    subscriptions = await pushStore.listPushSubscriptions();
  } catch (err) {
    logError('Failed to load push subscriptions for push run:', err.message || err);
    return { checked: 0, sent: 0 };
  }

  let sent = 0;
  for (const subscription of subscriptions) {
    try {
      const result = await sendPushForSubscription(subscription);
      if (result.gone) {
        await pushStore.deletePushSubscription(subscription.endpoint);
        log(`Push subscription gone (endpoint invalidated), removed: ${subscription.endpoint.slice(0, 60)}…`);
        continue;
      }
      // Advances "since" regardless of whether anything matched this time -
      // same reasoning as email's markSent() only running on an actual send
      // would be wrong here: unlike email, push has no per-cycle throttle to
      // preserve, and leaving last_checked_at stale would just make every
      // future tick re-scan a growing window for no benefit.
      await pushStore.markPushChecked(subscription.endpoint, result.until || now());
      if (result.sent > 0) {
        sent++;
        log(`Push sent to ${subscription.endpoint.slice(0, 60)}…: ${result.sent} report(s).`);
      }
    } catch (err) {
      logError(`Push failed for ${subscription.endpoint.slice(0, 60)}…:`, err.message || err);
    }
  }
  return { checked: subscriptions.length, sent };
}

module.exports = {
  isDue,
  runDueDigests,
  runDuePush,
};
