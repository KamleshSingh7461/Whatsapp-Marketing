// Run with: npx tsx src/leads/bot-flow.logic.check.ts
import assert from 'node:assert/strict';
import {
  DEFAULT_BOT_CONFIG,
  isWithinSupportHours,
  parseContactDetails,
  parseEventDetails,
  parseServicesSelection,
  stepConversation,
} from './bot-flow.logic';

// IST = UTC+05:30
// Monday 2026-12-07 11:30 IST -> 06:00Z
const MON_IN_HOURS = new Date('2026-12-07T06:00:00.000Z');
// Monday 2026-12-07 20:00 IST -> 14:30Z
const MON_AFTER_HOURS = new Date('2026-12-07T14:30:00.000Z');
// Sunday 2026-12-06 12:00 IST -> 06:30Z
const SUN_MIDDAY = new Date('2026-12-06T06:30:00.000Z');

// 1. Support hours evaluation (Asia/Kolkata, Mon-Sat 10:00-18:00)
assert.equal(isWithinSupportHours(DEFAULT_BOT_CONFIG, MON_IN_HOURS), true);
assert.equal(isWithinSupportHours(DEFAULT_BOT_CONFIG, MON_AFTER_HOURS), false);
assert.equal(isWithinSupportHours(DEFAULT_BOT_CONFIG, SUN_MIDDAY), false);

// 2. First contact: any message triggers Welcome & Main Menu
{
  const r1 = stepConversation({
    currentState: 'IDLE',
    currentCategory: null,
    currentData: {},
    botPaused: false,
    lastCustomerMsgAt: null,
    phone: '919876543210',
    inbound: { text: 'Hello' },
    config: DEFAULT_BOT_CONFIG,
    now: MON_IN_HOURS,
  });
  assert.equal(r1.nextState, 'MAIN_MENU');
  assert.equal(r1.outboundMessages.length, 1);
  assert.equal(r1.outboundMessages[0].kind, 'list');
}

// 3. Full Broadcasting flow: Menu -> Event Type -> Details -> Services -> Contact -> Lead Created
{
  const rMenu = stepConversation({
    currentState: 'MAIN_MENU',
    currentCategory: null,
    currentData: {},
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543210',
    inbound: { text: '1', interactiveId: 'MENU_BROADCASTING', interactiveTitle: 'Broadcasting & Prod.' },
    config: DEFAULT_BOT_CONFIG,
    now: MON_IN_HOURS,
  });
  assert.equal(rMenu.nextState, 'BROADCAST_EVENT_TYPE');
  assert.equal(rMenu.nextCategory, 'BROADCASTING');

  const rSport = stepConversation({
    currentState: rMenu.nextState,
    currentCategory: rMenu.nextCategory,
    currentData: rMenu.nextData,
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543210',
    inbound: { text: 'Cricket', interactiveId: 'EVT_CRICKET', interactiveTitle: 'Cricket' },
    config: DEFAULT_BOT_CONFIG,
    now: MON_IN_HOURS,
  });
  assert.equal(rSport.nextState, 'BROADCAST_EVENT_DETAILS');
  assert.equal(rSport.nextData.eventType, 'Cricket');

  // Unrelated noise in details step should not overwrite/advance
  const rNoise = stepConversation({
    currentState: rSport.nextState,
    currentCategory: rSport.nextCategory,
    currentData: rSport.nextData,
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543210',
    inbound: { text: 'hi' },
    config: DEFAULT_BOT_CONFIG,
    now: MON_IN_HOURS,
  });
  assert.equal(rNoise.nextState, 'BROADCAST_EVENT_DETAILS');
  assert.equal(rNoise.eventLabel, 'UNRELATED_IN_EVENT_DETAILS');

  const rDetails = stepConversation({
    currentState: rSport.nextState,
    currentCategory: rSport.nextCategory,
    currentData: rSport.nextData,
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543210',
    inbound: {
      text: 'Event Name: Mumbai Premier T20\nLocation: Mumbai\nDate: 2027-01-15\nDays: 3',
    },
    config: DEFAULT_BOT_CONFIG,
    now: MON_IN_HOURS,
  });
  assert.equal(rDetails.nextState, 'BROADCAST_SERVICES');
  assert.equal(rDetails.nextData.eventName, 'Mumbai Premier T20');
  assert.equal(rDetails.nextData.location, 'Mumbai');

  const rSvc = stepConversation({
    currentState: rDetails.nextState,
    currentCategory: rDetails.nextCategory,
    currentData: rDetails.nextData,
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543210',
    inbound: { text: '1, 2, 3' },
    config: DEFAULT_BOT_CONFIG,
    now: MON_IN_HOURS,
  });
  assert.equal(rSvc.nextState, 'BROADCAST_CONTACT');
  assert.deepEqual(rSvc.nextData.servicesRequired, [
    'Live sports streaming',
    'Multi-camera production',
    'Scoreboard and graphics integration',
  ]);

  const rContact = stepConversation({
    currentState: rSvc.nextState,
    currentCategory: rSvc.nextCategory,
    currentData: rSvc.nextData,
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543210',
    inbound: {
      text: 'Name: Arjun Mehta\nOrganisation: Mumbai Cricket Club\nEmail: arjun@mcc.in\nPhone: 9820012345',
    },
    config: DEFAULT_BOT_CONFIG,
    now: MON_IN_HOURS,
  });
  assert.equal(rContact.nextState, 'COMPLETED');
  assert.equal(rContact.upsertLead?.category, 'BROADCASTING');
  assert.equal(rContact.upsertLead?.department, 'Broadcasting Team');
  assert.equal(rContact.upsertLead?.data.customerName, 'Arjun Mehta');
  assert.equal(rContact.upsertLead?.data.email, 'arjun@mcc.in');
  assert.equal(rContact.contactDisplayName, 'Arjun Mehta');
}

