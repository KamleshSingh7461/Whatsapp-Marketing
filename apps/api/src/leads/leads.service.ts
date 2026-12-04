import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EnquiryCategory, LeadStatus, MessageDirection, MessageStatus, Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { WhatsappIntegrationService } from '../whatsapp-integration/whatsapp-integration.service';
import { roleLabel, storedMediaOf } from '../inbox/message-view.logic';
import { mergeTags } from '../reply-rules/reply-rules.logic';
import { BotEngineService } from './bot-engine.service';
import { BotFlowConfig, DEFAULT_FLOW_CONFIG, mergeFlowConfig } from './bot-flow.logic';

export const LEAD_STATUS_VALUES: LeadStatus[] = [
  'NEW',
  'ASSIGNED',
  'CONTACTED',
  'IN_DISCUSSION',
  'FOLLOW_UP_REQUIRED',
  'CONVERTED',
  'CLOSED_NOT_INTERESTED',
  'UNRESPONSIVE',
];

@Injectable()
export class LeadsService {
  private readonly logger = new Logger(LeadsService.name);

  constructor(
    private prisma: PrismaService,
    private whatsapp: WhatsappIntegrationService,
    private botEngine: BotEngineService,
  ) {}

  private async resolveActor(user?: AuthenticatedUser) {
    if (!user?.userId) {
      return { id: null as string | null, name: 'FGSN Team', role: 'SYSTEM' };
    }
    const dbUser = await this.prisma.user
      .findUnique({
        where: { id: user.userId },
        select: { id: true, name: true, role: true, isSuperAdmin: true, department: true },
      })
      .catch(() => null);
    if (!dbUser) {
      return { id: user.userId, name: 'Team member', role: String(user.role || 'AGENT'), department: null as string | null };
    }
    return {
      id: dbUser.id,
      name: dbUser.name,
      role: roleLabel(dbUser.role, dbUser.isSuperAdmin) || String(dbUser.role),
      rawRole: dbUser.role,
      department: dbUser.department,
    };
  }

