// Run with: npx tsx src/google-sheets-backup/google-sheets-backup.logic.check.ts
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import {
  buildBackupInfoRows,
  buildContactsSheetRows,
  buildLeadsSheetRows,
  createGoogleJwtAssertion,
  extractDriveFolderId,
  extractSpreadsheetId,
  parseRecipientEmails,
  parseServiceAccountJson,
  rowsToCsvString,
  shouldRunDailyBackup,
} from './google-sheets-backup.logic';

// 1. Service Account JSON validation + RSA JWT signing
{
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const rawJson = JSON.stringify({
    type: 'service_account',
    project_id: 'fgsn-backup',
    private_key: pem,
    client_email: 'fgsn-sheets@fgsn-backup.iam.gserviceaccount.com',
  });

  const parsed = parseServiceAccountJson(rawJson);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    const jwt = createGoogleJwtAssertion(parsed.value, undefined, 1700000000);
    const parts = jwt.split('.');
    assert.equal(parts.length, 3);
    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const valid = verifier.verify(publicKey, Buffer.from(parts[2], 'base64url'));
    assert.equal(valid, true);
  }

  assert.equal(parseServiceAccountJson('').ok, false);
  assert.equal(parseServiceAccountJson('{bad').ok, false);
  assert.equal(parseServiceAccountJson(JSON.stringify({ type: 'authorized_user' })).ok, false);
}

// 2. URL / ID extractors
assert.equal(
  extractSpreadsheetId('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0'),
  '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
);
assert.equal(extractSpreadsheetId('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'), '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
assert.equal(extractSpreadsheetId('not-a-valid-id'), null);

assert.equal(
  extractDriveFolderId('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz'),
  '1AbCdEfGhIjKlMnOpQrStUvWxYz',
);

// 3. Contacts & Leads row formatting
{
  const contactsRows = buildContactsSheetRows([
    {
      id: 'c_1',
      phone: '919876543210',
      displayName: 'Asha Verma',
      optedIn: true,
      optedInAt: new Date('2026-12-01T10:00:00Z'),
      tags: ['Batch 1: Contacts 1 - 500', 'Hot Lead'],
      attributes: { rfmSegment: 'CHAMPIONS', lifetimeValue: 2500, totalOrders: 3, status: 'OPEN', assignedAgent: 'Elena' },
      createdAt: new Date('2026-12-01T10:00:00Z'),
      updatedAt: new Date('2026-12-02T10:00:00Z'),
    },
  ]);
  assert.equal(contactsRows.length, 2);
  assert.deepEqual(contactsRows[0].slice(0, 3), ['Phone', 'Display Name', 'Tags']);
  assert.equal(contactsRows[1][0], '+919876543210');
  assert.equal(contactsRows[1][1], 'Asha Verma');
  assert.equal(contactsRows[1][2], 'Batch 1: Contacts 1 - 500, Hot Lead');
  assert.equal(contactsRows[1][5], 'Batch 1');

  const leadsRows = buildLeadsSheetRows([
    {
      leadCode: 'FGSN-WA-BR-000001',
      createdAt: new Date('2026-12-03T10:00:00Z'),
      customerName: 'Vikram',
      phone: '919876543210',
      preferredPhone: '919876543210',
      email: 'v@fgsn.in',
      organization: 'FGSN',
      category: 'BROADCASTING',
      department: 'Broadcasting Team',
      status: 'NEW',
      eventType: 'Cricket',
      eventName: 'Mumbai Cup',
      location: 'Mumbai',
      eventDate: '2027-01-15',
      eventDays: '3',
      servicesRequired: ['Live sports streaming'],
      courseInterest: null,
      courseAssistance: null,
      queryText: null,
      assignedToName: null,
      followUpAt: null,
      internalNotes: null,
    },
  ]);
  assert.equal(leadsRows.length, 2);
  assert.equal(leadsRows[1][0], 'FGSN-WA-BR-000001');

  const infoRows = buildBackupInfoRows({
    syncedAt: new Date('2026-12-04T02:00:00Z'),
    contactsCount: 120,
    leadsCount: 15,
    trigger: 'SCHEDULED',
    timezone: 'Asia/Kolkata',
  });
  assert.equal(infoRows[4][1], '120');
  assert.equal(infoRows[5][1], '15');
}

// 4. Daily schedule logic (Asia/Kolkata = UTC+05:30)
{
  // 01:55 AM IST (20:25Z prev day) -> before 02:00 -> skip
  const beforeTime = new Date('2026-12-03T20:25:00.000Z');
  assert.equal(
    shouldRunDailyBackup({
      enabled: true,
      spreadsheetId: 'sheet123',
      syncTime: '02:00',
      syncTimezone: 'Asia/Kolkata',
      lastSyncAt: null,
      now: beforeTime,
    }),
    false,
  );

  // 02:05 AM IST (20:35Z prev day) -> after 02:00, never synced today -> run
  const afterTime = new Date('2026-12-03T20:35:00.000Z');
  assert.equal(
    shouldRunDailyBackup({
      enabled: true,
      spreadsheetId: 'sheet123',
      syncTime: '02:00',
      syncTimezone: 'Asia/Kolkata',
      lastSyncAt: new Date('2026-12-02T20:35:00.000Z'), // Dec 3 02:05 IST (yesterday!)
      lastSyncStatus: 'SUCCESS',
      now: afterTime,
    }),
    true,
  );

  // Already succeeded today (Dec 4 02:01 IST) -> skip
  assert.equal(
    shouldRunDailyBackup({
      enabled: true,
      spreadsheetId: 'sheet123',
      syncTime: '02:00',
      syncTimezone: 'Asia/Kolkata',
      lastSyncAt: new Date('2026-12-03T20:31:00.000Z'),
      lastSyncStatus: 'SUCCESS',
      now: afterTime,
    }),
    false,
  );

  // Failed 5 minutes ago -> wait 30m cooldown before retrying
  assert.equal(
    shouldRunDailyBackup({
      enabled: true,
      spreadsheetId: 'sheet123',
      syncTime: '02:00',
      syncTimezone: 'Asia/Kolkata',
      lastSyncAt: new Date('2026-12-03T20:31:00.000Z'),
      lastSyncStatus: 'FAILED',
      lastAttemptAt: new Date(afterTime.getTime() - 5 * 60 * 1000),
      now: afterTime,
    }),
    false,
  );
}

// 5. CSV serialization & recipient email validation
{
  const csv = rowsToCsvString(
    [
      ['Phone', 'Display Name', 'Tags'],
      ['+919876543210', '=CMD()', 'VIP, "Special"'],
    ],
    [0],
  );
  assert.ok(csv.startsWith('\uFEFF"Phone","Display Name","Tags"\n'));
  assert.ok(csv.includes('"+919876543210","\'=CMD()","VIP, ""Special"""'));

  const emails = parseRecipientEmails('contact@fgsnlive.com, CONTACT@fgsnlive.com; team@fgsnlive.com bad-email');
  assert.deepEqual(emails.valid, ['contact@fgsnlive.com', 'team@fgsnlive.com']);
  assert.deepEqual(emails.invalid, ['bad-email']);
}

console.log('google-sheets-backup.logic: all checks passed');
