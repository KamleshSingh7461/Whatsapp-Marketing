import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { decryptToken, encryptToken } from '../common/crypto/token-cipher';
import {
  buildBackupInfoRows,
  buildContactsSheetRows,
  buildLeadsSheetRows,
  createGoogleJwtAssertion,
  extractDriveFolderId,
  extractSpreadsheetId,
  GOOGLE_SHEETS_SCOPES,
  parseServiceAccountJson,
  quoteSheetTab,
  ServiceAccountCredentials,
  shouldRunDailyBackup,
} from './google-sheets-backup.logic';

const SINGLETON_ID = 'default';
const TICK_MS = 60_000;
const CHUNK_ROWS = 5000;
const ADVISORY_LOCK_KEY = 73910421;

@Injectable()
export class GoogleSheetsBackupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GoogleSheetsBackupService.name);
  private timer: NodeJS.Timeout | null = null;
  private syncing = false;
  private lastAttemptAt: Date | null = null;
  private tokenCache: { email: string; token: string; expiresAt: number } | null = null;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get<string>('GOOGLE_SHEETS_SCHEDULER') === 'off') {
      this.logger.log('Daily Google Sheets backup scheduler is OFF (GOOGLE_SHEETS_SCHEDULER=off).');
      return;
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.logger.log('Daily Google Sheets backup scheduler initialized.');
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick() {
    if (this.syncing) return;
    try {
      const cfg = await this.prisma.googleSheetsBackupConfig.findUnique({ where: { id: SINGLETON_ID } });
      if (!cfg) return;
      const spreadsheetId = cfg.spreadsheetId || this.envSpreadsheetId();
      if (
        !shouldRunDailyBackup({
          enabled: cfg.enabled,
          spreadsheetId,
          syncTime: cfg.syncTime,
          syncTimezone: cfg.syncTimezone,
          lastSyncAt: cfg.lastSyncAt,
          lastSyncStatus: cfg.lastSyncStatus,
          lastAttemptAt: this.lastAttemptAt,
        })
      ) {
        return;
      }

      // Guard across multi-process deployments via Postgres advisory lock
      const lockRows = await this.prisma.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_lock(${ADVISORY_LOCK_KEY}) AS locked
      `.catch(() => [{ locked: true }]);
      if (!lockRows[0]?.locked) return;

      try {
        this.lastAttemptAt = new Date();
        await this.syncNow('SCHEDULED');
      } finally {
        await this.prisma.$queryRaw`SELECT pg_advisory_unlock(${ADVISORY_LOCK_KEY})`.catch(() => null);
      }
    } catch (e: any) {
      this.logger.warn(`Google Sheets scheduled tick error: ${e?.message ?? e}`);
    }
  }

  private envSpreadsheetId(): string | null {
    const raw = this.config.get<string>('GOOGLE_SHEETS_SPREADSHEET_ID') || '';
    return extractSpreadsheetId(raw);
  }

  private async loadRow() {
    return this.prisma.googleSheetsBackupConfig.findUnique({ where: { id: SINGLETON_ID } });
  }

  private resolveCredentials(row: { credentialsEnc: string | null } | null): ServiceAccountCredentials {
    const encryptionKey = this.config.get<string>('ENCRYPTION_KEY') || '';
    if (row?.credentialsEnc) {
      if (!encryptionKey) {
        throw new BadRequestException('ENCRYPTION_KEY is missing in server configuration.');
      }
      const rawJson = decryptToken(row.credentialsEnc, encryptionKey);
      const parsed = parseServiceAccountJson(rawJson);
      if (!parsed.ok) throw new BadRequestException(parsed.error);
      return parsed.value;
    }

    const envJson = this.config.get<string>('GOOGLE_SERVICE_ACCOUNT_JSON') || '';
    if (envJson) {
      const parsed = parseServiceAccountJson(envJson);
      if (!parsed.ok) throw new BadRequestException(`GOOGLE_SERVICE_ACCOUNT_JSON invalid: ${parsed.error}`);
      return parsed.value;
    }

    throw new BadRequestException('Google Service Account credentials are not configured yet.');
  }

  async getStatus() {
    const row = await this.loadRow().catch(() => null);
    const envJson = this.config.get<string>('GOOGLE_SERVICE_ACCOUNT_JSON') || '';
    const envParsed = envJson ? parseServiceAccountJson(envJson) : null;
    const envEmail = envParsed?.ok ? envParsed.value.client_email : null;
    const spreadsheetId = row?.spreadsheetId || this.envSpreadsheetId();

    return {
      configured: !!(row?.credentialsEnc || envParsed?.ok),
      hasCredentials: !!(row?.credentialsEnc || envParsed?.ok),
      serviceAccountEmail: row?.serviceAccountEmail || envEmail || null,
      enabled: row?.enabled ?? false,
      spreadsheetId: spreadsheetId || null,
      spreadsheetUrl:
        row?.spreadsheetUrl ||
        (spreadsheetId ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit` : null),
      spreadsheetTitle: row?.spreadsheetTitle || 'FGSN WhatsApp Contacts Backup',
      sheetTabName: row?.sheetTabName || 'Contacts',
      includeLeadsTab: row?.includeLeadsTab ?? true,
      shareWithEmail: row?.shareWithEmail || '',
      driveFolderId: row?.driveFolderId || '',
      syncTime: row?.syncTime || '02:00',
      syncTimezone: row?.syncTimezone || 'Asia/Kolkata',
      lastSyncAt: row?.lastSyncAt ? row.lastSyncAt.toISOString() : null,
      lastSyncStatus: row?.lastSyncStatus || null,
      lastSyncMessage: row?.lastSyncMessage || null,
      lastSyncedContacts: row?.lastSyncedContacts ?? 0,
      lastSyncedLeads: row?.lastSyncedLeads ?? 0,
    };
  }

  async getLogs(limitInput?: string) {
    const take = Math.min(Math.max(Number(limitInput) || 20, 1), 100);
    return this.prisma.googleSheetsBackupLog.findMany({
      orderBy: { createdAt: 'desc' },
      take,
    });
  }

  async updateConfig(body: {
    enabled?: boolean;
    serviceAccountJson?: string;
    spreadsheetIdOrUrl?: string;
    spreadsheetTitle?: string;
    sheetTabName?: string;
    includeLeadsTab?: boolean;
    shareWithEmail?: string;
    driveFolderId?: string;
    syncTime?: string;
    syncTimezone?: string;
  }) {
    const existing = await this.loadRow();
    const update: any = {};

    if (typeof body.serviceAccountJson === 'string' && body.serviceAccountJson.trim()) {
      const parsed = parseServiceAccountJson(body.serviceAccountJson);
      if (!parsed.ok) throw new BadRequestException(parsed.error);
      const encryptionKey = this.config.getOrThrow<string>('ENCRYPTION_KEY');
      update.credentialsEnc = encryptToken(JSON.stringify(parsed.value), encryptionKey);
      update.serviceAccountEmail = parsed.value.client_email;
      this.tokenCache = null;
    }

    if (body.spreadsheetIdOrUrl !== undefined) {
      const raw = body.spreadsheetIdOrUrl.trim();
      if (!raw) {
        update.spreadsheetId = null;
        update.spreadsheetUrl = null;
      } else {
        const id = extractSpreadsheetId(raw);
        if (!id) {
          throw new BadRequestException(
            'Could not find a valid Google Spreadsheet ID in that URL or ID.',
          );
        }
        update.spreadsheetId = id;
        update.spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${id}/edit`;
      }
    }

    if (typeof body.enabled === 'boolean') update.enabled = body.enabled;
    if (typeof body.spreadsheetTitle === 'string' && body.spreadsheetTitle.trim()) {
      update.spreadsheetTitle = body.spreadsheetTitle.trim().slice(0, 120);
    }
    if (typeof body.sheetTabName === 'string' && body.sheetTabName.trim()) {
      update.sheetTabName = body.sheetTabName.trim().slice(0, 60);
    }
    if (typeof body.includeLeadsTab === 'boolean') update.includeLeadsTab = body.includeLeadsTab;
    if (body.shareWithEmail !== undefined) update.shareWithEmail = body.shareWithEmail.trim() || null;
    if (body.driveFolderId !== undefined) {
      const rawFolder = body.driveFolderId.trim();
      update.driveFolderId = rawFolder ? (extractDriveFolderId(rawFolder) || rawFolder) : null;
    }
    if (typeof body.syncTime === 'string' && /^\d{2}:\d{2}$/.test(body.syncTime.trim())) {
      update.syncTime = body.syncTime.trim();
    }
    if (typeof body.syncTimezone === 'string' && body.syncTimezone.trim()) {
      update.syncTimezone = body.syncTimezone.trim();
    }

    await this.prisma.googleSheetsBackupConfig.upsert({
      where: { id: SINGLETON_ID },
      create: { id: SINGLETON_ID, ...update },
      update,
    });

    return this.getStatus();
  }

  /**
   * Creates a brand-new Google Sheet via Google Sheets / Drive API, shares it with `shareWithEmail`
   * if provided, enables daily backup, and populates all contacts immediately.
   */
  async createSpreadsheetAndSync(body?: {
    title?: string;
    shareWithEmail?: string;
    driveFolderId?: string;
  }) {
    const existing = await this.loadRow();
    const creds = this.resolveCredentials(existing);
    const token = await this.getAccessToken(creds);

    const title = (body?.title || existing?.spreadsheetTitle || 'FGSN WhatsApp Contacts Backup').trim().slice(0, 120);
    const tabName = existing?.sheetTabName || 'Contacts';
    const includeLeadsTab = existing?.includeLeadsTab ?? true;
    const shareWithEmail = (body?.shareWithEmail ?? existing?.shareWithEmail ?? '').trim() || null;
    const folderInput = (body?.driveFolderId ?? existing?.driveFolderId ?? '').trim();
    const folderId = folderInput ? (extractDriveFolderId(folderInput) || folderInput) : null;

    let spreadsheetId = '';
    try {
      if (folderId) {
        const driveRes = await fetch('https://www.googleapis.com/drive/v3/files?supportsAllDrives=true', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name: title,
            mimeType: 'application/vnd.google-apps.spreadsheet',
            parents: [folderId],
          }),
        });
        const driveJson: any = await driveRes.json().catch(() => ({}));
        if (!driveRes.ok || !driveJson.id) {
          throw new Error(driveJson.error?.message || `Google Drive API error (${driveRes.status})`);
        }
        spreadsheetId = driveJson.id;
      } else {
        const sheetsRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            properties: { title },
            sheets: [
              { properties: { title: tabName } },
              ...(includeLeadsTab ? [{ properties: { title: 'WhatsApp Enquiries' } }] : []),
              { properties: { title: 'Backup Info' } },
            ],
          }),
        });
        const sheetsJson: any = await sheetsRes.json().catch(() => ({}));
        if (!sheetsRes.ok || !sheetsJson.spreadsheetId) {
          throw new Error(sheetsJson.error?.message || `Google Sheets API error (${sheetsRes.status})`);
        }
        spreadsheetId = sheetsJson.spreadsheetId;
      }
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (msg.toLowerCase().includes('quota') || msg.toLowerCase().includes('storage')) {
        throw new BadRequestException(
          `Google Service Account (${creds.client_email}) has no personal Drive quota to create new files directly. ` +
            `Create a blank Google Sheet in your Google Drive, click Share → Editor with "${creds.client_email}", and paste its URL under "Connect Existing Google Sheet".`,
        );
      }
      throw new BadRequestException(`Could not create Google Sheet: ${msg}`);
    }

    if (shareWithEmail) {
      await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}/permissions?sendNotificationEmail=false&supportsAllDrives=true`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            type: 'user',
            role: 'writer',
            emailAddress: shareWithEmail,
          }),
        },
      ).catch(e => this.logger.warn(`Created sheet ${spreadsheetId} but could not share with ${shareWithEmail}: ${e?.message}`));
    }

    const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
    await this.prisma.googleSheetsBackupConfig.upsert({
      where: { id: SINGLETON_ID },
      create: {
        id: SINGLETON_ID,
        enabled: true,
        spreadsheetId,
        spreadsheetUrl,
        spreadsheetTitle: title,
        shareWithEmail,
        driveFolderId: folderId,
      },
      update: {
        enabled: true,
        spreadsheetId,
        spreadsheetUrl,
        spreadsheetTitle: title,
        shareWithEmail,
        driveFolderId: folderId,
      },
    });

    return this.syncNow('CREATE');
  }

  /**
   * Synchronizes all Contacts (and optionally WhatsApp Enquiries) to the connected Google Sheet.
   */
  async syncNow(trigger: 'MANUAL' | 'SCHEDULED' | 'CREATE' = 'MANUAL') {
    if (this.syncing) {
      throw new BadRequestException('A Google Sheets backup is already running. Please wait a few seconds.');
    }

    this.syncing = true;
    const startedAt = Date.now();
    const row = await this.loadRow();
    const spreadsheetId = row?.spreadsheetId || this.envSpreadsheetId();

    if (!spreadsheetId) {
      this.syncing = false;
      throw new BadRequestException('No Google Sheet is connected yet. Create or link a Google Sheet first.');
    }

    try {
      const creds = this.resolveCredentials(row);
      const token = await this.getAccessToken(creds);
      const sheetTabName = row?.sheetTabName || 'Contacts';
      const includeLeadsTab = row?.includeLeadsTab ?? true;
      const timezone = row?.syncTimezone || 'Asia/Kolkata';

      const [contacts, leads] = await Promise.all([
        this.prisma.contact.findMany({ orderBy: { createdAt: 'asc' } }),
        includeLeadsTab
          ? this.prisma.whatsappLead.findMany({ orderBy: { createdAt: 'desc' } })
          : Promise.resolve([]),
      ]);

      const contactRows = buildContactsSheetRows(contacts);
      const syncedAt = new Date();
      const infoRows = buildBackupInfoRows({
        syncedAt,
        contactsCount: contacts.length,
        leadsCount: leads.length,
        trigger,
        timezone,
      });

      const meta = await this.fetchSpreadsheetMeta(token, spreadsheetId);
      const requiredTabs = [
        sheetTabName,
        ...(includeLeadsTab ? ['WhatsApp Enquiries'] : []),
        'Backup Info',
      ];
      await this.ensureTabsExist(token, spreadsheetId, meta.sheets, requiredTabs);

      // Re-fetch sheet grid sizes if tabs were newly added
      const updatedMeta = await this.fetchSpreadsheetMeta(token, spreadsheetId);

      await this.writeSheetTab(token, spreadsheetId, sheetTabName, contactRows, updatedMeta.sheets);
      if (includeLeadsTab) {
        const leadRows = buildLeadsSheetRows(leads as any);
        await this.writeSheetTab(token, spreadsheetId, 'WhatsApp Enquiries', leadRows, updatedMeta.sheets);
      }
      await this.writeSheetTab(token, spreadsheetId, 'Backup Info', infoRows, updatedMeta.sheets);

      const durationMs = Date.now() - startedAt;
      const message = `Backed up ${contacts.length} contact(s)${includeLeadsTab ? ` and ${leads.length} enquiry(ies)` : ''} in ${Math.round(durationMs / 100) / 10}s.`;

      await this.prisma.googleSheetsBackupConfig.upsert({
        where: { id: SINGLETON_ID },
        create: {
          id: SINGLETON_ID,
          spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
          lastSyncAt: syncedAt,
          lastSyncStatus: 'SUCCESS',
          lastSyncMessage: message,
          lastSyncedContacts: contacts.length,
          lastSyncedLeads: leads.length,
        },
        update: {
          lastSyncAt: syncedAt,
          lastSyncStatus: 'SUCCESS',
          lastSyncMessage: message,
          lastSyncedContacts: contacts.length,
          lastSyncedLeads: leads.length,
        },
      });

      await this.prisma.googleSheetsBackupLog.create({
        data: {
          trigger,
          status: 'SUCCESS',
          contactsCount: contacts.length,
          leadsCount: leads.length,
          spreadsheetId,
          message,
          durationMs,
        },
      });

      this.logger.log(`Google Sheets backup (${trigger}) complete: ${message}`);
      return {
        success: true,
        message,
        contactsCount: contacts.length,
        leadsCount: leads.length,
        status: await this.getStatus(),
      };
    } catch (err: any) {
      const durationMs = Date.now() - startedAt;
      const errMsg = String(err?.message || err || 'Unknown Google Sheets error');
      this.logger.error(`Google Sheets backup (${trigger}) failed: ${errMsg}`);

      await this.prisma.googleSheetsBackupConfig
        .upsert({
          where: { id: SINGLETON_ID },
          create: {
            id: SINGLETON_ID,
            lastSyncStatus: 'FAILED',
            lastSyncMessage: errMsg.slice(0, 500),
          },
          update: {
            lastSyncStatus: 'FAILED',
            lastSyncMessage: errMsg.slice(0, 500),
          },
        })
        .catch(() => null);

      await this.prisma.googleSheetsBackupLog
        .create({
          data: {
            trigger,
            status: 'FAILED',
            spreadsheetId,
            message: errMsg.slice(0, 500),
            durationMs,
          },
        })
        .catch(() => null);

      if (trigger !== 'SCHEDULED') {
        throw new BadRequestException(errMsg);
      }
      return { success: false, error: errMsg };
    } finally {
      this.syncing = false;
    }
  }

  // -------------------------------------------------------------------------
  // Google REST Helpers (OAuth2 JWT + Sheets API v4)
  // -------------------------------------------------------------------------

  private async getAccessToken(creds: ServiceAccountCredentials): Promise<string> {
    if (
      this.tokenCache &&
      this.tokenCache.email === creds.client_email &&
      Date.now() < this.tokenCache.expiresAt
    ) {
      return this.tokenCache.token;
    }

    const assertion = createGoogleJwtAssertion(creds, GOOGLE_SHEETS_SCOPES);
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });

    const res = await fetch(creds.token_uri || 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_description || data.error || `Google OAuth error (${res.status})`);
    }

    const expiresInMs = Math.max(60, (Number(data.expires_in) || 3600) - 300) * 1000;
    this.tokenCache = {
      email: creds.client_email,
      token: data.access_token,
      expiresAt: Date.now() + expiresInMs,
    };
    return data.access_token;
  }

  private async fetchSpreadsheetMeta(token: string, spreadsheetId: string) {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets(properties(sheetId,title,gridProperties))`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 403 || res.status === 404) {
        throw new Error(
          `Cannot access Google Sheet (${res.status}). Make sure the sheet exists and is shared as Editor with your Service Account email.`,
        );
      }
      throw new Error(data.error?.message || `Google Sheets read failed (${res.status})`);
    }
    return {
      title: data.properties?.title as string | undefined,
      sheets: (data.sheets || []) as Array<{
        properties: { sheetId: number; title: string; gridProperties?: { rowCount?: number; columnCount?: number } };
      }>,
    };
  }

  private async ensureTabsExist(
    token: string,
    spreadsheetId: string,
    existingSheets: Array<{ properties: { title: string } }>,
    requiredTabs: string[],
  ) {
    const existingNames = new Set(existingSheets.map(s => s.properties.title));
    const missing = requiredTabs.filter(t => !existingNames.has(t));
    if (missing.length === 0) return;

    const res = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          requests: missing.map(title => ({ addSheet: { properties: { title } } })),
        }),
      },
    );
    if (!res.ok) {
      const data: any = await res.json().catch(() => ({}));
      throw new Error(data.error?.message || `Could not create sheet tabs (${res.status})`);
    }
  }

  private async writeSheetTab(
    token: string,
    spreadsheetId: string,
    tabName: string,
    rows: string[][],
    sheets: Array<{ properties: { sheetId: number; title: string; gridProperties?: { rowCount?: number } } }>,
  ) {
    const sheetMeta = sheets.find(s => s.properties.title === tabName);
    const currentRows = sheetMeta?.properties.gridProperties?.rowCount ?? 1000;

    // Expand grid if contacts exceed the current row limit
    if (sheetMeta && rows.length > currentRows) {
      const resizeRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            requests: [
              {
                updateSheetProperties: {
                  properties: {
                    sheetId: sheetMeta.properties.sheetId,
                    gridProperties: { rowCount: Math.max(rows.length + 100, currentRows) },
                  },
                  fields: 'gridProperties.rowCount',
                },
              },
            ],
          }),
        },
      );
      if (!resizeRes.ok) {
        const d: any = await resizeRes.json().catch(() => ({}));
        throw new Error(d.error?.message || `Could not expand sheet rows (${resizeRes.status})`);
      }
    }

    const quotedTab = quoteSheetTab(tabName);
    for (let offset = 0; offset < rows.length; offset += CHUNK_ROWS) {
      const chunk = rows.slice(offset, offset + CHUNK_ROWS);
      const startRow = offset + 1;
      const range = `${quotedTab}!A${startRow}`;
      await this.putValuesWithRetry(token, spreadsheetId, range, chunk);
    }

    // Clear any stale tail rows only AFTER new rows are written safely
    if (currentRows > rows.length) {
      const clearRange = `${quotedTab}!A${rows.length + 1}:Z${currentRows}`;
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(clearRange)}:clear`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: '{}',
        },
      ).catch(() => null);
    }
  }

  private async putValuesWithRetry(
    token: string,
    spreadsheetId: string,
    range: string,
    values: string[][],
  ) {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ range, majorDimension: 'ROWS', values }),
      });
      if (res.ok) return;
      const data: any = await res.json().catch(() => ({}));
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < 3) {
        await new Promise(r => setTimeout(r, attempt * 1000));
        continue;
      }
      throw new Error(data.error?.message || `Google Sheets write failed (${res.status})`);
    }
  }
}