  async listLeads(
    query: {
      category?: string;
      status?: string;
      department?: string;
      assignedToId?: string;
      eventType?: string;
      search?: string;
      from?: string;
      to?: string;
      followUpPending?: string;
      humanHandover?: string;
      limit?: string;
      offset?: string;
    },
    user?: AuthenticatedUser,
  ) {
    const actor = await this.resolveActor(user);
    const where: any = {};

    // Support Agents with a specific department see leads in their department or directly assigned to them.
    if (user?.role === Role.AGENT && actor.department && actor.department !== 'ALL') {
      where.OR = [{ department: actor.department }, { assignedToId: user.userId }];
    }

    if (query.category && query.category !== 'ALL' && query.category in EnquiryCategory) {
      where.category = query.category as EnquiryCategory;
    }
    if (query.status && query.status !== 'ALL' && LEAD_STATUS_VALUES.includes(query.status as LeadStatus)) {
      where.status = query.status as LeadStatus;
    }
    if (query.department && query.department !== 'ALL') {
      where.department = query.department;
    }
    if (query.assignedToId && query.assignedToId !== 'ALL') {
      if (query.assignedToId === 'UNASSIGNED') where.assignedToId = null;
      else where.assignedToId = query.assignedToId;
    }
    if (query.eventType && query.eventType !== 'ALL') {
      where.eventType = query.eventType;
    }
    if (query.followUpPending === 'true') {
      where.OR = [
        ...(where.OR ? [{ AND: [{ OR: where.OR }] }] : []),
        { status: LeadStatus.FOLLOW_UP_REQUIRED },
        {
          followUpAt: { not: null },
          status: { notIn: [LeadStatus.CONVERTED, LeadStatus.CLOSED_NOT_INTERESTED] },
        },
      ];
      if (where.OR.length > 0 && actor.department && user?.role === Role.AGENT) {
        // Combine department scope with follow-up filter safely via AND
        delete where.OR;
        where.AND = [
          { OR: [{ department: actor.department }, { assignedToId: user.userId }] },
          {
            OR: [
              { status: LeadStatus.FOLLOW_UP_REQUIRED },
              {
                followUpAt: { not: null },
                status: { notIn: [LeadStatus.CONVERTED, LeadStatus.CLOSED_NOT_INTERESTED] },
              },
            ],
          },
        ];
      }
    }
    if (query.humanHandover === 'true') {
      where.humanHandover = true;
    }

    if (query.from || query.to) {
      where.createdAt = {};
      if (query.from) {
        const d = new Date(query.from);
        if (!Number.isNaN(d.getTime())) where.createdAt.gte = d;
      }
      if (query.to) {
        const d = new Date(query.to);
        if (!Number.isNaN(d.getTime())) {
          d.setHours(23, 59, 59, 999);
          where.createdAt.lte = d;
        }
      }
    }

    if (query.search && query.search.trim()) {
      const q = query.search.trim();
      const searchCond = {
        OR: [
          { leadCode: { contains: q, mode: 'insensitive' } },
          { customerName: { contains: q, mode: 'insensitive' } },
          { phone: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { eventName: { contains: q, mode: 'insensitive' } },
          { eventType: { contains: q, mode: 'insensitive' } },
          { organization: { contains: q, mode: 'insensitive' } },
          { queryText: { contains: q, mode: 'insensitive' } },
          { contact: { displayName: { contains: q, mode: 'insensitive' } } },
        ],
      };
      where.AND = [...(where.AND || []), searchCond];
    }

    const limit = Math.min(Math.max(Number(query.limit) || 200, 1), 500);
    const offset = Math.max(Number(query.offset) || 0, 0);

    // Base scope for summary KPIs (respects agent department visibility)
    const summaryWhere: any =
      user?.role === Role.AGENT && actor.department && actor.department !== 'ALL'
        ? { OR: [{ department: actor.department }, { assignedToId: user.userId }] }
        : {};

    const [items, totalFiltered, allForSummary] = await Promise.all([
      this.prisma.whatsappLead.findMany({
        where,
        include: {
          contact: { select: { id: true, phone: true, displayName: true, tags: true } },
          conversation: {
            select: {
              id: true,
              botState: true,
              botPaused: true,
              humanHandover: true,
              handoverDepartment: true,
              windowExpiresAt: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.prisma.whatsappLead.count({ where }),
      this.prisma.whatsappLead.findMany({
        where: summaryWhere,
        select: { category: true, status: true, followUpAt: true, humanHandover: true },
      }),
    ]);

    const summary = {
      total: allForSummary.length,
      newCount: 0,
      followUpsPending: 0,
      convertedCount: 0,
      humanHandoverCount: 0,
      byCategory: {
        BROADCASTING: 0,
        COURSES: 0,
        GENERAL: 0,
      },
    };

    for (const r of allForSummary) {
      summary.byCategory[r.category] = (summary.byCategory[r.category] || 0) + 1;
      if (r.status === LeadStatus.NEW) summary.newCount++;
      if (r.status === LeadStatus.CONVERTED) summary.convertedCount++;
      if (r.humanHandover) summary.humanHandoverCount++;
      if (
        r.status === LeadStatus.FOLLOW_UP_REQUIRED ||
        (r.followUpAt && r.status !== LeadStatus.CONVERTED && r.status !== LeadStatus.CLOSED_NOT_INTERESTED)
      ) {
        summary.followUpsPending++;
      }
    }

    return { items, total: totalFiltered, summary };
  }

  async getLeadDetail(id: string) {
    const lead = await this.prisma.whatsappLead.findUnique({
      where: { id },
      include: {
        contact: true,
        conversation: true,
        history: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!lead) throw new NotFoundException('WhatsApp enquiry lead not found.');

    const messages = await this.prisma.message.findMany({
      where: { conversationId: lead.conversationId },
      orderBy: { createdAt: 'asc' },
    });

    const formattedMessages = messages.map(m => {
      const p = (m.payloadJson as any) || {};
      return {
        id: m.id,
        conversationId: m.conversationId,
        direction: m.direction,
        status: m.status,
        errorCode: m.errorCode ?? undefined,
        content: p.body || p.text || '',
        buttons: p.buttons,
        headerText: p.headerText,
        footerText: p.footerText,
        authorName: p.authorName,
        authorRole: p.authorRoleLabel,
        isInternalNote: !!p.isInternalNote,
        ...storedMediaOf(p),
        timestamp: m.createdAt.toISOString(),
      };
    });

    return {
      lead,
      messages: formattedMessages,
    };
  }

  async updateLead(
    id: string,
    body: {
      status?: LeadStatus;
      department?: string;
      assignedToId?: string | null;
      followUpAt?: string | null;
      internalNotes?: string;
      customerName?: string;
      email?: string;
      organization?: string;
      designation?: string;
      occupation?: string;
      preferredPhone?: string;
      eventType?: string;
      eventName?: string;
      location?: string;
      eventDate?: string;
      eventDays?: string;
      audienceSize?: string;
      servicesRequired?: string[];
      courseInterest?: string;
      courseAssistance?: string;
      areaOfInterest?: string;
      queryText?: string;
    },
    user?: AuthenticatedUser,
  ) {
    const existing = await this.prisma.whatsappLead.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('WhatsApp enquiry lead not found.');

    const actor = await this.resolveActor(user);
    const data: any = {};
    const historyNotes: string[] = [];

    let nextStatus: LeadStatus | undefined;
    if (body.status !== undefined) {
      if (!LEAD_STATUS_VALUES.includes(body.status)) {
        throw new BadRequestException('Invalid lead status.');
      }
      nextStatus = body.status;
    }

    if (body.assignedToId !== undefined) {
      if (body.assignedToId === null || body.assignedToId === '') {
        data.assignedToId = null;
        data.assignedToName = null;
        data.assignedAt = null;
        if (existing.assignedToName) historyNotes.push(`Unassigned from ${existing.assignedToName}`);
      } else {
        const assignee = await this.prisma.user.findUnique({
          where: { id: body.assignedToId },
          select: { id: true, name: true },
        });
        if (!assignee) throw new BadRequestException('Selected employee was not found.');
        data.assignedToId = assignee.id;
        data.assignedToName = assignee.name;
        data.assignedAt = new Date();
        if (existing.assignedToId !== assignee.id) {
          historyNotes.push(`Assigned to ${assignee.name}`);
        }
        if (!nextStatus && existing.status === LeadStatus.NEW) {
          nextStatus = LeadStatus.ASSIGNED;
        }
        // Keep Inbox assignedAgent in sync
        const contact = await this.prisma.contact.findUnique({ where: { id: existing.contactId } });
        if (contact) {
          const attrs = (contact.attributes as any) || {};
          await this.prisma.contact.update({
            where: { id: contact.id },
            data: { attributes: { ...attrs, assignedAgent: assignee.name } },
          });
        }
      }
    }

    if (body.department !== undefined && body.department.trim()) {
      const dept = body.department.trim();
      if (dept !== existing.department) {
        data.department = dept;
        historyNotes.push(`Department changed from ${existing.department} to ${dept}`);
      }
    }

    if (nextStatus !== undefined) {
      data.status = nextStatus;
      if (
        !existing.firstResponseAt &&
        nextStatus !== LeadStatus.NEW &&
        nextStatus !== LeadStatus.ASSIGNED
      ) {
        data.firstResponseAt = new Date();
      }
      if (nextStatus !== existing.status) {
        historyNotes.push(`Status changed from ${existing.status} to ${nextStatus}`);
      }
    }

    if (body.followUpAt !== undefined) {
      if (body.followUpAt === null || body.followUpAt === '') {
        data.followUpAt = null;
        if (existing.followUpAt) historyNotes.push('Cleared follow-up schedule');
      } else {
        const dt = new Date(body.followUpAt);
        if (Number.isNaN(dt.getTime())) throw new BadRequestException('Invalid follow-up date.');
        data.followUpAt = dt;
        historyNotes.push(`Follow-up scheduled for ${dt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
      }
    }

    if (body.internalNotes !== undefined && body.internalNotes !== existing.internalNotes) {
      data.internalNotes = body.internalNotes;
      historyNotes.push('Updated internal notes');
    }

    const editableTextFields = [
      'customerName',
      'email',
      'organization',
      'designation',
      'occupation',
      'preferredPhone',
      'eventType',
      'eventName',
      'location',
      'eventDate',
      'eventDays',
      'audienceSize',
      'courseInterest',
      'courseAssistance',
      'areaOfInterest',
      'queryText',
    ] as const;

    for (const k of editableTextFields) {
      if (body[k] !== undefined) data[k] = body[k];
    }
    if (Array.isArray(body.servicesRequired)) {
      data.servicesRequired = body.servicesRequired;
    }

    const updated = await this.prisma.whatsappLead.update({
      where: { id },
      data,
      include: {
        contact: { select: { id: true, phone: true, displayName: true, tags: true } },
        conversation: true,
      },
    });

    if (historyNotes.length > 0) {
      await this.prisma.whatsappLeadHistory.create({
        data: {
          leadId: id,
          action: nextStatus && nextStatus !== existing.status ? 'STATUS_UPDATED' : 'LEAD_UPDATED',
          fromStatus: existing.status,
          toStatus: updated.status,
          assignedToName: updated.assignedToName,
          note: historyNotes.join(' · '),
          byUserId: actor.id,
          byName: actor.name,
          byRole: actor.role,
        },
      });
    }

    return updated;
  }

  async assignLead(
    body: { leadId: string; userId?: string | null; department?: string },
    user?: AuthenticatedUser,
  ) {
    if (!body?.leadId) throw new BadRequestException('leadId is required.');
    return this.updateLead(
      body.leadId,
      {
        assignedToId: body.userId ?? null,
        department: body.department,
      },
      user,
    );
  }

  async replyToLead(leadId: string, rawText: string, user?: AuthenticatedUser) {
    const text = String(rawText ?? '').trim();
    if (!text) throw new BadRequestException('Reply message cannot be empty.');
    if (text.length > 4000) throw new BadRequestException('Reply message is too long for WhatsApp.');

    const lead = await this.prisma.whatsappLead.findUnique({
      where: { id: leadId },
      include: { contact: true, conversation: true },
    });
    if (!lead) throw new NotFoundException('Lead not found.');

    const actor = await this.resolveActor(user);
    const sendRes: any = await this.whatsapp.sendTextMessage({ to: lead.phone, text });

    const msg = await this.prisma.message.create({
      data: {
        conversationId: lead.conversationId,
        direction: MessageDirection.OUTBOUND,
        status: sendRes?.success ? MessageStatus.SENT : MessageStatus.FAILED,
        metaMessageId: sendRes?.messageId ? String(sendRes.messageId) : undefined,
        errorCode: sendRes?.success ? undefined : String(sendRes?.error || '').slice(0, 500),
        payloadJson: {
          body: text,
          authorName: actor.name,
          authorId: actor.id,
          authorRoleLabel: actor.role,
          leadCode: lead.leadCode,
        },
      },
    });

    // Pause bot when a human replies directly so automated flows don't clash
    await this.prisma.conversation.update({
      where: { id: lead.conversationId },
      data: {
        botPaused: true,
        updatedAt: new Date(),
      },
    });

    const leadUpdate: any = {};
    if (!lead.firstResponseAt) leadUpdate.firstResponseAt = new Date();
    if (lead.status === LeadStatus.NEW || lead.status === LeadStatus.ASSIGNED) {
      leadUpdate.status = LeadStatus.CONTACTED;
    }
    if (Object.keys(leadUpdate).length > 0) {
      await this.prisma.whatsappLead.update({ where: { id: lead.id }, data: leadUpdate });
    }

    await this.prisma.whatsappLeadHistory.create({
      data: {
        leadId: lead.id,
        action: sendRes?.success ? 'STAFF_REPLIED' : 'STAFF_REPLY_FAILED',
        fromStatus: lead.status,
        toStatus: leadUpdate.status || lead.status,
        note: sendRes?.success ? `Sent WhatsApp reply: "${text.slice(0, 140)}"` : `WhatsApp send failed: ${sendRes?.error}`,
        byUserId: actor.id,
        byName: actor.name,
        byRole: actor.role,
      },
    });

    return {
      success: !!sendRes?.success,
      error: sendRes?.error,
      message: {
        id: msg.id,
        conversationId: msg.conversationId,
        direction: msg.direction,
        status: msg.status,
        errorCode: msg.errorCode ?? undefined,
        content: text,
        authorName: actor.name,
        authorRole: actor.role,
        timestamp: msg.createdAt.toISOString(),
      },
    };
  }

  async getConversationDetail(conversationId: string) {
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        contact: true,
        messages: { orderBy: { createdAt: 'asc' } },
        whatsappLeads: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!conv) throw new NotFoundException('Conversation not found.');
    return conv;
  }

  async handoverConversation(
    conversationId: string,
    body: { department?: string; reason?: string },
    user?: AuthenticatedUser,
  ) {
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { contact: true },
    });
    if (!conv) throw new NotFoundException('Conversation not found.');

    const actor = await this.resolveActor(user);
    const config = await this.botEngine.getConfig();
    const dept =
      body?.department?.trim() ||
      conv.handoverDepartment ||
      (conv.botCategory === 'BROADCASTING'
        ? config.broadcastingDept
        : conv.botCategory === 'COURSES'
          ? config.coursesDept
          : config.generalDept);

    const now = new Date();
    await this.prisma.conversation.update({
      where: { id: conv.id },
      data: {
        botPaused: true,
        humanHandover: true,
        botState: 'HUMAN_SUPPORT',
        handoverDepartment: dept,
        handoverRequestedAt: now,
      },
    });

    const tags = mergeTags(conv.contact.tags, ['Human Support Required', dept]);
    const attrs = (conv.contact.attributes as any) || {};
    await this.prisma.contact.update({
      where: { id: conv.contactId },
      data: {
        tags,
        attributes: { ...attrs, status: 'OPEN', department: dept },
      },
    });

    if (conv.activeLeadId) {
      await this.prisma.whatsappLead
        .update({
          where: { id: conv.activeLeadId },
          data: { humanHandover: true, department: dept },
        })
        .catch(() => null);
      await this.prisma.whatsappLeadHistory
        .create({
          data: {
            leadId: conv.activeLeadId,
            action: 'HUMAN_HANDOVER',
            note: body?.reason || `Team took over conversation (${dept})`,
            byUserId: actor.id,
            byName: actor.name,
            byRole: actor.role,
          },
        })
        .catch(() => null);
    }

    await this.prisma.whatsappAutomationLog
      .create({
        data: {
          conversationId: conv.id,
          phone: conv.contact.phone,
          eventType: 'MANUAL_HUMAN_HANDOVER',
          stateBefore: conv.botState,
          stateAfter: 'HUMAN_SUPPORT',
          detailsJson: { department: dept, byName: actor.name, reason: body?.reason },
        },
      })
      .catch(() => null);

    return {
      success: true,
      conversationId: conv.id,
      botPaused: true,
      humanHandover: true,
      handoverDepartment: dept,
    };
  }

  async resumeBotConversation(conversationId: string, user?: AuthenticatedUser) {
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { contact: true },
    });
    if (!conv) throw new NotFoundException('Conversation not found.');

    const actor = await this.resolveActor(user);

    await this.prisma.conversation.update({
      where: { id: conv.id },
      data: {
        botPaused: false,
        humanHandover: false,
        botState: 'COMPLETED',
      },
    });

    await this.prisma.whatsappAutomationLog
      .create({
        data: {
          conversationId: conv.id,
          phone: conv.contact.phone,
          eventType: 'BOT_RESUMED_BY_STAFF',
          stateBefore: conv.botState,
          stateAfter: 'COMPLETED',
          detailsJson: { byName: actor.name },
        },
      })
      .catch(() => null);

    return {
      success: true,
      conversationId: conv.id,
      botPaused: false,
      humanHandover: false,
      botState: 'COMPLETED',
    };
  }

  async getReports(daysInput?: string) {
    const days = daysInput === 'all' ? 3650 : Math.min(Math.max(Number(daysInput) || 30, 1), 3650);
    const since = new Date(Date.now() - days * 86400 * 1000);

    const leads = await this.prisma.whatsappLead.findMany({
      where: daysInput === 'all' ? undefined : { createdAt: { gte: since } },
      orderBy: { createdAt: 'asc' },
    });

    const total = leads.length;
    const byCategory = { BROADCASTING: 0, COURSES: 0, GENERAL: 0 };
    const byStatus: Record<LeadStatus, number> = {
      NEW: 0,
      ASSIGNED: 0,
      CONTACTED: 0,
      IN_DISCUSSION: 0,
      FOLLOW_UP_REQUIRED: 0,
      CONVERTED: 0,
      CLOSED_NOT_INTERESTED: 0,
      UNRESPONSIVE: 0,
    };

    let broadcastingConverted = 0;
    let coursesConverted = 0;
    let humanSupportRequests = 0;
    let pendingFollowUps = 0;
    let overdueFollowUps = 0;
    let responseSumMs = 0;
    let responseCount = 0;

    const now = Date.now();
    const dailyMap = new Map<string, { date: string; total: number; broadcasting: number; courses: number; general: number; converted: number }>();
    const employeeMap = new Map<string, { id: string; name: string; assigned: number; converted: number; pendingFollowUp: number; inProgress: number }>();
    const courseInterestMap = new Map<string, number>();
    const eventTypeMap = new Map<string, number>();

    for (const l of leads) {
      byCategory[l.category]++;
      byStatus[l.status]++;
      if (l.humanHandover) humanSupportRequests++;
      if (l.category === 'BROADCASTING' && l.status === 'CONVERTED') broadcastingConverted++;
      if (l.category === 'COURSES' && l.status === 'CONVERTED') coursesConverted++;

      if (
        l.status === LeadStatus.FOLLOW_UP_REQUIRED ||
        (l.followUpAt && l.status !== LeadStatus.CONVERTED && l.status !== LeadStatus.CLOSED_NOT_INTERESTED)
      ) {
        pendingFollowUps++;
        if (l.followUpAt && l.followUpAt.getTime() < now) overdueFollowUps++;
      }

      if (l.firstResponseAt) {
        const diff = l.firstResponseAt.getTime() - l.createdAt.getTime();
        if (diff >= 0) {
          responseSumMs += diff;
          responseCount++;
        }
      }

      const dayKey = l.createdAt.toISOString().slice(0, 10);
      const dayBucket = dailyMap.get(dayKey) || { date: dayKey, total: 0, broadcasting: 0, courses: 0, general: 0, converted: 0 };
      dayBucket.total++;
      if (l.category === 'BROADCASTING') dayBucket.broadcasting++;
      if (l.category === 'COURSES') dayBucket.courses++;
      if (l.category === 'GENERAL') dayBucket.general++;
      if (l.status === 'CONVERTED') dayBucket.converted++;
      dailyMap.set(dayKey, dayBucket);

      if (l.assignedToId && l.assignedToName) {
        const emp = employeeMap.get(l.assignedToId) || {
          id: l.assignedToId,
          name: l.assignedToName,
          assigned: 0,
          converted: 0,
          pendingFollowUp: 0,
          inProgress: 0,
        };
        emp.assigned++;
        if (l.status === 'CONVERTED') emp.converted++;
        else if (l.status === 'FOLLOW_UP_REQUIRED') emp.pendingFollowUp++;
        else if (l.status !== 'CLOSED_NOT_INTERESTED' && l.status !== 'UNRESPONSIVE') emp.inProgress++;
        employeeMap.set(l.assignedToId, emp);
      }

      if (l.courseInterest) {
        courseInterestMap.set(l.courseInterest, (courseInterestMap.get(l.courseInterest) || 0) + 1);
      }
      if (l.eventType) {
        eventTypeMap.set(l.eventType, (eventTypeMap.get(l.eventType) || 0) + 1);
      }
    }

    const conversionRate = total > 0 ? Number(((byStatus.CONVERTED / total) * 100).toFixed(1)) : 0;
    const broadcastingConversionRate =
      byCategory.BROADCASTING > 0 ? Number(((broadcastingConverted / byCategory.BROADCASTING) * 100).toFixed(1)) : 0;
    const coursesConversionRate =
      byCategory.COURSES > 0 ? Number(((coursesConverted / byCategory.COURSES) * 100).toFixed(1)) : 0;
    const avgFirstResponseMinutes = responseCount > 0 ? Math.round(responseSumMs / responseCount / 60000) : null;

    return {
      days: daysInput === 'all' ? 'all' : days,
      total,
      byCategory,
      byStatus,
      conversionRate,
      broadcastingConversionRate,
      coursesConversionRate,
      pendingFollowUps,
      overdueFollowUps,
      humanSupportRequests,
      unresponsiveCount: byStatus.UNRESPONSIVE,
      avgFirstResponseMinutes,
      dailyTrend: Array.from(dailyMap.values()),
      employees: Array.from(employeeMap.values()).sort((a, b) => b.assigned - a.assigned),
      courseInterests: Array.from(courseInterestMap.entries()).map(([name, count]) => ({ name, count })),
      eventTypes: Array.from(eventTypeMap.entries()).map(([name, count]) => ({ name, count })),
    };
  }

  async startBotFlow(conversationId: string, user?: AuthenticatedUser) {
    const actor = await this.resolveActor(user);
    return this.botEngine.startBotFlowForConversation(conversationId, actor.name);
  }

  async getAutomationConfig() {
    const cfg = await this.botEngine.getConfig();
    return {
      ...cfg,
      defaultFlowConfig: DEFAULT_FLOW_CONFIG,
    };
  }

  async updateAutomationConfig(
    body: Partial<{
      botEnabled: boolean;
      courseUrl: string;
      masterClassUrl: string;
      broadcastingDept: string;
      coursesDept: string;
      generalDept: string;
      supportTimezone: string;
      supportStartTime: string;
      supportEndTime: string;
      supportWorkingDays: number[];
      flowConfig: Partial<BotFlowConfig> | null;
      resetFlowConfig: boolean;
    }>,
  ) {
    const current = await this.botEngine.getConfig();
    const flowConfigJson = body.resetFlowConfig
      ? null
      : body.flowConfig !== undefined
        ? (body.flowConfig === null ? null : mergeFlowConfig(body.flowConfig))
        : (current.flowConfig ?? null);

    const next: any = {
      botEnabled: typeof body.botEnabled === 'boolean' ? body.botEnabled : current.botEnabled,
      courseUrl: typeof body.courseUrl === 'string' ? body.courseUrl.trim() : current.courseUrl,
      masterClassUrl: typeof body.masterClassUrl === 'string' ? body.masterClassUrl.trim() : current.masterClassUrl,
      broadcastingDept: typeof body.broadcastingDept === 'string' && body.broadcastingDept.trim() ? body.broadcastingDept.trim() : current.broadcastingDept,
      coursesDept: typeof body.coursesDept === 'string' && body.coursesDept.trim() ? body.coursesDept.trim() : current.coursesDept,
      generalDept: typeof body.generalDept === 'string' && body.generalDept.trim() ? body.generalDept.trim() : current.generalDept,
      supportTimezone: typeof body.supportTimezone === 'string' && body.supportTimezone.trim() ? body.supportTimezone.trim() : current.supportTimezone,
      supportStartTime: typeof body.supportStartTime === 'string' && /^\d{2}:\d{2}$/.test(body.supportStartTime.trim()) ? body.supportStartTime.trim() : current.supportStartTime,
      supportEndTime: typeof body.supportEndTime === 'string' && /^\d{2}:\d{2}$/.test(body.supportEndTime.trim()) ? body.supportEndTime.trim() : current.supportEndTime,
      supportWorkingDays: Array.isArray(body.supportWorkingDays)
        ? body.supportWorkingDays.filter(n => Number.isInteger(n) && n >= 0 && n <= 6)
        : current.supportWorkingDays,
      flowConfigJson,
    };

    await this.prisma.whatsappAutomationConfig.upsert({
      where: { id: 'default' },
      create: { id: 'default', ...next },
      update: next,
    });

    return this.getAutomationConfig();
  }

  async getAutomationLogs(limitInput?: string) {
    const take = Math.min(Math.max(Number(limitInput) || 50, 1), 200);
    return this.prisma.whatsappAutomationLog.findMany({
      orderBy: { createdAt: 'desc' },
      take,
    });
  }
}
