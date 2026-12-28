/**
 * Marketing-site analytics stance: honest no-tracking.
 *
 * Syncbay's public pages load no third-party analytics, advertising or
 * cross-site tracking scripts (no PostHog/Plausible/GA/etc. in the bundle),
 * and set only strictly-necessary session cookies (see /privacy). Because
 * nothing non-essential is stored on a visitor's device, no consent banner
 * is shown — a banner asking permission for tracking that does not happen
 * would be theatre.
 *
 * Product analytics for signed-in workspaces (dashboard traffic/deploy
 * charts) is first-party operational telemetry from Syncbay's own runners,
 * not visitor tracking. Native Pulse Analytics (ROADMAP N2) is the planned
 * cookieless, first-party pageview product for customer services; if any
 * non-essential tracking is ever added to public pages, this stance and the
 * privacy policy must change first, with opt-in consent before collection.
 */
export const NO_TRACKING_NOTICE =
  "No marketing trackers on this site: we set only strictly-necessary session cookies, so there is no consent banner to click through.";
