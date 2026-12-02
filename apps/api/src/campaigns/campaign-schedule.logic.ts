// Rules for broadcasts scheduled to send later. Pure functions, so they can be checked without a database
// (campaign-schedule.logic.check.ts).

/** A scheduled time must be at least this far ahead, so a slow click does not turn it into "send now". */
export const MIN_LEAD_MS = 60 * 1000;
/** And at most this far ahead. Templates, audiences and opt-ins drift; months ahead is almost always a mistake. */
export const MAX_AHEAD_MS = 60 * 24 * 3600 * 1000;
/**
 * If the server was down at the scheduled time (for example the account was suspended), a broadcast up to this late is
 * still sent when the server comes back. Later than that it is not sent: a promotion arriving a day late can do more
 * harm than good, so it is marked as missed and someone can schedule it again.
 */
export const LATE_GRACE_MS = 6 * 3600 * 1000;

export type ScheduleCheck = { ok: true; at: Date } | { ok: false; message: string };

/** Validates the time chosen in the broadcast form (an ISO string with a time zone, as the browser sends it). */
export function checkScheduleTime(value: string, now: Date): ScheduleCheck {
  const at = new Date(value);
  if (!value || Number.isNaN(at.getTime())) return { ok: false, message: 'The scheduled time is not a valid date.' };
  if (at.getTime() < now.getTime() + MIN_LEAD_MS) {
    return { ok: false, message: 'The scheduled time has to be at least a minute from now. To send right away, choose "Send now".' };
  }
  if (at.getTime() > now.getTime() + MAX_AHEAD_MS) {
    return { ok: false, message: 'A broadcast can be scheduled at most 60 days ahead.' };
  }
  return { ok: true, at };
}

/** What to do with a scheduled broadcast now: wait, start sending, or give up because its time passed too long ago. */
export function scheduleDecision(scheduledAt: Date, now: Date): 'wait' | 'start' | 'missed' {
  const late = now.getTime() - scheduledAt.getTime();
  if (late < 0) return 'wait';
  return late > LATE_GRACE_MS ? 'missed' : 'start';
}
