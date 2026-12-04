import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnquiryCategory, LeadStatus, MessageDirection, MessageStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsappIntegrationService } from '../whatsapp-integration/whatsapp-integration.service';
import { mergeTags } from '../reply-rules/reply-rules.logic';
import {
  BotConfigView,
  BotSessionData,
  BotState,
  buildWelcomeMenuMessage,
  DEFAULT_BOT_CONFIG,
  EnquiryCategoryValue,
  extractInboundInput,
  InboundExtracted,
  LeadUpsertInstruction,
  mergeFlowConfig,
  OutboundBotMessage,
  stepConversation,
} from './bot-flow.logic';

const LEAD_PREFIX_MAP: Record<EnquiryCategoryValue, string> = {
  BROADCASTING: 'FGSN-WA-BR',
  COURSES: 'FGSN-WA-CR',
  GENERAL: 'FGSN-WA-GE',
};

@Injectable()
export class BotEngineService {
  private readonly logger = new Logger(BotEngineService.name);

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private whatsapp: WhatsappIntegrationService,
  ) {}

  async getConfig(): Promise<BotConfigView> {
    const envCourseUrl = this.config.get<string>('FGSN_COURSE_URL') || '';
    const envMasterClassUrl = this.config.get<string>('FGSN_MASTERCLASS_URL') || '';
    const envTz = this.config.get<string>('SUPPORT_TIMEZONE') || DEFAULT_BOT_CONFIG.supportTimezone;
    const envStart = this.config.get<string>('SUPPORT_START_TIME') || DEFAULT_BOT_CONFIG.supportStartTime;
    const envEnd = this.config.get<string>('SUPPORT_END_TIME') || DEFAULT_BOT_CONFIG.supportEndTime;
    const envDaysRaw = this.config.get<string>('SUPPORT_WORKING_DAYS');
    const envDays = envDaysRaw
      ? envDaysRaw
          .split(',')
          .map(s => Number(s.trim()))
          .filter(n => Number.isInteger(n) && n >= 0 && n <= 6)
      : DEFAULT_BOT_CONFIG.supportWorkingDays;

    try {
      const row = await this.prisma.whatsappAutomationConfig.findUnique({ where: { id: 'default' } });
      if (row) {
        return {
          botEnabled: row.botEnabled,
          courseUrl: row.courseUrl || envCourseUrl,
          masterClassUrl: row.masterClassUrl || envMasterClassUrl,
          broadcastingDept: row.broadcastingDept || DEFAULT_BOT_CONFIG.broadcastingDept,
          coursesDept: row.coursesDept || DEFAULT_BOT_CONFIG.coursesDept,
          generalDept: row.generalDept || DEFAULT_BOT_CONFIG.generalDept,
          supportTimezone: row.supportTimezone || envTz,
          supportStartTime: row.supportStartTime || envStart,
          supportEndTime: row.supportEndTime || envEnd,
          supportWorkingDays: row.supportWorkingDays?.length ? row.supportWorkingDays : envDays,
          flowConfig: mergeFlowConfig((row.flowConfigJson as any) ?? undefined),
        };
      }
    } catch {
      // Fallback cleanly to env/default if table not yet migrated
    }

    return {
      ...DEFAULT_BOT_CONFIG,
      courseUrl: envCourseUrl,
      masterClassUrl: envMasterClassUrl,
      supportTimezone: envTz,
      supportStartTime: envStart,
      supportEndTime: envEnd,
      supportWorkingDays: envDays,
      flowConfig: mergeFlowConfig(undefined),
    };
  }

  /**
   * Processes an inbound WhatsApp message from Meta webhook.
   * Safe against partial errors and never throws out to WebhooksService.
   */
  async handleInbound(args: {
    message: any;
    contactId: string;
    phone: string;
    conversationId: string;
    simulateOnly?: boolean;
  }): Promise<{
    handled: boolean;
    eventLabel: string;
    stateAfter: BotState;
    outbound: OutboundBotMessage[];
    leadCode?: string;
  }> {
    const now = new Date();
    const botConfig = await this.getConfig();

    const [conversation, contact] = await Promise.all([
      this.prisma.conversation.findUnique({ where: { id: args.conversationId } }),
      this.prisma.contact.findUnique({ where: { id: args.contactId } }),
    ]);

    if (!conversation || !contact) {
      return { handled: false, eventLabel: 'MISSING_CONTEXT', stateAfter: 'IDLE', outbound: [] };
    }

    const currentState = (conversation.botState || 'IDLE') as BotState;
    const currentCategory = (conversation.botCategory || null) as EnquiryCategoryValue | null;
    const currentData = (conversation.botDataJson || {}) as BotSessionData;
    const inbound = extractInboundInput(args.message);

    // If the user sends an interactive button/list reply from an older main menu while IDLE/COMPLETED,
    // allow direct menu matching by running from MAIN_MENU.
    const effectiveState: BotState =
      (currentState === 'IDLE' || currentState === 'COMPLETED') && inbound.interactiveId?.startsWith('MENU_')
        ? 'MAIN_MENU'
        : currentState;

    const transition = stepConversation({
      currentState: effectiveState,
      currentCategory,
      currentData,
      botPaused: !!conversation.botPaused,
      lastCustomerMsgAt: conversation.lastCustomerMsgAt ?? null,
      phone: args.phone,
      contactName: contact.displayName && !contact.displayName.startsWith('+') ? contact.displayName : undefined,
      inbound,
      config: botConfig,
      now,
    });

    let createdLead: { id: string; leadCode: string } | null = null;
    if (transition.upsertLead) {
      try {
        createdLead = await this.upsertLead({
          contactId: contact.id,
          conversationId: conversation.id,
          phone: args.phone,
          existingLeadId: transition.upsertLead.data.leadId || currentData.leadId,
          instruction: transition.upsertLead,
        });
      } catch (e: any) {
        this.logger.error(`Failed to upsert WhatsApp lead for +${args.phone}: ${e?.message ?? e}`);
        await this.writeLog({
          conversationId: conversation.id,
          phone: args.phone,
          eventType: 'LEAD_UPSERT_ERROR',
          stateBefore: currentState,
          stateAfter: transition.nextState,
          metaMessageId: args.message?.id,
          errorMessage: e?.message ?? String(e),
        });
      }
    }

    const nextData: BotSessionData = {
      ...transition.nextData,
      ...(createdLead ? { leadId: createdLead.id, leadCode: createdLead.leadCode } : {}),
    };

    // If resetting to MAIN_MENU or IDLE, clear any previous leadId so next enquiry creates a fresh lead
    if (transition.nextState === 'MAIN_MENU' || transition.nextState === 'IDLE') {
      delete nextData.leadId;
      delete nextData.leadCode;
    }

    // Update Conversation state
    const convUpdate: any = {
      botState: transition.nextState,
      botCategory: transition.nextCategory,
      botDataJson: nextData as any,
      lastCustomerMsgAt: now,
      activeLeadId: createdLead?.id ?? (transition.nextState === 'MAIN_MENU' ? null : conversation.activeLeadId),
    };
    if (typeof transition.botPaused === 'boolean') convUpdate.botPaused = transition.botPaused;
    if (typeof transition.humanHandover === 'boolean') convUpdate.humanHandover = transition.humanHandover;
    if (transition.handoverDepartment !== undefined) convUpdate.handoverDepartment = transition.handoverDepartment;
    if (transition.humanHandover) convUpdate.handoverRequestedAt = now;
    if (transition.outboundMessages.length > 0) convUpdate.lastBotMsgAt = now;

    await this.prisma.conversation.update({
      where: { id: conversation.id },
      data: convUpdate,
    });

    // Update Contact tags, displayName, and attributes (if handover requested)
    if (
      (transition.contactTagsToAdd && transition.contactTagsToAdd.length > 0) ||
      transition.contactDisplayName ||
      transition.humanHandover
    ) {
      const mergedTags = transition.contactTagsToAdd?.length
        ? mergeTags(contact.tags, transition.contactTagsToAdd)
        : contact.tags;
      const shouldUpdateName =
        transition.contactDisplayName &&
        (!contact.displayName || contact.displayName.startsWith('+'));
      const existingAttrs = (contact.attributes as any) || {};
      await this.prisma.contact.update({
        where: { id: contact.id },
        data: {
          tags: mergedTags,
          ...(shouldUpdateName ? { displayName: transition.contactDisplayName } : {}),
          ...(transition.humanHandover
            ? { attributes: { ...existingAttrs, status: 'OPEN', department: transition.handoverDepartment } }
            : {}),
        },
      });
    }

    // Enrich confirmation message with generated reference ID if available
    const outboundToSend = transition.outboundMessages.map((msg, idx) => {
      if (
        createdLead?.leadCode &&
        idx === transition.outboundMessages.length - 1 &&
        transition.nextState === 'COMPLETED' &&
        msg.kind === 'buttons'
      ) {
        return {
          ...msg,
          bodyText: `${msg.bodyText}\n\nReference ID: *${createdLead.leadCode}*`,
        };
      }
      return msg;
    });

    // Send & persist each outbound bot message
    for (const msg of outboundToSend) {
      await this.dispatchBotMessage({
        phone: args.phone,
        conversationId: conversation.id,
        message: msg,
        simulateOnly: !!args.simulateOnly,
        eventLabel: transition.eventLabel,
      });
    }

    await this.writeLog({
      conversationId: conversation.id,
      phone: args.phone,
      eventType: transition.eventLabel,
      stateBefore: currentState,
      stateAfter: transition.nextState,
      metaMessageId: args.message?.id,
      detailsJson: {
        category: transition.nextCategory,
        leadCode: createdLead?.leadCode,
        outboundCount: outboundToSend.length,
        simulated: !!args.simulateOnly,
      },
    });

    return {
      handled: true,
      eventLabel: transition.eventLabel,
      stateAfter: transition.nextState,
      outbound: outboundToSend,
      leadCode: createdLead?.leadCode,
    };
  }

  /**
   * Simulates an inbound customer message against the real conversation engine without calling Meta Cloud API.
   * Useful for testing every FGSN flow inside the Admin Dashboard.
   */
  async simulateInbound(args: {
    phone: string;
    text?: string;
    interactiveId?: string;
    interactiveTitle?: string;
    reset?: boolean;
  }) {
    const cleanPhone = String(args.phone || '').replace(/[^0-9]/g, '');
    const phone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone || '919999900001';

    let contact = await this.prisma.contact.findFirst({
      where: { OR: [{ phone }, { phone: `+${phone}` }] },
    });
    if (!contact) {
      contact = await this.prisma.contact.create({
        data: {
          phone,
          displayName: `Test User +${phone}`,
          optedIn: true,
          optedInAt: new Date(),
          tags: ['WhatsApp Inbound', 'Bot Simulator'],
        },
      });
    }

    const convId = `conv_${phone}`;
    let conv = await this.prisma.conversation.findFirst({
      where: { OR: [{ id: convId }, { contactId: contact.id }] },
    });
    if (!conv) {
      conv = await this.prisma.conversation.create({
        data: {
          id: convId,
          contactId: contact.id,
          windowExpiresAt: new Date(Date.now() + 24 * 3600 * 1000),
        },
      });
    }

    if (args.reset) {
      await this.prisma.conversation.update({
        where: { id: conv.id },
        data: {
          botState: 'IDLE',
          botCategory: null,
          botDataJson: {},
          botPaused: false,
          humanHandover: false,
          handoverDepartment: null,
          activeLeadId: null,
        },
      });
      return {
        reset: true,
        conversationId: conv.id,
        stateAfter: 'IDLE' as BotState,
        outbound: [] as OutboundBotMessage[],
        leadCode: undefined as string | undefined,
      };
    }

    const displayInput = args.interactiveTitle || args.text || 'Hi';
    const syntheticMessage: any = args.interactiveId
      ? {
          id: `sim_in_${Date.now()}`,
          from: phone,
          type: 'interactive',
          interactive: {
            type: args.interactiveId.startsWith('COURSE_OPT_') || args.interactiveId.startsWith('CMD_') || args.interactiveId.startsWith('EXP_')
              ? 'button_reply'
              : 'list_reply',
            ...(args.interactiveId.startsWith('COURSE_OPT_') || args.interactiveId.startsWith('CMD_') || args.interactiveId.startsWith('EXP_')
              ? { button_reply: { id: args.interactiveId, title: displayInput } }
              : { list_reply: { id: args.interactiveId, title: displayInput } }),
          },
        }
      : {
          id: `sim_in_${Date.now()}`,
          from: phone,
          type: 'text',
          text: { body: displayInput },
        };

    await this.prisma.message.create({
      data: {
        conversationId: conv.id,
        direction: MessageDirection.INBOUND,
        status: MessageStatus.DELIVERED,
        metaMessageId: syntheticMessage.id,
        payloadJson: { body: displayInput, authorName: contact.displayName || `+${phone}`, simulated: true },
      },
    });

    const result = await this.handleInbound({
      message: syntheticMessage,
      contactId: contact.id,
      phone,
      conversationId: conv.id,
      simulateOnly: true,
    });

    return {
      conversationId: conv.id,
      ...result,
    };
  }

  /**
   * Manually initiates (or restarts) the FGSN Welcome & Main Menu bot flow for an existing conversation,
   * e.g., for a customer who messaged before the bot was enabled while their 24-hour window is still open.
   */
  async startBotFlowForConversation(conversationId: string, actorName = 'FGSN Team') {
    let conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { contact: true },
    });
    if (!conv && conversationId.startsWith('conv_')) {
      const phone = conversationId.replace('conv_', '').replace(/[^0-9]/g, '');
      if (phone) {
        const contact = await this.prisma.contact.findFirst({
          where: { OR: [{ phone }, { phone: `+${phone}` }] },
          include: { conversations: true },
        });
        if (contact?.conversations?.[0]) {
          conv = await this.prisma.conversation.findUnique({
            where: { id: contact.conversations[0].id },
            include: { contact: true },
          });
        }
      }
    }
    if (!conv || !conv.contact) {
      throw new NotFoundException('Conversation not found.');
    }

    const lastInbound = await this.prisma.message.findFirst({
      where: { conversationId: conv.id, direction: MessageDirection.INBOUND },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const windowMs = conv.windowExpiresAt ? conv.windowExpiresAt.getTime() : 0;
    const inboundWindowMs = lastInbound ? lastInbound.createdAt.getTime() + 24 * 3600 * 1000 : 0;
    const effectiveExpiry = Math.max(windowMs, inboundWindowMs);

    if (effectiveExpiry <= Date.now()) {
      throw new BadRequestException(
        'The 24-hour customer care window has expired for this chat. Send an approved WhatsApp template first; once the customer replies, you can trigger the automated bot menu.',
      );
    }

    const botConfig = await this.getConfig();
    const welcomeMsg = buildWelcomeMenuMessage(false, botConfig);
    const dispatchRes = await this.dispatchBotMessage({
      phone: conv.contact.phone,
      conversationId: conv.id,
      message: welcomeMsg,
      simulateOnly: false,
      eventLabel: 'BOT_INITIATED_BY_STAFF',
    });

    if (!dispatchRes.success) {
      throw new BadRequestException(dispatchRes.error || 'Meta refused the message. Check the chat logs.');
    }

    const now = new Date();
    await this.prisma.conversation.update({
      where: { id: conv.id },
      data: {
        botState: 'MAIN_MENU',
        botCategory: null,
        botDataJson: {},
        botPaused: false,
        humanHandover: false,
        handoverDepartment: null,
        activeLeadId: null,
        lastBotMsgAt: now,
        updatedAt: now,
      },
    });

    await this.writeLog({
      conversationId: conv.id,
      phone: conv.contact.phone,
      eventType: 'BOT_INITIATED_BY_STAFF',
      stateBefore: conv.botState,
      stateAfter: 'MAIN_MENU',
      detailsJson: { actorName },
    });

    return {
      success: true,
      conversationId: conv.id,
      botState: 'MAIN_MENU',
      messageId: dispatchRes.messageId,
    };
  }

  // -------------------------------------------------------------------------
  // Atomic Lead ID Generation & Upsert
  // -------------------------------------------------------------------------

  private async nextLeadCode(category: EnquiryCategoryValue): Promise<string> {
    const prefix = LEAD_PREFIX_MAP[category];
    const seq = await this.prisma.leadSequence.upsert({
      where: { prefix },
      create: { prefix, lastValue: 1 },
      update: { lastValue: { increment: 1 } },
    });
    return `${prefix}-${String(seq.lastValue).padStart(6, '0')}`;
  }

  private async upsertLead(args: {
    contactId: string;
    conversationId: string;
    phone: string;
    existingLeadId?: string;
    instruction: LeadUpsertInstruction;
  }): Promise<{ id: string; leadCode: string }> {
    const { instruction } = args;
    const d = instruction.data;
    const categoryEnum = EnquiryCategory[instruction.category];

    if (args.existingLeadId) {
      const existing = await this.prisma.whatsappLead.findUnique({ where: { id: args.existingLeadId } });
      if (existing) {
        const updated = await this.prisma.whatsappLead.update({
          where: { id: existing.id },
          data: {
            category: categoryEnum,
            department: instruction.department,
            humanHandover: instruction.humanHandover ?? existing.humanHandover,
            outsideSupportHours: instruction.outsideSupportHours ?? existing.outsideSupportHours,
            customerName: d.customerName ?? existing.customerName,
            email: d.email ?? existing.email,
            organization: d.organization ?? existing.organization,
            designation: d.designation ?? existing.designation,
            occupation: d.occupation ?? existing.occupation,
            preferredPhone: d.preferredPhone ?? existing.preferredPhone,
            eventType: d.eventType ?? existing.eventType,
            eventName: d.eventName ?? existing.eventName,
            location: d.location ?? existing.location,
            eventDate: d.eventDate ?? existing.eventDate,
            eventDays: d.eventDays ?? existing.eventDays,
            audienceSize: d.audienceSize ?? existing.audienceSize,
            servicesRequired: d.servicesRequired?.length ? d.servicesRequired : existing.servicesRequired,
            courseInterest: d.courseInterest ?? existing.courseInterest,
            courseAssistance: d.courseAssistance ?? existing.courseAssistance,
            areaOfInterest: d.areaOfInterest ?? existing.areaOfInterest,
            queryText: d.queryText ?? existing.queryText,
            rawDetailsJson: { ...((existing.rawDetailsJson as any) || {}), ...d },
          },
        });
        await this.prisma.whatsappLeadHistory.create({
          data: {
            leadId: updated.id,
            action: instruction.humanHandover ? 'HUMAN_HANDOVER_UPDATED' : 'LEAD_DETAILS_UPDATED',
            toStatus: updated.status,
            note: instruction.humanHandover
              ? `Escalated to ${instruction.department}`
              : 'Additional enquiry details captured via WhatsApp automation',
            byName: 'FGSN Automation Bot',
            byRole: 'SYSTEM',
          },
        });
        return { id: updated.id, leadCode: updated.leadCode };
      }
    }

    const leadCode = await this.nextLeadCode(instruction.category);
    const created = await this.prisma.whatsappLead.create({
      data: {
        leadCode,
        contactId: args.contactId,
        conversationId: args.conversationId,
        phone: args.phone,
        customerName: d.customerName || null,
        email: d.email || null,
        organization: d.organization || null,
        designation: d.designation || null,
        occupation: d.occupation || null,
        preferredPhone: d.preferredPhone || args.phone,
        category: categoryEnum,
        department: instruction.department,
        status: LeadStatus.NEW,
        humanHandover: !!instruction.humanHandover,
        outsideSupportHours: !!instruction.outsideSupportHours,
        eventType: d.eventType || null,
        eventName: d.eventName || null,
        location: d.location || null,
        eventDate: d.eventDate || null,
        eventDays: d.eventDays || null,
        audienceSize: d.audienceSize || null,
        servicesRequired: d.servicesRequired || [],
        courseInterest: d.courseInterest || null,
        courseAssistance: d.courseAssistance || null,
        areaOfInterest: d.areaOfInterest || null,
        queryText: d.queryText || null,
        rawDetailsJson: d as any,
        source: 'whatsapp',
      },
    });

    await this.prisma.whatsappLeadHistory.create({
      data: {
        leadId: created.id,
        action: 'LEAD_CREATED',
        toStatus: LeadStatus.NEW,
        note: `Created automatically via WhatsApp (${instruction.category} → ${instruction.department})`,
        byName: 'FGSN Automation Bot',
        byRole: 'SYSTEM',
      },
    });

    this.logger.log(`Created WhatsApp Lead ${leadCode} (${instruction.category}) for +${args.phone}`);
    return { id: created.id, leadCode: created.leadCode };
  }

  // -------------------------------------------------------------------------
  // Outbound Dispatch + Inbox Persistence
  // -------------------------------------------------------------------------

  private renderPlainFallback(msg: OutboundBotMessage): string {
    if (msg.kind === 'text') return msg.text;
    if (msg.kind === 'buttons') {
      const opts = msg.buttons.map((b, i) => `${i + 1}. ${b.title}`).join('\n');
      return `${msg.bodyText}\n\n${opts}`;
    }
    const rows = msg.rows
      .map((r, i) => `${i + 1}. ${r.title}${r.description ? ` — ${r.description}` : ''}`)
      .join('\n');
    return `${msg.bodyText}\n\n${rows}`;
  }

  private async dispatchBotMessage(args: {
    phone: string;
    conversationId: string;
    message: OutboundBotMessage;
    simulateOnly: boolean;
    eventLabel: string;
  }) {
    const { message } = args;
    const displayBody =
      message.kind === 'text'
        ? message.text
        : message.bodyText;

    const buttonsMeta =
      message.kind === 'buttons'
        ? message.buttons.map(b => ({ type: 'QUICK_REPLY', text: b.title, id: b.id }))
        : message.kind === 'list'
          ? message.rows.map(r => ({ type: 'LIST_ROW', text: r.title, description: r.description, id: r.id }))
          : undefined;

    let res: any = { success: true, messageId: `sim_out_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` };
    if (!args.simulateOnly) {
      if (message.kind === 'text') {
        res = await this.whatsapp.sendTextMessage({
          to: args.phone,
          text: message.text,
          previewUrl: message.previewUrl,
        });
      } else if (message.kind === 'buttons') {
        res = await this.whatsapp.sendInteractiveButtons({
          to: args.phone,
          bodyText: message.bodyText,
          headerText: message.headerText,
          footerText: message.footerText,
          buttons: message.buttons,
        });
        if (!res?.success) {
          this.logger.warn(`Interactive buttons failed for +${args.phone} (${res?.error}); falling back to plain text.`);
          res = await this.whatsapp.sendTextMessage({ to: args.phone, text: this.renderPlainFallback(message) });
        }
      } else {
        res = await this.whatsapp.sendInteractiveList({
          to: args.phone,
          bodyText: message.bodyText,
          headerText: message.headerText,
          footerText: message.footerText,
          buttonLabel: message.buttonLabel,
          sectionTitle: message.sectionTitle,
          rows: message.rows,
        });
        if (!res?.success) {
          this.logger.warn(`Interactive list failed for +${args.phone} (${res?.error}); falling back to plain text.`);
          res = await this.whatsapp.sendTextMessage({ to: args.phone, text: this.renderPlainFallback(message) });
        }
      }

      if (!res?.success) {
        await this.writeLog({
          conversationId: args.conversationId,
          phone: args.phone,
          eventType: 'OUTBOUND_SEND_FAILED',
          errorMessage: res?.error || 'Unknown Meta send error',
          detailsJson: { eventLabel: args.eventLabel, kind: message.kind },
        });
      }
    }

    await this.prisma.message.create({
      data: {
        conversationId: args.conversationId,
        direction: MessageDirection.OUTBOUND,
        status: res?.success ? MessageStatus.SENT : MessageStatus.FAILED,
        metaMessageId: res?.messageId ? String(res.messageId) : undefined,
        errorCode: res?.success ? undefined : String(res?.error || '').slice(0, 500),
        payloadJson: {
          body: displayBody,
          headerText: message.kind !== 'text' ? message.headerText : undefined,
          footerText: message.kind !== 'text' ? message.footerText : undefined,
          buttons: buttonsMeta,
          authorName: 'FGSN Auto-Reply Bot',
          authorRoleLabel: 'Auto-reply',
          automation: args.eventLabel,
          simulated: args.simulateOnly,
        },
      },
    });

    return {
      success: !!res?.success,
      error: res?.error as string | undefined,
      messageId: res?.messageId as string | undefined,
    };
  }

  private async writeLog(entry: {
    conversationId?: string;
    phone?: string;
    eventType: string;
    stateBefore?: string;
    stateAfter?: string;
    metaMessageId?: string;
    detailsJson?: any;
    errorMessage?: string;
  }) {
    try {
      await this.prisma.whatsappAutomationLog.create({
        data: {
          conversationId: entry.conversationId,
          phone: entry.phone,
          eventType: entry.eventType,
          stateBefore: entry.stateBefore,
          stateAfter: entry.stateAfter,
          metaMessageId: entry.metaMessageId,
          detailsJson: entry.detailsJson,
          errorMessage: entry.errorMessage,
        },
      });
    } catch {
      // Never break automation flow if log table insert fails
    }
  }
}
