import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentLink, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import {
  CreateInput,
  LinkStatus,
  OPEN_STATUSES,
  STATUS_FILTERS,
  formatPaise,
  isOpen,
  nextState,
  rupeesToPaise,
  validateCreateInput,
} from './payment-links.logic';
import {
  MockLinks,
  PaymentLinkProvider,
  ProviderLinkState,
  ProviderName,
  RazorpayError,
  RazorpayLinks,
  fromRazorpayEntity,
} from './payment-links.provider';

type EventSource = 'staff' | 'webhook' | 'sync' | 'mock';
type Actor = { userId: string; name: string; role: AuthenticatedUser['role'] };

const SYNC_STALE_MS = 10 * 60_000; // a link checked in the last 10 minutes is not asked about again
const SYNC_BATCH = 50;
const WEBHOOK_EVENTS = ['payment_link.paid', 'payment_link.partially_paid', 'payment_link.cancelled', 'payment_link.expired'];

@Injectable()
export class PaymentLinksService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('PaymentLinks');
  private readonly providers: Record<ProviderName, PaymentLinkProvider>;
  private syncTimer: NodeJS.Timeout | null = null;
  private syncBusy = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    this.providers = {
      mock: new MockLinks(),
      razorpay: new RazorpayLinks(() => ({
        keyId: this.config.get<string>('RAZORPAY_KEY_ID'),
        keySecret: this.config.get<string>('RAZORPAY_KEY_SECRET'),
      })),
    };
  }

  /** Which system new links are created in. Anything but "razorpay" is test mode, so a typo never sends real links. */
  get providerName(): ProviderName {
    return (this.config.get<string>('PAYMENT_LINKS_PROVIDER') || 'mock').trim().toLowerCase() === 'razorpay' ? 'razorpay' : 'mock';
  }

  get webhookSecret() {
    return this.config.get<string>('RAZORPAY_WEBHOOK_SECRET') || undefined;
  }

  // Localhost never receives Razorpay's webhooks, and a webhook can be missed in production too: every 15 minutes
  // (PAYMENT_LINKS_SYNC_MINUTES, 0 turns it off) open links are re-read from Razorpay.
  onModuleInit() {
    const minutes = Number(this.config.get<string>('PAYMENT_LINKS_SYNC_MINUTES') ?? 15);
    if (!Number.isFinite(minutes) || minutes <= 0) return;
    this.syncTimer = setInterval(() => void this.syncOpen(), Math.max(1, minutes) * 60_000);
  }

  onModuleDestroy() {
    if (this.syncTimer) clearInterval(this.syncTimer);
  }

  // ---------------------------------------------------------------- reads

  async list(q: { status?: string; q?: string; page?: string; pageSize?: string }) {
    const page = Math.max(1, Math.floor(Number(q.page) || 1));
    const pageSize = Math.min(100, Math.max(5, Math.floor(Number(q.pageSize) || 25)));
    const where: Prisma.PaymentLinkWhereInput = {};
    const statuses = STATUS_FILTERS[q.status || 'all'];
    if (statuses) where.status = { in: statuses };
    const term = (q.q || '').trim().slice(0, 100);
    if (term) {
      const digits = term.replace(/\D/g, '');
      where.OR = [
        { description: { contains: term, mode: 'insensitive' } },
        { customerName: { contains: term, mode: 'insensitive' } },
        { customerEmail: { contains: term, mode: 'insensitive' } },
        { providerLinkId: { contains: term } },
        { paymentId: { contains: term } },
        { createdByName: { contains: term, mode: 'insensitive' } },
        ...(digits.length >= 4 ? [{ customerPhone: { contains: digits.slice(-10) } }] : []),
      ];
    }

    const [items, total, byStatus, open] = await Promise.all([
      this.prisma.paymentLink.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.paymentLink.count({ where }),
      this.prisma.paymentLink.groupBy({ by: ['status'], _count: { _all: true }, _sum: { amountPaid: true } }),
      this.prisma.paymentLink.aggregate({ where: { status: { in: OPEN_STATUSES } }, _sum: { amount: true, amountPaid: true } }),
    ]);
    const count = (s: LinkStatus[]) => byStatus.filter(r => s.includes(r.status)).reduce((a, r) => a + r._count._all, 0);

    return {
      items: items.map(l => this.toDto(l)),
      total,
      page,
      pageSize,
      summary: {
        collected: byStatus.reduce((a, r) => a + (r._sum.amountPaid ?? 0), 0),
        outstanding: (open._sum.amount ?? 0) - (open._sum.amountPaid ?? 0),
        open: count(OPEN_STATUSES),
        paid: count(['PAID']),
        cancelled: count(['CANCELLED']),
        expired: count(['EXPIRED']),
        all: count(['CREATED', 'PARTIALLY_PAID', 'PAID', 'CANCELLED', 'EXPIRED']),
      },
      settings: this.settings(),
    };
  }

  settings() {
    return {
      provider: this.providerName,
      testMode: this.providerName === 'mock',
      keysConfigured: !!(this.config.get('RAZORPAY_KEY_ID') && this.config.get('RAZORPAY_KEY_SECRET')),
      webhookConfigured: !!this.webhookSecret,
      webhookPath: '/api/webhooks/razorpay',
    };
  }

  async get(id: string) {
    const link = await this.prisma.paymentLink.findUnique({
      where: { id },
      include: { events: { orderBy: { createdAt: 'desc' }, take: 50 } },
    });
    if (!link) throw new NotFoundException('Payment link not found');
    return { ...this.toDto(link), events: link.events };
  }

  // ---------------------------------------------------------------- staff actions

  async create(user: AuthenticatedUser, body: CreateInput) {
    const checked = validateCreateInput(body ?? ({} as CreateInput));
    if ('error' in checked) throw new BadRequestException(checked.error);
    const input = checked.value;
    const actor = await this.actor(user);
    const provider = this.providers[this.providerName];

    // The row exists first, so its id can be Razorpay's reference_id and every webhook finds its way back.
    const link = await this.prisma.paymentLink.create({
      data: {
        provider: provider.name,
        amount: input.amount,
        description: input.description,
        customerName: input.customerName,
        customerEmail: input.customerEmail,
        customerPhone: input.customerPhone,
        acceptPartial: input.acceptPartial,
        notifySms: input.notifySms,
        notifyEmail: input.notifyEmail,
        expiresAt: input.expiresAt,
        notes: input.notes,
        createdById: actor.userId,
        createdByName: actor.name,
      },
    });

    let state: ProviderLinkState;
    try {
      state = await provider.create({
        amount: input.amount,
        description: input.description,
        referenceId: link.id,
        customer: { name: input.customerName, email: input.customerEmail, contact: input.customerPhone },
        expiresAt: input.expiresAt,
        acceptPartial: input.acceptPartial,
        notify: { sms: input.notifySms, email: input.notifyEmail },
        notes: { linkId: link.id, createdBy: actor.name.slice(0, 200) },
      });
    } catch (e: any) {
      await this.prisma.paymentLink.delete({ where: { id: link.id } }).catch(() => null);
      throw new BadRequestException(`Razorpay did not create the link: ${e?.message || e}`);
    }

    const saved = await this.prisma.paymentLink.update({
      where: { id: link.id },
      data: { providerLinkId: state.id, shortUrl: state.shortUrl, lastSyncedAt: new Date() },
    });
    await this.event(link.id, 'created', 'staff', actor, {
      amount: input.amount,
      provider: provider.name,
      sentBy: [input.notifySms && 'sms', input.notifyEmail && 'email'].filter(Boolean),
    });
    await this.audit(actor, 'payment_link.create', { linkId: link.id, amount: formatPaise(input.amount), provider: provider.name });
    return this.toDto(saved);
  }

  async cancel(user: AuthenticatedUser, id: string) {
    const link = await this.find(id);
    if (!isOpen(link.status)) throw new BadRequestException(`This link is already ${this.statusWords(link.status)}.`);
    const actor = await this.actor(user);
    let state: ProviderLinkState | null = null;
    if (link.providerLinkId) {
      try {
        state = await this.providers[link.provider as ProviderName].cancel(link.providerLinkId);
      } catch (e: any) {
        // Razorpay refuses to cancel a link that was just paid: read it again so the page shows the truth.
        await this.refresh(id).catch(() => null);
        throw new BadRequestException(`Razorpay did not cancel the link: ${e?.message || e}`);
      }
    }
    const updated = await this.apply(link, { status: state?.status ?? 'CANCELLED', amountPaid: state?.amountPaid ?? link.amountPaid, payment: state?.payment ?? null }, 'staff', actor);
    await this.audit(actor, 'payment_link.cancel', { linkId: id, amount: formatPaise(link.amount) });
    return this.toDto(updated);
  }

  async resend(user: AuthenticatedUser, id: string, via: unknown) {
    if (via !== 'sms' && via !== 'email') throw new BadRequestException('Choose SMS or email.');
    const link = await this.find(id);
    if (!isOpen(link.status)) throw new BadRequestException('Only open links can be sent again.');
    if (via === 'sms' && !link.customerPhone) throw new BadRequestException('This link has no phone number to send an SMS to.');
    if (via === 'email' && !link.customerEmail) throw new BadRequestException('This link has no email address.');
    const actor = await this.actor(user);
    if (link.providerLinkId) {
      try {
        await this.providers[link.provider as ProviderName].notify(link.providerLinkId, via);
      } catch (e: any) {
        throw new BadRequestException(`Razorpay did not send it: ${e?.message || e}`);
      }
    }
    await this.event(id, via === 'sms' ? 'resent_sms' : 'resent_email', 'staff', actor, { to: via === 'sms' ? link.customerPhone : link.customerEmail, testMode: link.provider === 'mock' });
    await this.audit(actor, 'payment_link.resend', { linkId: id, via });
    return { ok: true, via, testMode: link.provider === 'mock' };
  }

  /** Reads the link's current state from Razorpay. Works without webhooks, e.g. on localhost. */
  async refresh(id: string, source: EventSource = 'sync') {
    const link = await this.find(id);
    if (link.provider === 'mock' || !link.providerLinkId) {
      return this.toDto(await this.expireTestLinkIfDue(link));
    }
    let state: ProviderLinkState | null;
    try {
      state = await this.providers.razorpay.fetch(link.providerLinkId);
    } catch (e: any) {
      throw new ServiceUnavailableException(`Could not read the link from Razorpay: ${e?.message || e}`);
    }
    return this.toDto(state ? await this.apply(link, state, source) : link);
  }

  /** Test mode only: behaves as if the customer paid (all of it, or part when part payments are allowed). */
  async mockPay(user: AuthenticatedUser, id: string, amountRupees?: unknown) {
    const link = await this.find(id);
    if (link.provider !== 'mock') throw new BadRequestException('Only test-mode links can be marked as paid here.');
    if (!isOpen(link.status)) throw new BadRequestException(`This link is ${this.statusWords(link.status)}.`);
    const remaining = link.amount - link.amountPaid;
    let pay = remaining;
    if (amountRupees !== undefined && amountRupees !== null && amountRupees !== '') {
      pay = rupeesToPaise(amountRupees);
      if (!Number.isFinite(pay) || pay <= 0 || pay > remaining) throw new BadRequestException(`Enter an amount up to ${formatPaise(remaining)}.`);
      if (pay < remaining && !link.acceptPartial) throw new BadRequestException('This link does not allow part payments.');
    }
    const actor = await this.actor(user);
    const amountPaid = link.amountPaid + pay;
    const updated = await this.apply(
      link,
      { status: amountPaid >= link.amount ? 'PAID' : 'PARTIALLY_PAID', amountPaid, payment: { id: `pay_test_${Date.now().toString(36)}`, method: 'upi' } },
      'mock',
      actor,
    );
    await this.audit(actor, 'payment_link.test_payment', { linkId: id, amount: formatPaise(pay) });
    return this.toDto(updated);
  }

  // ---------------------------------------------------------------- webhook + sync

  /**
   * Razorpay webhook body (already signature-checked). Answers normally for every event, including ones we do not
   * handle: Razorpay disables a webhook that keeps failing, and payment links also fire payment.captured and
   * order.paid events for orders this app never created.
   */
  async handleWebhook(body: any, eventId?: string) {
    const event = typeof body?.event === 'string' ? body.event : '';
    if (!WEBHOOK_EVENTS.includes(event)) return { ok: true, ignored: event || 'no event' };
    const entity = body?.payload?.payment_link?.entity;
    if (!entity?.id) return { ok: true, ignored: 'no payment_link entity' };

    const ref = typeof entity.reference_id === 'string' ? entity.reference_id : '';
    const link = await this.prisma.paymentLink.findFirst({
      where: { OR: [{ providerLinkId: String(entity.id) }, ...(ref ? [{ id: ref }] : [])] },
    });
    if (!link) {
      this.logger.warn(`Webhook ${event} for an unknown link ${entity.id}`);
      return { ok: true, ignored: 'unknown link' };
    }

    const state = fromRazorpayEntity(entity);
    const pay = body?.payload?.payment?.entity;
    if (pay?.id && (!pay.status || pay.status === 'captured')) state.payment = { id: String(pay.id), method: pay.method ? String(pay.method) : null };
    await this.apply(link, state, 'webhook', undefined, { event, eventId: eventId || null });
    return { ok: true };
  }

  /** Scheduled: catch payments and expiries whose webhook never arrived. Also expires test links. */
  async syncOpen() {
    if (this.syncBusy) return { skipped: true };
    this.syncBusy = true;
    try {
      const now = new Date();
      const dueTest = await this.prisma.paymentLink.findMany({ where: { provider: 'mock', status: { in: OPEN_STATUSES }, expiresAt: { lt: now } } });
      for (const l of dueTest) await this.expireTestLinkIfDue(l);

      const keys = this.settings().keysConfigured;
      const open = keys
        ? await this.prisma.paymentLink.findMany({
            where: {
              provider: 'razorpay',
              status: { in: OPEN_STATUSES },
              providerLinkId: { not: null },
              OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lt: new Date(now.getTime() - SYNC_STALE_MS) } }],
            },
            orderBy: { lastSyncedAt: { sort: 'asc', nulls: 'first' } },
            take: SYNC_BATCH,
          })
        : [];
      let changed = 0;
      for (const l of open) {
        try {
          const state = await this.providers.razorpay.fetch(l.providerLinkId!);
          const after = state ? await this.apply(l, state, 'sync') : l;
          if (after.status !== l.status || after.amountPaid !== l.amountPaid) changed++;
        } catch (e: any) {
          this.logger.warn(`Could not sync payment link ${l.id}: ${e?.message || e}`);
          if (e instanceof RazorpayError && /not set/.test(e.message)) break;
          // to the back of the queue, so one broken link never holds up the others
          await this.prisma.paymentLink.update({ where: { id: l.id }, data: { lastSyncedAt: new Date() } }).catch(() => null);
        }
      }
      if (open.length || dueTest.length) {
        this.logger.log(`Payment links synced: ${open.length} checked, ${changed} changed, ${dueTest.length} test links expired`);
      }
      return { checked: open.length, changed, testExpired: dueTest.length };
    } finally {
      this.syncBusy = false;
    }
  }

  // ---------------------------------------------------------------- internals

  /** Moves a link to what the provider reported, never backwards (see nextState), and records what changed. */
  private async apply(
    link: PaymentLink,
    state: Pick<ProviderLinkState, 'status' | 'amountPaid' | 'payment'> & { shortUrl?: string | null },
    source: EventSource,
    actor?: Actor,
    detail?: Record<string, unknown>,
  ) {
    // Read again inside the write so two webhooks (or a webhook and the sync) racing on one link both see the latest.
    return this.prisma.$transaction(async tx => {
      const current = (await tx.paymentLink.findUnique({ where: { id: link.id } })) ?? link;
      const next = nextState(current, { status: state.status, amountPaid: state.amountPaid });
      const now = new Date();
      const updated = await tx.paymentLink.update({
        where: { id: link.id },
        data: {
          status: next.status,
          amountPaid: next.amountPaid,
          lastSyncedAt: now,
          ...(state.shortUrl && !current.shortUrl ? { shortUrl: state.shortUrl } : {}),
          ...(state.payment && (next.amountChanged || !current.paymentId) ? { paymentId: state.payment.id, paymentMethod: state.payment.method } : {}),
          ...(next.statusChanged && next.status === 'PAID' ? { paidAt: now } : {}),
          ...(next.statusChanged && next.status === 'CANCELLED' ? { cancelledAt: now } : {}),
        },
      });
      if (next.statusChanged || next.amountChanged) {
        await tx.paymentLinkEvent.create({
          data: {
            linkId: link.id,
            type: next.status.toLowerCase(),
            source,
            byUserId: actor?.userId ?? null,
            byName: actor?.name ?? null,
            detail: {
              from: current.status,
              amountPaid: next.amountPaid,
              ...(state.payment ? { paymentId: state.payment.id, method: state.payment.method } : {}),
              ...(detail ?? {}),
            } as Prisma.InputJsonValue,
          },
        });
        if (next.statusChanged) this.logger.log(`Payment link ${link.id}: ${current.status} -> ${next.status} (${source})`);
      }
      return updated;
    });
  }

  private async expireTestLinkIfDue(link: PaymentLink) {
    if (link.provider !== 'mock' || !isOpen(link.status) || !link.expiresAt || link.expiresAt > new Date()) return link;
    return this.apply(link, { status: 'EXPIRED', amountPaid: link.amountPaid, payment: null }, 'sync');
  }

  private async find(id: string) {
    const link = await this.prisma.paymentLink.findUnique({ where: { id } });
    if (!link) throw new NotFoundException('Payment link not found');
    return link;
  }

  private async actor(user: AuthenticatedUser): Promise<Actor> {
    const u = await this.prisma.user.findUnique({ where: { id: user.userId }, select: { name: true, email: true } });
    return { userId: user.userId, role: user.role, name: u?.name || u?.email || 'Team member' };
  }

  private async event(linkId: string, type: string, source: EventSource, actor: Actor | undefined, detail?: Record<string, unknown>) {
    await this.prisma.paymentLinkEvent.create({
      data: { linkId, type, source, byUserId: actor?.userId ?? null, byName: actor?.name ?? null, detail: (detail ?? undefined) as Prisma.InputJsonValue | undefined },
    });
  }

  /** The app-wide audit log (append-only). Never blocks the action itself. */
  private async audit(actor: Actor, action: string, metadata: Record<string, unknown>) {
    await this.prisma.auditLogEntry
      .create({ data: { actorId: actor.userId, actorRole: actor.role, action, metadataJson: metadata as Prisma.InputJsonValue } })
      .catch(() => null);
  }

  private statusWords(s: LinkStatus) {
    return s.toLowerCase().replace('_', ' ');
  }

  private toDto(l: PaymentLink) {
    return {
      id: l.id,
      provider: l.provider,
      testMode: l.provider === 'mock',
      providerLinkId: l.providerLinkId,
      shortUrl: l.shortUrl,
      status: l.status,
      amount: l.amount,
      amountPaid: l.amountPaid,
      currency: l.currency,
      description: l.description,
      customerName: l.customerName,
      customerEmail: l.customerEmail,
      customerPhone: l.customerPhone,
      acceptPartial: l.acceptPartial,
      notifySms: l.notifySms,
      notifyEmail: l.notifyEmail,
      expiresAt: l.expiresAt,
      notes: l.notes,
      paymentId: l.paymentId,
      paymentMethod: l.paymentMethod,
      paidAt: l.paidAt,
      cancelledAt: l.cancelledAt,
      lastSyncedAt: l.lastSyncedAt,
      createdById: l.createdById,
      createdByName: l.createdByName,
      createdAt: l.createdAt,
      updatedAt: l.updatedAt,
    };
  }
}
