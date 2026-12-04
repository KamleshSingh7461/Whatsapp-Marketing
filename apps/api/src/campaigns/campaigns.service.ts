import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Campaign, Prisma, RecipientStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TemplatesService } from '../templates/templates.service';
import { CampaignSenderService } from './campaign-sender.service';
import { LaunchCampaignDto } from './dto/launch-campaign.dto';
import { CampaignProgress, estimateCostUSD, loadCounts, summarize } from './campaign-progress';
import { isMetaBlocked } from '../delivery-blocks/delivery-blocks.logic';
import { WhatsappIntegrationService } from '../whatsapp-integration/whatsapp-integration.service';
import { BroadcastChatService } from './broadcast-chat.service';
import { checkScheduleTime, scheduleDecision } from './campaign-schedule.logic';
import { nameComponentsFor } from './template-name.logic';

const SCHEDULE_TICK_MS = 15_000;

const ALL_OPTED_IN = 'All Opted-In';
const INTERNAL_TEST_GROUP = 'Internal Team Test Group';
const INTERNAL_TEAM_TAG = 'Internal Team';

const LEGACY_STATS = { sent: 0, delivered: 0, read: 0, clickedOrReplied: 0, converted: 0, failed: 0, revenue: 0, cost: 0 };

@Injectable()
export class CampaignsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CampaignsService.name);
  private scheduleTimer: NodeJS.Timeout | null = null;
  private scheduleBusy = false;

  constructor(
    private prisma: PrismaService,
    private templates: TemplatesService,
    private sender: CampaignSenderService,
    private whatsapp: WhatsappIntegrationService,
    private broadcastChat: BroadcastChatService,
  ) {}

  onModuleInit() {
    if (!this.sender.scheduling) return;
    this.scheduleTimer = setInterval(() => void this.startDueScheduled(), SCHEDULE_TICK_MS);
    void this.startDueScheduled();
  }

  onModuleDestroy() {
    if (this.scheduleTimer) clearInterval(this.scheduleTimer);
  }

  // ---------------------------------------------------------------- listing

  /** Shape sent to the web app. Every campaign with per-number records carries live, real progress. */
  private toDto(c: Campaign, counts?: Record<string, number>) {
    const seg = (c.segmentJson as any) || {};
    const stored = (c.stats as any) || {};
    const serverSend = !!seg.serverSend;
    // Measured: there is one record per number, kept up to date by Meta's delivery receipts. Server-sent campaigns
    // always are; browser-sent ones are since they started recording each send. Older ones only have the estimate
    // made at launch.
    // A scheduled broadcast that has not started has no per-number records yet: nothing to measure.
    const notStarted = !!seg.scheduled && !c.startedAt;
    const measured = !notStarted && (serverSend || Object.keys(counts ?? {}).length > 0);
    const progress = measured ? summarize(counts ?? {}) : undefined;

    const stats = progress
      ? {
          sent: progress.accepted,
          delivered: progress.delivered + progress.read,
          read: progress.read,
          clickedOrReplied: stored.clickedOrReplied || 0,
          converted: stored.converted || 0,
          failed: progress.failed,
          revenue: stored.revenue || 0,
          // Meta bills a template message when it is delivered, so only delivered (and read) ones cost money.
          cost: estimateCostUSD(progress.delivered + progress.read, seg.category),
        }
      : {
          sent: stored.sent || 0,
          delivered: stored.delivered || 0,
          read: stored.read || 0,
          clickedOrReplied: stored.clickedOrReplied || 0,
          converted: stored.converted || 0,
          failed: stored.failed || 0,
          revenue: stored.revenue || 0,
          cost: stored.cost || 0,
        };

    return {
      id: c.id,
      name: c.name,
      templateName: seg.templateName || 'fgsn_learn_notification',
      category: seg.category,
      targetTags: seg.targetTags || [],
      totalRecipients: progress ? progress.total : seg.totalRecipients || 1000,
      status: c.status,
      scheduledAt: c.scheduledAt ? c.scheduledAt.toISOString() : null,
      /** Why a scheduled broadcast did not start (template no longer approved, nobody to send to, time missed...). */
      scheduleError: seg.scheduleError || null,
      createdAt: c.createdAt.toISOString(),
      startedAt: c.startedAt ? c.startedAt.toISOString() : null,
      completedAt: c.completedAt ? c.completedAt.toISOString() : null,
      serverSend,
      measured,
      pauseReason: c.pauseReason,
      progress,
      stats,
    };
  }

  async getAllCampaigns() {
    try {
      const campaigns = await this.prisma.campaign.findMany({ orderBy: { createdAt: 'desc' } });
      // Per-number counts are extra: if they cannot be read, the history is still listed (without reports).
      const counts = await loadCounts(this.prisma, campaigns.map(c => c.id)).catch((e: any) => {
        this.logger.warn(`Could not load per-number counts: ${e.message}`);
        return new Map<string, Record<string, number>>();
      });
      return campaigns.map(c => this.toDto(c, counts.get(c.id)));
    } catch (e: any) {
      this.logger.error(`Failed to get campaigns: ${e.message}`);
      return [];
    }
  }

  private async getOneDto(id: string) {
    const c = await this.prisma.campaign.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Campaign not found');
    const counts = await loadCounts(this.prisma, [id]);
    return this.toDto(c, counts.get(id));
  }

  // ---------------------------------------------------------------- legacy (browser-sent) paths

  async createCampaign(dto: {
    name: string;
    templateName: string;
    targetTags?: string[];
    totalRecipients?: number;
    stats?: any;
    status?: any;
  }) {
    try {
      const created = await this.prisma.campaign.create({
        data: {
          name: dto.name,
          status: dto.status || 'SENDING',
          templateId: undefined,
          segmentJson: {
            templateName: dto.templateName,
            targetTags: dto.targetTags || [],
            totalRecipients: dto.totalRecipients || 1000,
          },
          stats: dto.stats || { ...LEGACY_STATS },
        },
      });
      return this.toDto(created);
    } catch (e: any) {
      this.logger.error(`Failed to create campaign ${dto.name}: ${e.message}`);
      throw e;
    }
  }

  async updateCampaign(id: string, dto: { status?: any; stats?: any }) {
    try {
      const existing = await this.prisma.campaign.findUnique({ where: { id } });
      if (!existing) return null;

      // Server-sent campaigns are owned by the worker; the browser must not overwrite their state.
      if ((existing.segmentJson as any)?.serverSend) {
        throw new BadRequestException('This campaign is managed by the server. Use pause, resume or cancel.');
      }

      const updated = await this.prisma.campaign.update({
        where: { id },
        data: {
          status: dto.status || existing.status,
          stats: dto.stats ? { ...(existing.stats as any), ...dto.stats } : (existing.stats as any),
        },
      });
      return this.toDto(updated);
    } catch (e: any) {
      if (e instanceof BadRequestException) throw e;
      this.logger.error(`Failed to update campaign ${id}: ${e.message}`);
      return null;
    }
  }

  /**
   * Browser-sent broadcasts: sends the campaign's template to one number and keeps a record of it, as the server worker
   * does, so the campaign gets a real per-number report. The record is written BEFORE Meta is called, so Meta's
   * delivery receipt (which can arrive within a second) always finds it, then it is updated with Meta's answer.
   * Returns the same shape as POST /whatsapp/send-template.
   */
  async sendOne(id: string, dto: { to: string; language?: string; contactId?: string; displayName?: string }) {
    const campaign = await this.prisma.campaign.findUnique({ where: { id } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    const seg = (campaign.segmentJson as any) || {};
    if (seg.serverSend) throw new BadRequestException('This campaign is sent by the server.');
    if (!seg.templateName) throw new BadRequestException('This campaign has no template.');
    let phone = String(dto?.to || '').replace(/[^\d]/g, '');
    if (phone.length === 10) phone = '91' + phone;
    if (phone.length < 7 || phone.length > 15) throw new BadRequestException('Not a valid phone number.');

    // Recording is best-effort: if it fails, the message is still sent (the report just misses this number).
    const row = await this.prisma.campaignRecipient
      .upsert({
        where: { campaignId_phone: { campaignId: id, phone } },
        create: {
          campaignId: id,
          phone,
          contactId: dto.contactId || null,
          displayName: dto.displayName ? String(dto.displayName).slice(0, 100) : null,
          status: RecipientStatus.SENDING,
          attempts: 1,
        },
        update: { status: RecipientStatus.SENDING, attempts: { increment: 1 }, errorCode: null, errorMessage: null },
      })
      .catch((e: any) => {
        this.logger.warn(`Could not record +${phone} for campaign ${id} before sending: ${e.message}`);
        return null;
      });

    let res: any;
    try {
      // A template with {{1}} needs the contact's name, or Meta refuses it (#132000). Templates are cached, so this is cheap.
      const all: any[] = await this.templates.findAll().catch(() => []);
      const tpl = all.find(t => t.name === seg.templateName && (!dto.language || t.language === dto.language))
        ?? all.find(t => t.name === seg.templateName);
      const components = nameComponentsFor(tpl?.bodyJson?.body, dto.displayName);
      res = await this.whatsapp.sendTemplateMessage({ to: phone, templateName: seg.templateName, language: dto.language, components });
    } catch (e: any) {
      res = { success: false, error: e?.message || 'Send failed' };
    }

    if (!row) return res;
    await this.prisma.campaignRecipient
      .update({
        where: { id: row.id },
        data: res?.success
          ? { status: RecipientStatus.SENT, metaMessageId: res.messageId, sentAt: new Date() }
          : {
              status: RecipientStatus.FAILED,
              errorCode: String(res?.metaResponse?.error?.code ?? 'SEND_FAILED').slice(0, 50),
              errorMessage: String(res?.error || 'Send failed').slice(0, 500),
            },
      })
      .catch((e: any) => this.logger.warn(`Could not record the send to +${phone} for campaign ${id}: ${e.message}`));

    // If this person already has a chat, the broadcast shows there right away (best-effort, never delays the send).
    if (res?.success) void this.broadcastChat.addToChat(phone, { bumpChat: true });
    return res;
  }

  // ---------------------------------------------------------------- server-side sending

  get serverSendEnabled() {
    return { enabled: this.sender.enabled, scheduling: this.sender.scheduling, stub: this.sender.stub };
  }

  /** Same audience definition as apps/web/src/lib/campaignAudience.ts. Opt-in is always required. */
  private async resolveRecipients(targetTags: string[]) {
    const all = targetTags.length === 0 || targetTags.includes(ALL_OPTED_IN);
    const wanted = targetTags.map(t => (t === INTERNAL_TEST_GROUP ? INTERNAL_TEAM_TAG : t));
    const candidates = await this.prisma.contact.findMany({
      where: { optedIn: true, ...(all ? {} : { tags: { hasSome: wanted } }) },
      select: { id: true, phone: true, displayName: true, attributes: true },
      orderBy: { createdAt: 'asc' },
    });
    // Leave out people Meta has recently refused to deliver to: sending to them again only adds more refusals.
    const now = new Date();
    const recipients = candidates.filter(c => !isMetaBlocked(c.attributes, now));
    return { recipients, skippedMetaBlocked: candidates.length - recipients.length };
  }

  /** Only templates we can actually send unattended: approved, with at most {{1}} in the body. */
  private async requireSendableTemplate(name: string, language?: string) {
    const all: any[] = await this.templates.findAll();
    const t = all.find(x => x.name === name && (!language || x.language === language)) ?? all.find(x => x.name === name);
    if (!t) throw new BadRequestException(`Template "${name}" was not found.`);

    const status = String(t.status || '').toUpperCase();
    if (status !== 'APPROVED') {
      throw new BadRequestException(`Template "${name}" is ${status || 'not approved'}; only APPROVED templates can be broadcast.`);
    }

    const body = String(t.bodyJson?.body ?? '');
    const header = t.bodyJson?.header;
    // An image / video / document header is fine: every send attaches the template's own media (WhatsappIntegrationService).
    if (typeof header?.text === 'string' && /\{\{\d+\}\}/.test(header.text)) {
      throw new BadRequestException(`Template "${name}" has a variable in its header, which is not supported yet.`);
    }
    const urlWithVariable = (t.bodyJson?.buttons ?? []).some((b: any) => typeof b?.url === 'string' && b.url.includes('{{'));
    if (urlWithVariable) {
      throw new BadRequestException(`Template "${name}" has a button URL variable, which is not supported yet.`);
    }

    const vars = Array.from(new Set((body.match(/\{\{(\d+)\}\}/g) || []).map(v => Number(v.replace(/\D/g, '')))));
    if (vars.some(v => v !== 1)) {
      throw new BadRequestException(`Template "${name}" uses ${vars.length} variables; only {{1}} (the contact's name) is supported.`);
    }

    return { name: String(t.name), language: String(t.language), category: String(t.category || 'MARKETING'), usesName: vars.length === 1 };
  }

  private audienceError(audience: { skippedMetaBlocked: number }) {
    return new BadRequestException(
      audience.skippedMetaBlocked > 0
        ? `Everyone in this audience (${audience.skippedMetaBlocked}) is resting because Meta recently refused to deliver to them. Try again later or choose another audience.`
        : 'No opted-in contacts match the selected audience.',
    );
  }

  /** Creates one QUEUED row per recipient: the worker sends them from there. */
  private async queueRecipients(
    tx: Prisma.TransactionClient,
    campaignId: string,
    contacts: Array<{ id: string; phone: string; displayName: string | null }>,
  ) {
    for (let i = 0; i < contacts.length; i += 1000) {
      await tx.campaignRecipient.createMany({
        data: contacts.slice(i, i + 1000).map(ct => ({
          campaignId,
          contactId: ct.id,
          phone: ct.phone,
          displayName: ct.displayName,
        })),
        skipDuplicates: true,
      });
    }
  }

  async launch(dto: LaunchCampaignDto) {
    const scheduled = dto.scheduledAt !== undefined && dto.scheduledAt !== null && dto.scheduledAt !== '';
    if (scheduled ? !this.sender.scheduling : !this.sender.enabled) {
      throw new ServiceUnavailableException({
        code: 'SERVER_SEND_DISABLED',
        message: scheduled
          ? 'Scheduled broadcasts are turned off on this server (BROADCAST_SCHEDULER=off).'
          : 'Server-side sending is not enabled on this server.',
      });
    }

    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Campaign name is required.');

    let scheduledAt: Date | null = null;
    if (scheduled) {
      const check = checkScheduleTime(String(dto.scheduledAt), new Date());
      if (!check.ok) throw new BadRequestException(check.message);
      scheduledAt = check.at;
    }

    const template = await this.requireSendableTemplate(dto.templateName, dto.language);
    const targetTags = dto.targetTags ?? [];
    const audience = await this.resolveRecipients(targetTags);
    const contacts = audience.recipients;
    // Checked now as well as at send time, so a mistake shows up while the person is still on the form.
    if (contacts.length === 0) throw this.audienceError(audience);

    // Double-click / retry guard: the same name launched in the last two minutes is almost certainly a duplicate.
    const recent = await this.prisma.campaign.findFirst({
      where: { name, createdAt: { gte: new Date(Date.now() - 120_000) }, segmentJson: { path: ['serverSend'], equals: true } },
    });
    if (recent) {
      throw new ConflictException('A broadcast with this name was just launched. Check the list before sending again.');
    }

    const segmentJson = {
      serverSend: true,
      ...(scheduledAt ? { scheduled: true } : {}),
      templateName: template.name,
      language: template.language,
      category: template.category,
      usesName: template.usesName,
      targetTags,
      totalRecipients: contacts.length,
      skippedMetaBlocked: audience.skippedMetaBlocked,
    };

    if (scheduledAt) {
      // Nobody is queued yet: the audience is worked out again at the scheduled time, so contacts added in the meantime
      // are included and anyone who opted out in the meantime is not messaged.
      const c = await this.prisma.campaign.create({
        data: { name, status: 'SCHEDULED', scheduledAt, segmentJson, stats: { ...LEGACY_STATS } },
      });
      this.logger.log(`Campaign ${c.id} "${name}" scheduled for ${scheduledAt.toISOString()} (${contacts.length} recipients right now).`);
      return this.getOneDto(c.id);
    }

    const campaign = await this.prisma.$transaction(
      async tx => {
        const c = await tx.campaign.create({
          data: { name, status: 'SENDING', startedAt: new Date(), segmentJson, stats: { ...LEGACY_STATS } },
        });
        await this.queueRecipients(tx, c.id, contacts);
        return c;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );

    this.logger.log(`Campaign ${campaign.id} "${name}" queued for ${contacts.length} recipients.`);
    return this.getOneDto(campaign.id);
  }

  /** Starts every scheduled broadcast whose time has come. Runs every few seconds while scheduling is on. */
  async startDueScheduled() {
    if (this.scheduleBusy) return;
    this.scheduleBusy = true;
    try {
      const due = await this.prisma.campaign.findMany({
        where: { status: 'SCHEDULED', scheduledAt: { lte: new Date() } },
        orderBy: { scheduledAt: 'asc' },
      });
      for (const c of due) {
        try {
          await this.startScheduled(c);
        } catch (e: any) {
          // Left SCHEDULED, so the next tick tries again (a database hiccup should not lose the broadcast).
          this.logger.error(`Could not start scheduled campaign ${c.id}: ${e?.message ?? e}`);
        }
      }
    } catch (e: any) {
      this.logger.error(`Scheduled broadcast check failed: ${e?.message ?? e}`);
    } finally {
      this.scheduleBusy = false;
    }
  }

  /** Marks a scheduled broadcast as not sent, with the reason shown on the Broadcasts page. */
  private async failScheduled(c: Campaign, reason: string) {
    await this.prisma.campaign.updateMany({
      where: { id: c.id, status: 'SCHEDULED' },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        segmentJson: { ...((c.segmentJson as any) || {}), scheduleError: reason },
      },
    });
    this.logger.warn(`Scheduled campaign ${c.id} "${c.name}": ${reason}`);
  }

  private async startScheduled(c: Campaign) {
    const seg = (c.segmentJson as any) || {};
    if (!seg.serverSend || !c.scheduledAt) return;

    if (scheduleDecision(c.scheduledAt, new Date()) === 'missed') {
      return this.failScheduled(
        c,
        'Not sent: the server was not running at the scheduled time, and by the time it was back it was more than 6 hours late. Schedule it again if it is still wanted.',
      );
    }

    // The template may have been paused, rejected or edited since the broadcast was scheduled.
    let template: Awaited<ReturnType<CampaignsService['requireSendableTemplate']>>;
    try {
      template = await this.requireSendableTemplate(seg.templateName, seg.language);
    } catch (e: any) {
      if (e instanceof BadRequestException) return this.failScheduled(c, `Not sent: ${e.message}`);
      throw e;
    }

    const targetTags: string[] = Array.isArray(seg.targetTags) ? seg.targetTags : [];
    const audience = await this.resolveRecipients(targetTags);
    if (audience.recipients.length === 0) {
      return this.failScheduled(c, `Not sent: ${this.audienceError(audience).message}`);
    }

    const started = await this.prisma.$transaction(
      async tx => {
        // Claim it first: if it was cancelled a moment ago, or already started, nothing is queued.
        const claim = await tx.campaign.updateMany({
          where: { id: c.id, status: 'SCHEDULED' },
          data: {
            status: 'SENDING',
            startedAt: new Date(),
            segmentJson: {
              ...seg,
              language: template.language,
              category: template.category,
              usesName: template.usesName,
              totalRecipients: audience.recipients.length,
              skippedMetaBlocked: audience.skippedMetaBlocked,
            },
          },
        });
        if (claim.count === 0) return false;
        await this.queueRecipients(tx, c.id, audience.recipients);
        return true;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
    if (started) {
      this.logger.log(`Scheduled campaign ${c.id} "${c.name}" started: ${audience.recipients.length} recipients queued.`);
    }
  }

  private async requireServerCampaign(id: string) {
    const c = await this.prisma.campaign.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Campaign not found');
    if (!(c.segmentJson as any)?.serverSend) {
      throw new BadRequestException('This campaign was sent from a browser session and cannot be controlled from the server.');
    }
    return c;
  }

  async pause(id: string) {
    const c = await this.requireServerCampaign(id);
    if (c.status !== 'SENDING') throw new BadRequestException(`Only a sending campaign can be paused (this one is ${c.status}).`);
    await this.prisma.campaign.update({ where: { id }, data: { status: 'PAUSED' } });
    return this.getOneDto(id);
  }

  async resume(id: string) {
    const c = await this.requireServerCampaign(id);
    if (c.status !== 'PAUSED') throw new BadRequestException(`Only a paused campaign can be resumed (this one is ${c.status}).`);
    await this.prisma.campaign.update({ where: { id }, data: { status: 'SENDING', pauseReason: null } });
    return this.getOneDto(id);
  }

  /** Stops sending. Anything already handed to Meta stays as it is; unsent recipients are cancelled. */
  async cancel(id: string) {
    const c = await this.requireServerCampaign(id);
    if (c.status === 'SCHEDULED') {
      // Nothing has been queued yet. Guarded on the status, in case it started a moment ago.
      const r = await this.prisma.campaign.updateMany({
        where: { id, status: 'SCHEDULED' },
        data: { status: 'CANCELLED', completedAt: new Date() },
      });
      if (r.count === 0) throw new BadRequestException('This broadcast has just started sending. Refresh, then pause or cancel it.');
      return this.getOneDto(id);
    }
    if (c.status !== 'SENDING' && c.status !== 'PAUSED') {
      throw new BadRequestException(`Only a sending, paused or scheduled campaign can be cancelled (this one is ${c.status}).`);
    }
    await this.prisma.$transaction([
      this.prisma.campaignRecipient.updateMany({ where: { campaignId: id, status: 'QUEUED' }, data: { status: 'CANCELLED' } }),
      this.prisma.campaign.update({ where: { id }, data: { status: 'CANCELLED', completedAt: new Date(), pauseReason: null } }),
    ]);
    return this.getOneDto(id);
  }

  /** Explicit, admin-triggered retry of failed recipients (skips explicit 131050 marketing opt-outs). */
  async retryFailed(id: string) {
    const c = await this.requireServerCampaign(id);
    if (c.status === 'CANCELLED') throw new BadRequestException('A cancelled campaign cannot be retried.');
    const r = await this.prisma.campaignRecipient.updateMany({
      where: {
        campaignId: id,
        status: 'FAILED',
        OR: [{ errorCode: null }, { errorCode: { not: '131050' } }],
      },
      data: { status: 'QUEUED', errorCode: null, errorMessage: null },
    });
    if (r.count === 0) throw new BadRequestException('There are no retryable failed recipients (opt-outs are skipped).');
    if (c.status !== 'PAUSED') {
      await this.prisma.campaign.update({ where: { id }, data: { status: 'SENDING', completedAt: null, pauseReason: null } });
    }
    return this.getOneDto(id);
  }

  async getProgress(id: string) {
    const c = await this.prisma.campaign.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Campaign not found');
    const counts = await loadCounts(this.prisma, [id]);
    const progress: CampaignProgress = summarize(counts.get(id) ?? {});

    let etaSeconds: number | null = null;
    if (c.status === 'SENDING' && c.startedAt && progress.processed > 0) {
      const elapsed = (Date.now() - c.startedAt.getTime()) / 1000;
      const rate = elapsed > 0 ? progress.processed / elapsed : 0;
      if (rate > 0) etaSeconds = Math.round((progress.queued + progress.sending) / rate);
    }

    return {
      id: c.id,
      status: c.status,
      pauseReason: c.pauseReason,
      startedAt: c.startedAt ? c.startedAt.toISOString() : null,
      completedAt: c.completedAt ? c.completedAt.toISOString() : null,
      progress,
      etaSeconds,
    };
  }

  /** One page of a campaign's numbers. `status` may list several, comma-separated; `q` matches name or number. */
  async getRecipients(id: string, opts: { status?: string; q?: string; limit?: number; offset?: number }) {
    const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
    const offset = Math.max(Number(opts.offset) || 0, 0);
    const known = Object.values(RecipientStatus) as string[];
    const statuses = String(opts.status || '')
      .split(',')
      .map(x => x.trim().toUpperCase())
      .filter(x => known.includes(x)) as RecipientStatus[];
    const q = String(opts.q || '').trim().slice(0, 50);
    const digits = q.replace(/[^\d]/g, '');

    const where: Prisma.CampaignRecipientWhereInput = {
      campaignId: id,
      ...(statuses.length > 0 ? { status: { in: statuses } } : {}),
      ...(q
        ? {
            OR: [
              { displayName: { contains: q, mode: 'insensitive' as const } },
              ...(digits ? [{ phone: { contains: digits } }] : []),
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.campaignRecipient.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        take: limit,
        skip: offset,
        select: { id: true, phone: true, displayName: true, status: true, errorCode: true, errorMessage: true, attempts: true, sentAt: true, deliveredAt: true, readAt: true },
      }),
      this.prisma.campaignRecipient.count({ where }),
    ]);
    return { items, total, limit, offset };
  }

  // ---------------------------------------------------------------- delivery receipts from Meta

  /**
   * Called from the WhatsApp webhook for every status update. Advances a recipient only forwards
   * (SENT -> DELIVERED -> READ) so late or out-of-order receipts can never move it backwards.
   * Returns how many campaign recipients matched (0 for ordinary chat messages).
   */
  async applyDeliveryStatus(
    metaMessageId: string,
    status: 'sent' | 'delivered' | 'read' | 'failed',
    error?: { code?: string | number; message?: string },
  ): Promise<number> {
    if (!metaMessageId) return 0;
    const now = new Date();

    if (status === 'delivered') {
      const r = await this.prisma.campaignRecipient.updateMany({
        where: { metaMessageId, status: { in: ['SENDING', 'SENT'] } },
        data: { status: 'DELIVERED', deliveredAt: now },
      });
      return r.count;
    }
    if (status === 'read') {
      const r = await this.prisma.campaignRecipient.updateMany({
        where: { metaMessageId, status: { in: ['SENDING', 'SENT', 'DELIVERED'] } },
        data: { status: 'READ', readAt: now },
      });
      return r.count;
    }
    if (status === 'failed') {
      const r = await this.prisma.campaignRecipient.updateMany({
        where: { metaMessageId, status: { in: ['SENDING', 'SENT', 'DELIVERED'] } },
        data: {
          status: 'FAILED',
          errorCode: error?.code != null ? String(error.code) : 'DELIVERY_FAILED',
          errorMessage: String(error?.message ?? 'Meta reported the message as failed').slice(0, 500),
        },
      });
      return r.count;
    }
    // 'sent': the worker already records SENT when Meta accepts the request.
    return 0;
  }
}
