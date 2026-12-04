import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { gzipSync } from 'node:zlib';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { decryptToken, encryptToken } from '../common/crypto/token-cipher';
import {
  buildContactsSheetRows,
  buildLeadsSheetRows,
  localYmdAndTime,
  parseRecipientEmails,
  rowsToCsvString,
  shouldRunDailyBackup,
} from '../google-sheets-backup/google-sheets-backup.logic';

const SINGLETON_ID = 'default';
const TICK_MS = 60_000;
const ADVISORY_LOCK_KEY = 73910422;
const GZIP_THRESHOLD_BYTES = 15 * 1024 * 1024;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

@Injectable()
export class EmailBackupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailBackupService.name);
  private timer: NodeJS.Timeout | null = null;
  private sending = false;
  private lastAttemptAt: Date | null = null;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private mail: MailService,
  ) {}

  onModuleInit() {
    if (this.config.get<string>('EMAIL_BACKUP_SCHEDULER') === 'off') {
      this.logger.log('Daily Email SMTP backup scheduler is OFF (EMAIL_BACKUP_SCHEDULER=off).');
      return;
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.logger.log('Daily Email SMTP backup scheduler initialized.');
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick() {
    if (this.sending) return;
    try {
      const cfg = await this.loadRow();
      if (!cfg) return;
      const recipients = this.resolveRecipients(cfg.recipients);
      if (
        !shouldRunDailyBackup({
          enabled: cfg.enabled,
          hasTarget: recipients.length > 0 && this.hasSmtpReady(cfg),
          syncTime: cfg.syncTime,
          syncTimezone: cfg.syncTimezone,
          lastSyncAt: cfg.lastSentAt,
          lastSyncStatus: cfg.lastSentStatus,
          lastAttemptAt: this.lastAttemptAt,
        })
      ) {
        return;
      }

      const lockRows = await this.prisma.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_lock(${ADVISORY_LOCK_KEY}) AS locked
      `.catch(() => [{ locked: true }]);
      if (!lockRows[0]?.locked) return;

      try {
        this.lastAttemptAt = new Date();
        await this.sendNow('SCHEDULED');
      } finally {
        await this.prisma.$queryRaw`SELECT pg_advisory_unlock(${ADVISORY_LOCK_KEY})`.catch(() => null);
      }
    } catch (e: any) {
      this.logger.warn(`Email backup scheduled tick error: ${e?.message ?? e}`);
    }
  }

  private async loadRow() {
    return this.prisma.emailBackupConfig.findUnique({ where: { id: SINGLETON_ID } });
  }

  private resolveRecipients(raw?: string | null): string[] {
    const source = raw?.trim() || this.config.get<string>('EMAIL_BACKUP_RECIPIENTS') || '';
    return parseRecipientEmails(source).valid;
  }

  private hasSmtpReady(cfg: {
    useCustomSmtp: boolean;
    smtpHost: string | null;
    smtpUser: string | null;
    smtpPassEnc: string | null;
  }): boolean {
    if (cfg.useCustomSmtp) {
      return Boolean(cfg.smtpHost && cfg.smtpUser && cfg.smtpPassEnc);
    }
    return this.mail.getEnvSmtpSummary().configured;
  }

  async getStatus() {
    const row = await this.loadRow().catch(() => null);
    const envSmtp = this.mail.getEnvSmtpSummary();
    const recipientsList = this.resolveRecipients(row?.recipients);
    const useCustomSmtp = row?.useCustomSmtp ?? false;
    const customComplete = Boolean(row?.smtpHost && row?.smtpUser && row?.smtpPassEnc);
    const smtpReady = useCustomSmtp ? customComplete : envSmtp.configured;

    return {
      enabled: row?.enabled ?? false,
      recipients: row?.recipients || this.config.get<string>('EMAIL_BACKUP_RECIPIENTS') || '',
      includeLeads: row?.includeLeads ?? true,
      syncTime: row?.syncTime || '02:00',
      syncTimezone: row?.syncTimezone || 'Asia/Kolkata',
      useCustomSmtp,
      smtpHost: row?.smtpHost || '',
      smtpPort: row?.smtpPort ?? 587,
      smtpUser: row?.smtpUser || '',
      hasCustomSmtpPass: Boolean(row?.smtpPassEnc),
      smtpFrom: row?.smtpFrom || '',
      envSmtpConfigured: envSmtp.configured,
      envSmtpHost: envSmtp.host,
      envSmtpPort: envSmtp.port,
      envSmtpUser: envSmtp.user,
      envSmtpFrom: envSmtp.from,
      readyToSend: recipientsList.length > 0 && smtpReady,
      lastSentAt: row?.lastSentAt ? row.lastSentAt.toISOString() : null,
      lastSentStatus: row?.lastSentStatus || null,
      lastSentMessage: row?.lastSentMessage || null,
      lastSentContacts: row?.lastSentContacts ?? 0,
      lastSentLeads: row?.lastSentLeads ?? 0,
    };
  }

  async getLogs(limitInput?: string) {
    const take = Math.min(Math.max(Number(limitInput) || 20, 1), 100);
    return this.prisma.emailBackupLog.findMany({
      orderBy: { createdAt: 'desc' },
      take,
    });
  }

  async updateConfig(body: {
    enabled?: boolean;
    recipients?: string;
    includeLeads?: boolean;
    syncTime?: string;
    syncTimezone?: string;
    useCustomSmtp?: boolean;
    smtpHost?: string;
    smtpPort?: number | string;
    smtpUser?: string;
    smtpPass?: string;
    smtpFrom?: string;
  }) {
    const update: any = {};

    if (body.recipients !== undefined) {
      const parsed = parseRecipientEmails(body.recipients);
      if (parsed.invalid.length > 0) {
        throw new BadRequestException(`Invalid email address(es): ${parsed.invalid.join(', ')}`);
      }
      update.recipients = parsed.valid.join(', ');
    }

    if (typeof body.enabled === 'boolean') update.enabled = body.enabled;
    if (typeof body.includeLeads === 'boolean') update.includeLeads = body.includeLeads;
    if (typeof body.syncTime === 'string' && /^\d{2}:\d{2}$/.test(body.syncTime.trim())) {
      update.syncTime = body.syncTime.trim();
    }
    if (typeof body.syncTimezone === 'string' && body.syncTimezone.trim()) {
      update.syncTimezone = body.syncTimezone.trim();
    }

    if (typeof body.useCustomSmtp === 'boolean') update.useCustomSmtp = body.useCustomSmtp;
    if (body.smtpHost !== undefined) update.smtpHost = body.smtpHost.trim() || null;
    if (body.smtpPort !== undefined) {
      const port = Number(body.smtpPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new BadRequestException('SMTP port must be a number between 1 and 65535.');
      }
      update.smtpPort = port;
    }
    if (body.smtpUser !== undefined) update.smtpUser = body.smtpUser.trim() || null;
    if (body.smtpFrom !== undefined) update.smtpFrom = body.smtpFrom.trim() || null;

    if (typeof body.smtpPass === 'string' && body.smtpPass.trim()) {
      const encryptionKey = this.config.getOrThrow<string>('ENCRYPTION_KEY');
      update.smtpPassEnc = encryptToken(body.smtpPass.trim(), encryptionKey);
    }

    await this.prisma.emailBackupConfig.upsert({
      where: { id: SINGLETON_ID },
      create: { id: SINGLETON_ID, ...update },
      update,
    });

    return this.getStatus();
  }

  /**
   * Builds Contacts (and optionally WhatsApp Enquiries) CSV attachments and emails them via SMTP.
   */
  async sendNow(trigger: 'MANUAL' | 'SCHEDULED' = 'MANUAL') {
    if (this.sending) {
      throw new BadRequestException('An email backup is already being sent. Please wait a few seconds.');
    }

    this.sending = true;
    const startedAt = Date.now();
    const row = await this.loadRow();
    const recipients = this.resolveRecipients(row?.recipients);

    if (recipients.length === 0) {
      this.sending = false;
      throw new BadRequestException('Please add at least one valid recipient email address (e.g. contact@fgsnlive.com).');
    }

    const recipientsLabel = recipients.join(', ');

    try {
      let customSmtp:
        | { host: string; port: number; user: string; pass: string; from?: string }
        | undefined;

      if (row?.useCustomSmtp) {
        const encryptionKey = this.config.get<string>('ENCRYPTION_KEY') || '';
        if (!row.smtpHost || !row.smtpUser || !row.smtpPassEnc) {
          throw new BadRequestException(
            'Custom SMTP is enabled, so SMTP Host, Username, and Password are required.',
          );
        }
        if (!encryptionKey) {
          throw new BadRequestException('ENCRYPTION_KEY is missing in server configuration.');
        }
        customSmtp = {
          host: row.smtpHost,
          port: row.smtpPort || 587,
          user: row.smtpUser,
          pass: decryptToken(row.smtpPassEnc, encryptionKey),
          from: row.smtpFrom || undefined,
        };
      } else if (!this.mail.getEnvSmtpSummary().configured) {
        throw new BadRequestException(
          'Server SMTP (.env SMTP_HOST/SMTP_USER/SMTP_PASS) is not configured yet. Either configure .env or enable Custom SMTP in settings.',
        );
      }

      const includeLeads = row?.includeLeads ?? true;
      const timezone = row?.syncTimezone || 'Asia/Kolkata';

      const [contacts, leads] = await Promise.all([
        this.prisma.contact.findMany({ orderBy: { createdAt: 'asc' } }),
        includeLeads
          ? this.prisma.whatsappLead.findMany({ orderBy: { createdAt: 'desc' } })
          : Promise.resolve([]),
      ]);

      const now = new Date();
      const { ymd, hhmm } = localYmdAndTime(now, timezone);

      const contactsBuf = Buffer.from(rowsToCsvString(buildContactsSheetRows(contacts), [0]), 'utf8');
      const rawFiles: Array<{ filename: string; content: Buffer; contentType: string }> = [
        {
          filename: `FGSN_Contacts_Backup_${ymd}.csv`,
          content: contactsBuf,
          contentType: 'text/csv; charset=utf-8',
        },
      ];

      if (includeLeads) {
        const leadsBuf = Buffer.from(rowsToCsvString(buildLeadsSheetRows(leads as any), [3, 4]), 'utf8');
        rawFiles.push({
          filename: `FGSN_WhatsApp_Enquiries_Backup_${ymd}.csv`,
          content: leadsBuf,
          contentType: 'text/csv; charset=utf-8',
        });
      }

      const rawTotal = rawFiles.reduce((sum, f) => sum + f.content.length, 0);
      const attachments =
        rawTotal > GZIP_THRESHOLD_BYTES
          ? rawFiles.map(f => ({
              filename: `${f.filename}.gz`,
              content: gzipSync(f.content),
              contentType: 'application/gzip',
            }))
          : rawFiles;

      const attachmentBytes = attachments.reduce((sum, a) => sum + a.content.length, 0);
      const triggerText = trigger === 'SCHEDULED' ? 'Scheduled daily' : 'Manual';
      const subject = `FGSN Contacts Backup (${ymd}) — ${contacts.length.toLocaleString('en-IN')} contacts`;

      const text = [
        `FGSN WhatsApp ERP — ${triggerText} Contact Backup`,
        `Date: ${ymd} ${hhmm} (${timezone})`,
        `Contacts backed up: ${contacts.length}`,
        ...(includeLeads ? [`WhatsApp Enquiries backed up: ${leads.length}`] : []),
        '',
        'The attached Contacts CSV preserves Phone, Display Name, and Tags as the first columns so it can be re-imported directly via Contacts -> Bulk Upload if needed.',
      ].join('\n');

      const html = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #111b21; line-height: 1.55;">
          <h2 style="color: #008069; margin: 0 0 8px 0;">FGSN WhatsApp ERP — Contact Backup</h2>
          <p style="margin: 0 0 14px 0; color: #54656f;">${escapeHtml(triggerText)} snapshot completed at <strong>${escapeHtml(ymd)} ${escapeHtml(hhmm)} (${escapeHtml(timezone)})</strong>.</p>
          <ul style="margin: 0 0 16px 0; padding-left: 18px;">
            <li><strong>Contacts backed up:</strong> ${contacts.length.toLocaleString('en-IN')}</li>
            ${includeLeads ? `<li><strong>WhatsApp Enquiries backed up:</strong> ${leads.length.toLocaleString('en-IN')}</li>` : ''}
            <li><strong>Recipient(s):</strong> ${escapeHtml(recipientsLabel)}</li>
          </ul>
          <p style="font-size: 13px; color: #54656f;">
            Your attached <code>FGSN_Contacts_Backup_${escapeHtml(ymd)}</code> file puts <strong>Phone</strong>, <strong>Display Name</strong>, and <strong>Tags</strong> first so you can re-import directly into <strong>Contacts → Bulk Upload</strong> anytime.
          </p>
        </div>
      `;

      await this.mail.sendEmailWithAttachments({
        to: recipients,
        subject,
        text,
        html,
        attachments,
        customSmtp,
      });

      const durationMs = Date.now() - startedAt;
      const kb = Math.max(1, Math.round(attachmentBytes / 1024));
      const message = `Emailed ${contacts.length} contact(s)${includeLeads ? ` & ${leads.length} enquiry(ies)` : ''} (${kb} KB) to ${recipientsLabel}.`;

      await this.prisma.emailBackupConfig.upsert({
        where: { id: SINGLETON_ID },
        create: {
          id: SINGLETON_ID,
          recipients: recipientsLabel,
          lastSentAt: now,
          lastSentStatus: 'SUCCESS',
          lastSentMessage: message,
          lastSentContacts: contacts.length,
          lastSentLeads: leads.length,
        },
        update: {
          lastSentAt: now,
          lastSentStatus: 'SUCCESS',
          lastSentMessage: message,
          lastSentContacts: contacts.length,
          lastSentLeads: leads.length,
        },
      });

      await this.prisma.emailBackupLog.create({
        data: {
          trigger,
          status: 'SUCCESS',
          recipients: recipientsLabel,
          contactsCount: contacts.length,
          leadsCount: leads.length,
          attachmentBytes,
          message,
          durationMs,
        },
      });

      this.logger.log(`Email SMTP backup (${trigger}) complete: ${message}`);
      return {
        success: true,
        message,
        contactsCount: contacts.length,
        leadsCount: leads.length,
        attachmentBytes,
        status: await this.getStatus(),
      };
    } catch (err: any) {
      const durationMs = Date.now() - startedAt;
      const errMsg = String(err?.message || err || 'Unknown SMTP error');
      this.logger.error(`Email SMTP backup (${trigger}) failed: ${errMsg}`);

      await this.prisma.emailBackupConfig
        .upsert({
          where: { id: SINGLETON_ID },
          create: {
            id: SINGLETON_ID,
            recipients: recipientsLabel,
            lastSentStatus: 'FAILED',
            lastSentMessage: errMsg.slice(0, 500),
          },
          update: {
            lastSentStatus: 'FAILED',
            lastSentMessage: errMsg.slice(0, 500),
          },
        })
        .catch(() => null);

      await this.prisma.emailBackupLog
        .create({
          data: {
            trigger,
            status: 'FAILED',
            recipients: recipientsLabel,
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
      this.sending = false;
    }
  }
}
