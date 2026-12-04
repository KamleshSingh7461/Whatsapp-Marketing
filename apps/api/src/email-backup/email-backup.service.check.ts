// Run with: npx tsx src/email-backup/email-backup.service.check.ts
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { EmailBackupService } from './email-backup.service';

async function main() {
  const encryptionKey = randomBytes(32).toString('base64');

  let configRow: any = null;
  const logs: any[] = [];
  const contactList: any[] = [
    {
      id: 'c_1',
      phone: '919876543210',
      displayName: 'Asha Verma',
      optedIn: true,
      optedInAt: new Date('2026-12-01T10:00:00Z'),
      tags: ['Batch 1: Contacts 1 - 500', 'Lead'],
      attributes: { rfmSegment: 'CHAMPIONS', lifetimeValue: 2500, totalOrders: 2, status: 'ACTIVE' },
      createdAt: new Date('2026-12-01T10:00:00Z'),
      updatedAt: new Date('2026-12-02T10:00:00Z'),
    },
  ];
  const leadList: any[] = [
    {
      id: 'l_1',
      leadCode: 'FGSN-101',
      createdAt: new Date('2026-12-03T09:00:00Z'),
      customerName: 'Vikram',
      phone: '919811122233',
      preferredPhone: null,
      email: 'vikram@example.com',
      organization: 'Sports Club',
      category: 'BROADCASTING',
      department: 'Broadcasting Team',
      status: 'NEW',
      eventType: 'Football',
      eventName: 'Cup',
      location: 'Delhi',
      eventDate: '2027-02-01',
      eventDays: '2',
      servicesRequired: ['Live Stream'],
      courseInterest: null,
      courseAssistance: null,
      queryText: null,
      assignedToName: null,
      followUpAt: null,
      internalNotes: null,
    },
  ];

  const prisma: any = {
    emailBackupConfig: {
      findUnique: async () => configRow,
      upsert: async ({ create, update }: any) => {
        configRow = configRow
          ? { ...configRow, ...update }
          : {
              id: 'default',
              enabled: false,
              recipients: '',
              includeLeads: true,
              syncTime: '02:00',
              syncTimezone: 'Asia/Kolkata',
              useCustomSmtp: false,
              smtpHost: null,
              smtpPort: 587,
              smtpUser: null,
              smtpPassEnc: null,
              smtpFrom: null,
              lastSentAt: null,
              lastSentStatus: null,
              lastSentMessage: null,
              lastSentContacts: 0,
              lastSentLeads: 0,
              ...create,
            };
        return configRow;
      },
    },
    emailBackupLog: {
      findMany: async ({ take = 20 }: any) => [...logs].reverse().slice(0, take),
      create: async ({ data }: any) => {
        const entry = { id: `elog_${logs.length + 1}`, createdAt: new Date(), ...data };
        logs.push(entry);
        return entry;
      },
    },
    contact: {
      findMany: async () => contactList,
    },
    whatsappLead: {
      findMany: async () => leadList,
    },
    $queryRaw: async () => [{ locked: true }],
  };

  const configMap: Record<string, string> = {
    ENCRYPTION_KEY: encryptionKey,
    EMAIL_BACKUP_SCHEDULER: 'off',
  };
  const configService: any = {
    get: <T = string>(k: string) => configMap[k] as unknown as T,
    getOrThrow: <T = string>(k: string) => {
      if (!(k in configMap)) throw new Error(`Missing config ${k}`);
      return configMap[k] as unknown as T;
    },
  };

  let envSmtpConfigured = true;
  let shouldFailSend = false;
  const sentEmails: any[] = [];

  const mailService: any = {
    getEnvSmtpSummary: () => ({
      configured: envSmtpConfigured,
      host: 'smtp.gmail.com',
      port: 587,
      user: 'notifications@fgsnlive.com',
      from: 'FGSN ERP <noreply@fgsnlive.com>',
    }),
    sendEmailWithAttachments: async (dto: any) => {
      if (shouldFailSend) throw new Error('535 5.7.8 Authentication failed');
      sentEmails.push(dto);
      return { messageId: `<msg-${sentEmails.length}@fgsnlive.com>` };
    },
  };

  const service = new EmailBackupService(prisma, configService, mailService);

  // 1. Rejects invalid recipient email
  await assert.rejects(
    () => service.updateConfig({ recipients: 'contact@fgsnlive.com, not-valid' }),
    (err: any) => err instanceof BadRequestException && String(err.message).includes('not-valid'),
  );

  // 2. Stores normalized recipients & encrypts SMTP password
  const cfg = await service.updateConfig({
    enabled: true,
    recipients: 'contact@fgsnlive.com; backup@fgsnlive.com',
    useCustomSmtp: false,
    syncTime: '03:00',
    syncTimezone: 'Asia/Kolkata',
  });
  assert.equal(cfg.recipients, 'contact@fgsnlive.com, backup@fgsnlive.com');
  assert.equal(cfg.readyToSend, true);

  // 3. Sends manual backup via .env SMTP with Contacts + Enquiries CSVs
  const manual = await service.sendNow('MANUAL');
  assert.equal(manual.success, true);
  assert.equal(manual.contactsCount, 1);
  assert.equal(manual.leadsCount, 1);
  assert.equal(sentEmails.length, 1);
  assert.deepEqual(sentEmails[0].to, ['contact@fgsnlive.com', 'backup@fgsnlive.com']);
  assert.equal(sentEmails[0].attachments.length, 2);
  const contactsCsv = sentEmails[0].attachments[0].content.toString('utf8');
  assert.ok(contactsCsv.startsWith('\uFEFF"Phone","Display Name","Tags"'));
  assert.ok(contactsCsv.includes('"+919876543210","Asha Verma","Batch 1: Contacts 1 - 500, Lead"'));
  assert.equal(logs[0].status, 'SUCCESS');

  // 4. Custom SMTP encrypts password & decrypts when sending even if .env SMTP is disabled
  envSmtpConfigured = false;
  const customCfg = await service.updateConfig({
    useCustomSmtp: true,
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    smtpUser: 'contact@fgsnlive.com',
    smtpPass: 'super-secret-app-password',
    smtpFrom: 'FGSN <contact@fgsnlive.com>',
  });
  assert.equal(customCfg.hasCustomSmtpPass, true);
  assert.ok(configRow.smtpPassEnc && !configRow.smtpPassEnc.includes('super-secret-app-password'));

  await service.sendNow('MANUAL');
  assert.equal(sentEmails.length, 2);
  assert.equal(sentEmails[1].customSmtp.user, 'contact@fgsnlive.com');
  assert.equal(sentEmails[1].customSmtp.pass, 'super-secret-app-password');
  assert.equal(sentEmails[1].customSmtp.port, 465);

  // 5. Scheduled send failure records FAILED log without throwing out of scheduler tick
  shouldFailSend = true;
  const schedRes: any = await service.sendNow('SCHEDULED');
  assert.equal(schedRes.success, false);
  assert.equal(configRow.lastSentStatus, 'FAILED');
  assert.equal(logs[logs.length - 1].trigger, 'SCHEDULED');
  assert.equal(logs[logs.length - 1].status, 'FAILED');

  console.log('email-backup.service: all checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