// 4. Courses & Master Classes flow: BOTH links always shared regardless of choice
{
  const cfg = {
    ...DEFAULT_BOT_CONFIG,
    courseUrl: 'https://learn.fgsnlive.com/courses',
    masterClassUrl: 'https://learn.fgsnlive.com/masterclass',
  };

  const rMenu = stepConversation({
    currentState: 'MAIN_MENU',
    currentCategory: null,
    currentData: {},
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543211',
    inbound: { text: '2' },
    config: cfg,
    now: MON_IN_HOURS,
  });
  assert.equal(rMenu.nextState, 'COURSE_INTEREST');

  // User picks ONLY "Professional Courses" -> BOTH links must still be sent!
  const rPick = stepConversation({
    currentState: rMenu.nextState,
    currentCategory: rMenu.nextCategory,
    currentData: rMenu.nextData,
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543211',
    inbound: { text: 'Professional Courses', interactiveId: 'COURSE_OPT_COURSES' },
    config: cfg,
    now: MON_IN_HOURS,
  });
  assert.equal(rPick.nextState, 'COURSE_ASSISTANCE');
  assert.equal(rPick.outboundMessages.length, 2);
  assert.equal(rPick.outboundMessages[0].kind, 'text');
  if (rPick.outboundMessages[0].kind === 'text') {
    assert.ok(rPick.outboundMessages[0].text.includes('https://learn.fgsnlive.com/courses'));
    assert.ok(rPick.outboundMessages[0].text.includes('https://learn.fgsnlive.com/masterclass'));
  }
  assert.equal(rPick.upsertLead?.category, 'COURSES');
  assert.equal(rPick.upsertLead?.department, 'FGSN Learn Team');

  const rAssist = stepConversation({
    currentState: rPick.nextState,
    currentCategory: rPick.nextCategory,
    currentData: rPick.nextData,
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543211',
    inbound: { text: 'Help me choose course', interactiveId: 'ASSIST_CHOOSE' },
    config: cfg,
    now: MON_IN_HOURS,
  });
  assert.equal(rAssist.nextState, 'COURSE_LEAD_CAPTURE');

  const rCap = stepConversation({
    currentState: rAssist.nextState,
    currentCategory: rAssist.nextCategory,
    currentData: rAssist.nextData,
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543211',
    inbound: { text: 'Priya Nair\npriya@example.com\nStudent\nSports Commentary' },
    config: cfg,
    now: MON_IN_HOURS,
  });
  assert.equal(rCap.nextState, 'COMPLETED');
  assert.equal(rCap.upsertLead?.data.customerName, 'Priya Nair');
  assert.equal(rCap.upsertLead?.data.email, 'priya@example.com');
}

// 5. Human handover during Broadcasting flow retains Broadcasting Team & respects Sunday outside hours
{
  const rHuman = stepConversation({
    currentState: 'BROADCAST_EVENT_DETAILS',
    currentCategory: 'BROADCASTING',
    currentData: { eventType: 'Football' },
    botPaused: false,
    lastCustomerMsgAt: SUN_MIDDAY,
    phone: '919876543212',
    inbound: { text: 'HUMAN' },
    config: DEFAULT_BOT_CONFIG,
    now: SUN_MIDDAY,
  });
  assert.equal(rHuman.nextState, 'HUMAN_SUPPORT');
  assert.equal(rHuman.botPaused, true);
  assert.equal(rHuman.humanHandover, true);
  assert.equal(rHuman.handoverDepartment, 'Broadcasting Team');
  assert.equal(rHuman.upsertLead?.outsideSupportHours, true);
  assert.equal(rHuman.outboundMessages[0].kind, 'text');
  if (rHuman.outboundMessages[0].kind === 'text') {
    assert.ok(rHuman.outboundMessages[0].text.includes('outside its support hours'));
  }
}

