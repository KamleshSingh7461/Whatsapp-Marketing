// Run with: npx tsx src/google-sheets-backup/google-sheets-backup.service.check.ts
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { GoogleSheetsBackupService } from './google-sheets-backup.service';

async function main() {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const encryptionKey = randomBytes(32).toString('base64');

  const serviceAccountJson = JSON.stringify({
    type: 'service_account',
    project_id: 'fgsn-erp-backup',
    private_key_id: 'key-1',
    private_key: privateKey,
    client_email: 'fgsn-backup@fgsn-erp-backup.iam.gserviceaccount.com',
    token_uri: 'https://oauth2.googleapis.com/token',
  });

  // In-memory Prisma mock
  let configRow: any = null;
  const logs: any[] = [];
  let contactList: any[] = Array.from({ length: 1005 }, (_, i) => ({
    id: `c_${i + 1}`,
    phone: `+9198000${String(i + 1).padStart(5, '0')}`,
    displayName: `Contact ${i + 1}`,
    optedIn: true,
    optedInAt: new Date('2026-12-01T10:00:00Z'),
    tags: ['Batch 1: Contacts 1 - 500', 'Lead'],
    attributes: { rfmSegment: 'NEW_LEADS', status: 'ACTIVE', lifetimeValue: 1500, totalOrders: 1 },
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-02T10:00:00Z'),
  }));
  const leadList: any[] = [
    {
      id: 'l_1',
      leadCode: 'FGSN-101',
      phone: '+919999900001',
      customerName: 'Aarav',
      email: 'aarav@example.com',
      category: 'COURSES',
      status: 'NEW',
      assignedDepartment: 'Courses',
      assignedUserId: null,
      notes: 'Interested in live course',
      createdAt: new Date('2026-12-03T09:00:00Z'),
    },
  ];

  const prisma: any = {
    googleSheetsBackupConfig: {
      findUnique: async () => configRow,
      upsert: async ({ create, update }: any) => {
        configRow = configRow
          ? { ...configRow, ...update }
          : {
              id: 'default',
              enabled: true,
              spreadsheetId: null,
              spreadsheetUrl: null,
              spreadsheetTitle: 'FGSN WhatsApp Contacts Backup',
              sheetTabName: 'Contacts',
              includeLeadsTab: true,
              shareWithEmail: null,
              driveFolderId: null,
              syncTime: '02:00',
              syncTimezone: 'Asia/Kolkata',
              credentialsEnc: null,
              serviceAccountEmail: null,
              lastSyncAt: null,
              lastSyncStatus: null,
              lastSyncMessage: null,
              lastSyncedContacts: 0,
              lastSyncedLeads: 0,
              ...create,
            };
        return configRow;
      },
    },
    googleSheetsBackupLog: {
      findMany: async ({ take = 20 }: any) => [...logs].reverse().slice(0, take),
      create: async ({ data }: any) => {
        const entry = { id: `log_${logs.length + 1}`, createdAt: new Date(), ...data };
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
    GOOGLE_SHEETS_SCHEDULER: 'off',
  };
  const configService: any = {
    get: <T = string>(k: string) => configMap[k] as unknown as T,
    getOrThrow: <T = string>(k: string) => {
      if (!(k in configMap)) throw new Error(`Missing config ${k}`);
      return configMap[k] as unknown as T;
    },
  };

  const originalFetch = global.fetch;
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  let sheetTabs = ['Contacts', 'WhatsApp Enquiries'];
  let gridRows: Record<string, number> = { Contacts: 1000, 'WhatsApp Enquiries': 1000 };
  let failCreateQuota = false;
  let failSyncWrite = false;
  let oauthCount = 0;

  global.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    const method = init?.method || 'GET';
    const body = init?.body ? (typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body) : undefined;
    calls.push({ url, method, body });

    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      oauthCount += 1;
      return new Response(JSON.stringify({ access_token: 'mock-access-token', expires_in: 3600 }), { status: 200 });
    }

    if (url === 'https://sheets.googleapis.com/v4/spreadsheets' && method === 'POST') {
      if (failCreateQuota) {
        return new Response(
          JSON.stringify({ error: { message: 'The user has exceeded their Drive storage quota (storageQuotaExceeded).' } }),
          { status: 403 },
        );
      }
      return new Response(JSON.stringify({ spreadsheetId: 'sheet_backup_123' }), { status: 200 });
    }

    if (url.includes('/permissions')) {
      return new Response(JSON.stringify({ id: 'perm_1' }), { status: 200 });
    }

    if (url.startsWith('https://sheets.googleapis.com/v4/spreadsheets/sheet_backup_123?fields=')) {
      return new Response(
        JSON.stringify({
          properties: { title: 'FGSN Daily Contacts' },
          sheets: sheetTabs.map((title, idx) => ({
            properties: { sheetId: idx + 1, title, gridProperties: { rowCount: gridRows[title] ?? 1000, columnCount: 26 } },
          })),
        }),
        { status: 200 },
      );
    }

    if (url.endsWith(':batchUpdate')) {
      for (const req of body?.requests || []) {
        if (req.addSheet?.properties?.title) {
          sheetTabs.push(req.addSheet.properties.title);
          gridRows[req.addSheet.properties.title] = 1000;
        }
        if (req.updateSheetProperties?.properties?.sheetId) {
          const tab = sheetTabs[req.updateSheetProperties.properties.sheetId - 1];
          if (tab) gridRows[tab] = req.updateSheetProperties.properties.gridProperties.rowCount;
        }
      }
      return new Response(JSON.stringify({ replies: [] }), { status: 200 });
    }

    if (url.includes('/values/') && method === 'PUT') {
      if (failSyncWrite) {
        return new Response(JSON.stringify({ error: { message: 'Simulated write failure' } }), { status: 400 });
      }
      return new Response(JSON.stringify({ updatedRows: body?.values?.length ?? 0 }), { status: 200 });
    }

    if (url.includes(':clear') && method === 'POST') {
      return new Response(JSON.stringify({ clearedRange: 'ok' }), { status: 200 });
    }

    return new Response('{}', { status: 404 });
  }) as any;

  try {
    const service = new GoogleSheetsBackupService(prisma, configService);

    // 1. Store encrypted service account credentials
    const saved = await service.updateConfig({
      serviceAccountJson,
      enabled: true,
      syncTime: '02:30',
      syncTimezone: 'Asia/Kolkata',
    });
    assert.equal(saved.hasCredentials, true);
    assert.equal(saved.serviceAccountEmail, 'fgsn-backup@fgsn-erp-backup.iam.gserviceaccount.com');
    assert.ok(configRow.credentialsEnc && !configRow.credentialsEnc.includes(privateKey));

    // 2. Create spreadsheet & initial sync (with 1005 contacts -> must add Backup Info tab AND resize grid!)
    const created = await service.createSpreadsheetAndSync({
      title: 'FGSN Daily Contacts',
      shareWithEmail: 'owner@fgsnlive.com',
    });
    assert.equal(created.success, true);
    assert.equal(created.contactsCount, 1005);
    assert.equal(created.leadsCount, 1);
    assert.equal(created.status.spreadsheetId, 'sheet_backup_123');
    assert.equal(logs[0].trigger, 'CREATE');
    assert.equal(logs[0].status, 'SUCCESS');

    const addedTab = calls.some(c => c.url.endsWith(':batchUpdate') && c.body?.requests?.some((r: any) => r.addSheet?.properties?.title === 'Backup Info'));
    const expandedGrid = calls.some(c => c.url.endsWith(':batchUpdate') && c.body?.requests?.some((r: any) => r.updateSheetProperties?.properties?.gridProperties?.rowCount >= 1106));
    const sharedPermission = calls.some(c => c.url.includes('/permissions') && c.body?.emailAddress === 'owner@fgsnlive.com');
    assert.equal(addedTab, true);
    assert.equal(expandedGrid, true);
    assert.equal(sharedPermission, true);

    // 3. Re-sync when contacts drop to 2 -> should reuse OAuth token & clear trailing stale rows after writing
    calls.length = 0;
    contactList = contactList.slice(0, 2);
    const manual = await service.syncNow('MANUAL');
    assert.equal(manual.contactsCount, 2);
    assert.equal(oauthCount, 1); // Token cached!
    const clearedTrailing = calls.some(c => c.url.includes(':clear'));
    assert.equal(clearedTrailing, true);

    // 4. Drive quota error gives actionable guidance mentioning service account email
    failCreateQuota = true;
    await assert.rejects(
      () => service.createSpreadsheetAndSync({ title: 'Will Hit Quota' }),
      (err: any) => err instanceof BadRequestException && String(err.message).includes('fgsn-backup@fgsn-erp-backup.iam.gserviceaccount.com'),
    );

    // 5. Scheduled sync error records FAILED log & config status without throwing out of scheduler
    failSyncWrite = true;
    const schedRes: any = await service.syncNow('SCHEDULED');
    assert.equal(schedRes.success, false);
    assert.equal(configRow.lastSyncStatus, 'FAILED');
    assert.equal(logs[logs.length - 1].trigger, 'SCHEDULED');
    assert.equal(logs[logs.length - 1].status, 'FAILED');

    console.log('google-sheets-backup.service: all checks passed');
  } finally {
    global.fetch = originalFetch;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
