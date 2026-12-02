// Run with: npx tsx src/campaigns/campaign-schedule.logic.check.ts
import assert from 'node:assert/strict';
import { checkScheduleTime, scheduleDecision } from './campaign-schedule.logic';

const now = new Date('2026-12-02T10:00:00.000Z');
const plus = (min: number) => new Date(now.getTime() + min * 60_000);

const inAnHour = checkScheduleTime(plus(60).toISOString(), now);
assert.equal(inAnHour.ok, true);
assert.equal(inAnHour.ok && inAnHour.at.toISOString(), '2026-12-02T11:00:00.000Z');
// The browser sends the person's local time with its offset; it is the same instant.
const ist = checkScheduleTime('2026-12-02T18:30:00+05:30', now);
assert.equal(ist.ok && ist.at.toISOString(), '2026-12-02T13:00:00.000Z');
console.log('ok  valid times, including a time zone offset');

assert.equal(checkScheduleTime('', now).ok, false);
assert.equal(checkScheduleTime('tomorrow', now).ok, false);
assert.equal(checkScheduleTime(plus(-5).toISOString(), now).ok, false, 'in the past');
assert.equal(checkScheduleTime(plus(0.5).toISOString(), now).ok, false, 'less than a minute ahead');
assert.equal(checkScheduleTime(plus(61 * 24 * 60).toISOString(), now).ok, false, 'more than 60 days ahead');
assert.equal(checkScheduleTime(plus(59 * 24 * 60).toISOString(), now).ok, true);
console.log('ok  rejected times');

assert.equal(scheduleDecision(plus(1), now), 'wait');
assert.equal(scheduleDecision(now, now), 'start');
assert.equal(scheduleDecision(plus(-30), now), 'start', 'half an hour late: still sent');
assert.equal(scheduleDecision(plus(-6 * 60), now), 'start', 'exactly at the grace limit');
assert.equal(scheduleDecision(plus(-6 * 60 - 1), now), 'missed', 'server was down for longer');
console.log('ok  wait / start / missed');