// 6. When botPaused is true, bot stays silent
{
  const rPaused = stepConversation({
    currentState: 'HUMAN_SUPPORT',
    currentCategory: 'BROADCASTING',
    currentData: {},
    botPaused: true,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543212',
    inbound: { text: 'We need 8 cameras in Pune' },
    config: DEFAULT_BOT_CONFIG,
    now: MON_IN_HOURS,
  });
  assert.equal(rPaused.outboundMessages.length, 0);
  assert.equal(rPaused.eventLabel, 'BOT_PAUSED_SILENT');
  assert.ok(rPaused.upsertLead?.data.queryText?.includes('8 cameras in Pune'));
}

// 7. Navigation commands: BACK and >24h Expiry Offer
{
  const rBack = stepConversation({
    currentState: 'BROADCAST_SERVICES',
    currentCategory: 'BROADCASTING',
    currentData: { eventType: 'Kabaddi' },
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543213',
    inbound: { text: 'BACK' },
    config: DEFAULT_BOT_CONFIG,
    now: MON_IN_HOURS,
  });
  assert.equal(rBack.nextState, 'BROADCAST_EVENT_DETAILS');

  const oldMsgAt = new Date(MON_IN_HOURS.getTime() - 26 * 3600 * 1000);
  const rExpired = stepConversation({
    currentState: 'BROADCAST_EVENT_DETAILS',
    currentCategory: 'BROADCASTING',
    currentData: { eventType: 'Cricket' },
    botPaused: false,
    lastCustomerMsgAt: oldMsgAt,
    phone: '919876543213',
    inbound: { text: 'Actually let us talk' },
    config: DEFAULT_BOT_CONFIG,
    now: MON_IN_HOURS,
  });
  assert.equal(rExpired.nextState, 'EXPIRED_OFFER');
  assert.equal(rExpired.nextData.previousState, 'BROADCAST_EVENT_DETAILS');
}

// 8. Parsers sanity check
{
  const ev = parseEventDetails('IPL Junior Cup\nDelhi\n12 Jan 2027\n5 days');
  assert.equal(ev.eventName, 'IPL Junior Cup');
  assert.equal(ev.location, 'Delhi');
  assert.equal(ev.eventDate, '12 Jan 2027');
  assert.equal(ev.eventDays, '5 days');

  const sv = parseServicesSelection({ text: 'Complete broadcasting solution' });
  assert.deepEqual(sv, ['Complete broadcasting solution']);

  const ct = parseContactDetails('Rahul Sharma, rahul@sports.in, +91 9811122233', '919811122233');
  assert.equal(ct.email, 'rahul@sports.in');
  assert.equal(ct.customerName, 'Rahul Sharma');
}

// 9. Custom flowConfig overrides from Super Admin (custom welcome + custom sport option)
{
  const customCfg = {
    ...DEFAULT_BOT_CONFIG,
    flowConfig: {
      welcomeMessage: 'Custom FGSN Welcome!',
      eventTypes: [{ id: 'EVT_HOCKEY', title: 'Hockey' }],
    },
  };
  const r1 = stepConversation({
    currentState: 'IDLE',
    currentCategory: null,
    currentData: {},
    botPaused: false,
    lastCustomerMsgAt: null,
    phone: '919876543214',
    inbound: { text: 'Hi' },
    config: customCfg,
    now: MON_IN_HOURS,
  });
  assert.equal(r1.outboundMessages[0].kind, 'list');
  if (r1.outboundMessages[0].kind === 'list') {
    assert.equal(r1.outboundMessages[0].bodyText, 'Custom FGSN Welcome!');
  }

  const rSport = stepConversation({
    currentState: 'BROADCAST_EVENT_TYPE',
    currentCategory: 'BROADCASTING',
    currentData: {},
    botPaused: false,
    lastCustomerMsgAt: MON_IN_HOURS,
    phone: '919876543214',
    inbound: { text: '1' },
    config: customCfg,
    now: MON_IN_HOURS,
  });
  assert.equal(rSport.nextData.eventType, 'Hockey');
}

console.log('bot-flow.logic: all scenarios passed');
