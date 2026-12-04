// Run with: npx tsx src/leads/bot-engine.service.check.ts
import assert from 'node:assert/strict';
import { BotEngineService } from './bot-engine.service';
import { LeadsService } from './leads.service';

let seq = 0;
const id = (p: string) => `${p}_${++seq}`;

function makeWorld() {
  const db = {
    sequences: new Map<string, number>(),
    configs: [{ id: 'default', botEnabled: true, courseUrl: 'https://fgsnlive.com/courses', masterClassUrl: 'https://fgsnlive.com/mc', broadcastingDept: 'Broadcasting Team', coursesDept: 'FGSN Learn Team', generalDept: 'General Support', supportTimezone: 'Asia/Kolkata', supportStartTime: '00:00', supportEndTime: '23:59', supportWorkingDays: [0, 1, 2, 3, 4, 5, 6] }],
    contacts: [] as any[],
    conversations: [] as any[],
    messages: [] as any[],
    leads: [] as any[],
    leadHistory: [] as any[],
    logs: [] as any[],
    users: [
      { id: 'u_admin', name: 'Super Admin', role: 'ADMIN', isSuperAdmin: true, department: null },
      { id: 'u_agent_br', name: 'Rohan Broadcast', role: 'AGENT', isSuperAdmin: false, department: 'Broadcasting Team' },
    ] as any[],
  };

  const prisma: any = {
    whatsappAutomationConfig: {
      findUnique: async ({ where }: any) => db.configs.find(c => c.id === where.id) ?? null,
      upsert: async ({ where, create, update }: any) => {
        const idx = db.configs.findIndex(c => c.id === where.id);
        if (idx >= 0) {
          db.configs[idx] = { ...db.configs[idx], ...update };
          return db.configs[idx];
        }
        db.configs.push(create);
        return create;
      },
    },
    leadSequence: {
      upsert: async ({ where }: any) => {
        const next = (db.sequences.get(where.prefix) || 0) + 1;
        db.sequences.set(where.prefix, next);
        return { prefix: where.prefix, lastValue: next };
      },
    },
    contact: {
      findUnique: async ({ where }: any) => db.contacts.find(c => c.id === where.id) ?? null,
      findFirst: async ({ where }: any) => {
        if (where?.OR) {
          return db.contacts.find(c => where.OR.some((o: any) => o.phone === c.phone)) ?? null;
        }
        return null;
      },
      create: async ({ data }: any) => {
        const c = { id: id('cnt'), tags: [], ...data, createdAt: new Date(), updatedAt: new Date() };
        db.contacts.push(c);
        return c;
      },
      update: async ({ where, data }: any) => {
        const c = db.contacts.find(x => x.id === where.id);
        Object.assign(c, data, { updatedAt: new Date() });
        return c;
      },
    },
    conversation: {
      findUnique: async ({ where, include }: any) => {
        const c = db.conversations.find(x => x.id === where.id) ?? null;
        if (!c) return null;
        return {
          ...c,
          contact: include?.contact ? db.contacts.find(k => k.id === c.contactId) : undefined,
          messages: include?.messages ? db.messages.filter(m => m.conversationId === c.id) : undefined,
          whatsappLeads: include?.whatsappLeads ? db.leads.filter(l => l.conversationId === c.id) : undefined,
        };
      },
      findFirst: async ({ where }: any) =>
        db.conversations.find(c => where.OR.some((o: any) => (o.id && o.id === c.id) || (o.contactId && o.contactId === c.contactId))) ?? null,
      create: async ({ data }: any) => {
        const conv = {
          botState: 'IDLE',
          botCategory: null,
          botDataJson: {},
          botPaused: false,
          humanHandover: false,
          handoverDepartment: null,
          activeLeadId: null,
          lastCustomerMsgAt: null,
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        db.conversations.push(conv);
        return conv;
      },
      update: async ({ where, data }: any) => {
        const c = db.conversations.find(x => x.id === where.id);
        Object.assign(c, data, { updatedAt: new Date() });
        return c;
      },
    },
    message: {
      create: async ({ data }: any) => {
        const m = { id: id('msg'), createdAt: new Date(), updatedAt: new Date(), ...data };
        db.messages.push(m);
        return m;
      },
      findFirst: async ({ where }: any) =>
        db.messages
          .filter(m => (!where?.conversationId || m.conversationId === where.conversationId) && (!where?.direction || m.direction === where.direction))
          .slice(-1)[0] ?? null,
      findMany: async ({ where }: any) => db.messages.filter(m => m.conversationId === where.conversationId),
    },
    whatsappLead: {
      findUnique: async ({ where, include }: any) => {
        const l = db.leads.find(x => x.id === where.id) ?? null;
        if (!l) return null;
        return {
          ...l,
          contact: include?.contact ? db.contacts.find(c => c.id === l.contactId) : undefined,
          conversation: include?.conversation ? db.conversations.find(c => c.id === l.conversationId) : undefined,
          history: include?.history ? db.leadHistory.filter(h => h.leadId === l.id).reverse() : undefined,
        };
      },
      findMany: async ({ where }: any = {}) => {
        let rows = [...db.leads];
        if (where?.category) rows = rows.filter(r => r.category === where.category);
        if (where?.status) rows = rows.filter(r => r.status === where.status);
        return rows.map(r => ({
          ...r,
          contact: db.contacts.find(c => c.id === r.contactId),
          conversation: db.conversations.find(c => c.id === r.conversationId),
        }));
      },
      count: async ({ where }: any = {}) => (await prisma.whatsappLead.findMany({ where })).length,
      create: async ({ data }: any) => {
        const row = { id: id('lead'), firstResponseAt: null, followUpAt: null, assignedToId: null, assignedToName: null, internalNotes: null, ...data, createdAt: new Date(), updatedAt: new Date() };
        db.leads.push(row);
        return row;
      },
      update: async ({ where, data, include }: any) => {
        const row = db.leads.find(x => x.id === where.id);
        Object.assign(row, data, { updatedAt: new Date() });
        return {
          ...row,
          contact: include?.contact ? db.contacts.find(c => c.id === row.contactId) : undefined,
          conversation: include?.conversation ? db.conversations.find(c => c.id === row.conversationId) : undefined,
        };
      },
    },
    whatsappLeadHistory: {
      create: async ({ data }: any) => {
        const h = { id: id('lh'), createdAt: new Date(), ...data };
        db.leadHistory.push(h);
        return h;
      },
    },
    whatsappAutomationLog: {
      create: async ({ data }: any) => {
        const log = { id: id('log'), createdAt: new Date(), ...data };
        db.logs.push(log);
        return log;
      },
      findMany: async () => [...db.logs].reverse(),
    },
    user: {
      findUnique: async ({ where }: any) => db.users.find(u => u.id === where.id) ?? null,
    },
  };

  const sent: any[] = [];
  const whatsapp: any = {
    sendTextMessage: async (dto: any) => {
      sent.push({ type: 'text', ...dto });
      return { success: true, messageId: id('wamid.txt') };
    },
    sendInteractiveButtons: async (dto: any) => {
      sent.push({ type: 'buttons', ...dto });
      return { success: true, messageId: id('wamid.btn') };
    },
    sendInteractiveList: async (dto: any) => {
      sent.push({ type: 'list', ...dto });
      return { success: true, messageId: id('wamid.lst') };
    },
  };

  const configService: any = { get: () => undefined };
  const botEngine = new BotEngineService(prisma, configService, whatsapp);
  const leadsService = new LeadsService(prisma, whatsapp, botEngine);
  return { db, sent, botEngine, leadsService };
}

(async () => {
  const w = makeWorld();
  const phone = '919876543210';

  // 1. Simulate incoming "Hi" -> Broadcasting full flow -> creates FGSN-WA-BR-000001
  await w.botEngine.simulateInbound({ phone, text: 'Hi' });
  await w.botEngine.simulateInbound({ phone, interactiveId: 'MENU_BROADCASTING', interactiveTitle: 'Broadcasting & Prod.' });
  await w.botEngine.simulateInbound({ phone, interactiveId: 'EVT_CRICKET', interactiveTitle: 'Cricket' });
  await w.botEngine.simulateInbound({ phone, text: 'FGSN Cup\nMumbai\n2027-02-10\n4 days' });
  await w.botEngine.simulateInbound({ phone, text: '1, 2' });
  const brDone = await w.botEngine.simulateInbound({
    phone,
    text: 'Vikram Rao\nFGSN Academy\nvikram@fgsn.in\n9876543210',
  });

  assert.equal(brDone.stateAfter, 'COMPLETED');
  assert.equal(brDone.leadCode, 'FGSN-WA-BR-000001');
  assert.equal(w.db.leads.length, 1);
  assert.equal(w.db.leads[0].department, 'Broadcasting Team');

  // 2. Same customer starts a SECOND enquiry (General) -> creates FGSN-WA-GE-000001 without overwriting old lead!
  await w.botEngine.simulateInbound({ phone, interactiveId: 'CMD_MENU', interactiveTitle: 'Return to Main Menu' });
  await w.botEngine.simulateInbound({ phone, interactiveId: 'MENU_GENERAL', interactiveTitle: 'General Enquiry' });
  const geDone = await w.botEngine.simulateInbound({ phone, text: 'Need partnership info' });

  assert.equal(geDone.leadCode, 'FGSN-WA-GE-000001');
  assert.equal(w.db.leads.length, 2);

  // 3. Assign lead, schedule follow-up, and reply from dashboard
  const brLeadId = w.db.leads[0].id;
  const adminUser = { userId: 'u_admin', role: 'ADMIN' as any };
  const updated = await w.leadsService.assignLead({ leadId: brLeadId, userId: 'u_agent_br' }, adminUser);
  assert.equal(updated.status, 'ASSIGNED');
  assert.equal(updated.assignedToName, 'Rohan Broadcast');

  const replyRes = await w.leadsService.replyToLead(brLeadId, 'Hi Vikram, our producer will call at 4 PM!', adminUser);
  assert.equal(replyRes.success, true);
  assert.equal(w.db.leads[0].status, 'CONTACTED');
  assert.ok(w.db.leads[0].firstResponseAt);
  // Manual staff reply pauses bot
  assert.equal(w.db.conversations[0].botPaused, true);

  // 4. Resume bot & verify reports
  await w.leadsService.resumeBotConversation(w.db.conversations[0].id, adminUser);
  assert.equal(w.db.conversations[0].botPaused, false);

  const reports = await w.leadsService.getReports('30');
  assert.equal(reports.total, 2);
  assert.equal(reports.byCategory.BROADCASTING, 1);
  assert.equal(reports.byCategory.GENERAL, 1);
  assert.equal(reports.employees.length, 1);
  assert.equal(reports.employees[0].name, 'Rohan Broadcast');

  // 5. Manually initiate bot menu for an existing chat whose 24h window is still open (e.g. messaged last night)
  const nightContact = await prismaCreateExistingChat(w.db, '919900112233', new Date(Date.now() - 12 * 3600 * 1000));
  const started = await w.leadsService.startBotFlow(nightContact.convId, adminUser);
  assert.equal(started.success, true);
  assert.equal(started.botState, 'MAIN_MENU');

  // 6. Expired 24h window blocks sending free-form bot menu
  const oldContact = await prismaCreateExistingChat(w.db, '919900112244', new Date(Date.now() - 30 * 3600 * 1000));
  await assert.rejects(() => w.leadsService.startBotFlow(oldContact.convId, adminUser), /24-hour/);

  console.log('bot-engine.service: all scenarios passed');
})().catch(e => {
  console.error(e);
  process.exit(1);
});

async function prismaCreateExistingChat(db: any, phone: string, msgAt: Date) {
  const c = { id: id('cnt'), phone, displayName: `+${phone}`, optedIn: true, tags: [], createdAt: msgAt, updatedAt: msgAt };
  db.contacts.push(c);
  const conv = {
    id: `conv_${phone}`,
    contactId: c.id,
    windowExpiresAt: new Date(msgAt.getTime() + 24 * 3600 * 1000),
    botState: 'IDLE',
    botCategory: null,
    botDataJson: {},
    botPaused: false,
    humanHandover: false,
    handoverDepartment: null,
    activeLeadId: null,
    createdAt: msgAt,
    updatedAt: msgAt,
  };
  db.conversations.push(conv);
  db.messages.push({
    id: id('msg'),
    conversationId: conv.id,
    direction: 'INBOUND',
    status: 'DELIVERED',
    payloadJson: { body: 'Hi' },
    createdAt: msgAt,
    updatedAt: msgAt,
  });
  return { contactId: c.id, convId: conv.id };
}
