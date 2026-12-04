import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MessageDirection, MessageStatus, Role } from '@prisma/client';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { WhatsappIntegrationService } from '../whatsapp-integration/whatsapp-integration.service';
import { correctionText, decideEdit, roleLabel, storedMediaOf } from './message-view.logic';

@Injectable()
export class InboxService {
  private readonly logger = new Logger(InboxService.name);

  constructor(
    private prisma: PrismaService,
    private whatsapp: WhatsappIntegrationService,
  ) {}

  async getConversations() {
    try {
      const conversations = await this.prisma.conversation.findMany({
        include: {
          contact: true,
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
        orderBy: { updatedAt: 'desc' },
      });

      // Group and unify by clean phone number to guarantee exactly 1 conversation thread per customer
      const unifiedMap = new Map<string, any>();

      for (const c of conversations) {
        const rawPhone = c.contact?.phone || c.id;
        const cleanPhone = rawPhone.replace(/[^0-9]/g, '') || rawPhone;

        const attrs = (c.contact?.attributes as any) || {};
        if (!unifiedMap.has(cleanPhone)) {
          unifiedMap.set(cleanPhone, {
            id: c.id,
            contact: {
              id: c.contact.id,
              phone: c.contact.phone,
              displayName: c.contact.displayName || `+${c.contact.phone}`,
              optedIn: c.contact.optedIn,
              tags: c.contact.tags || ['New Lead'],
            },
            windowExpiresAt: c.windowExpiresAt ? c.windowExpiresAt.toISOString() : new Date(Date.now() + 24 * 3600000).toISOString(),
            unreadCount: 0,
            assignedAgent: attrs.assignedAgent || 'Unassigned',
            status: attrs.status || 'OPEN',
            botState: c.botState,
            botCategory: c.botCategory,
            botPaused: c.botPaused,
            humanHandover: c.humanHandover,
            handoverDepartment: c.handoverDepartment,
            activeLeadId: c.activeLeadId,
            lastMessage: c.messages[0] ? {
              id: c.messages[0].id,
              conversationId: c.id,
              direction: c.messages[0].direction,
              status: c.messages[0].status,
              content: (c.messages[0].payloadJson as any)?.body || (c.messages[0].payloadJson as any)?.text || 'Message',
              timestamp: c.messages[0].createdAt.toISOString(),
              authorName: (c.messages[0].payloadJson as any)?.authorName,
              isInternalNote: (c.messages[0].payloadJson as any)?.isInternalNote,
            } : null,
          });
        }
      }

      return Array.from(unifiedMap.values());
    } catch (e: any) {
      this.logger.warn(`Could not query conversations from DB: ${e.message}`);
      return [];
    }
  }

  async markConversationRead(conversationId: string) {
    try {
      const convIds = [conversationId];
      if (conversationId.startsWith('conv_')) {
        const phone = conversationId.replace('conv_', '').replace(/[^0-9]/g, '');
        if (phone) {
          const contact = await this.prisma.contact.findFirst({
            where: { OR: [{ phone }, { phone: `+${phone}` }] },
            include: { conversations: true },
          });
          if (contact && contact.conversations.length > 0) {
            contact.conversations.forEach(c => convIds.push(c.id));
          }
        }
      }

      await this.prisma.message.updateMany({
        where: {
          conversationId: { in: convIds },
          direction: MessageDirection.INBOUND,
          status: { not: MessageStatus.READ },
        },
        data: {
          status: MessageStatus.READ,
        },
      });

      return { success: true };
    } catch (e: any) {
      this.logger.warn(`Failed to mark conversation ${conversationId} as read: ${e.message}`);
      return { success: false, error: e.message };
    }
  }

  async updateConversationStatus(conversationId: string, status: 'OPEN' | 'RESOLVED') {
    try {
      let contactId: string | null = null;
      const conv = await this.prisma.conversation.findUnique({
        where: { id: conversationId },
        include: { contact: true },
      });
      if (conv?.contact) {
        contactId = conv.contact.id;
      } else if (conversationId.startsWith('conv_')) {
        const phone = conversationId.replace('conv_', '').replace(/[^0-9]/g, '');
        const contact = await this.prisma.contact.findFirst({
          where: { OR: [{ phone }, { phone: `+${phone}` }] },
        });
        if (contact) contactId = contact.id;
      }

      if (contactId) {
        const currentContact = await this.prisma.contact.findUnique({ where: { id: contactId } });
        const existingAttrs = (currentContact?.attributes as any) || {};
        await this.prisma.contact.update({
          where: { id: contactId },
          data: {
            attributes: {
              ...existingAttrs,
              status,
            },
          },
        });
      }

      // Closing/resolving a conversation allows the automated FGSN bot to resume on future enquiries
      if (status === 'RESOLVED' && conv) {
        await this.prisma.conversation
          .update({
            where: { id: conv.id },
            data: {
              botPaused: false,
              humanHandover: false,
              botState: 'COMPLETED',
            },
          })
          .catch(() => null);
      }

      return { success: true, status };
    } catch (e: any) {
      this.logger.warn(`Failed to update status for ${conversationId}: ${e.message}`);
      return { success: false, error: e.message };
    }
  }

  async updateConversationAgent(conversationId: string, agent: string) {
    try {
      let contactId: string | null = null;
      const conv = await this.prisma.conversation.findUnique({
        where: { id: conversationId },
        include: { contact: true },
      });
      if (conv?.contact) {
        contactId = conv.contact.id;
      } else if (conversationId.startsWith('conv_')) {
        const phone = conversationId.replace('conv_', '').replace(/[^0-9]/g, '');
        const contact = await this.prisma.contact.findFirst({
          where: { OR: [{ phone }, { phone: `+${phone}` }] },
        });
        if (contact) contactId = contact.id;
      }

      if (contactId) {
        const currentContact = await this.prisma.contact.findUnique({ where: { id: contactId } });
        const existingAttrs = (currentContact?.attributes as any) || {};
        await this.prisma.contact.update({
          where: { id: contactId },
          data: {
            attributes: {
              ...existingAttrs,
              assignedAgent: agent,
            },
          },
        });
      }

      return { success: true, agent };
    } catch (e: any) {
      this.logger.warn(`Failed to update agent for ${conversationId}: ${e.message}`);
      return { success: false, error: e.message };
    }
  }

  async getMessages(conversationId: string) {
    try {
      let messages = await this.prisma.message.findMany({
        where: { conversationId },
        orderBy: { createdAt: 'asc' },
      });

      // If no messages found directly and conversationId has conv_ prefix, search via Contact
      if (messages.length === 0 && conversationId.startsWith('conv_')) {
        const phone = conversationId.replace('conv_', '').replace(/[^0-9]/g, '');
        if (phone) {
          const contact = await this.prisma.contact.findUnique({
            where: { phone },
            include: { conversations: true },
          });
          if (contact && contact.conversations.length > 0) {
            const convIds = contact.conversations.map((c) => c.id);
            messages = await this.prisma.message.findMany({
              where: { conversationId: { in: convIds } },
              orderBy: { createdAt: 'asc' },
            });
          }
        }
      }

      return messages.map((m) => {
        const p = (m.payloadJson as any) || {};
        return {
          id: m.id,
          conversationId: conversationId,
          direction: m.direction,
          status: m.status,
          errorCode: m.errorCode ?? undefined,
          templateId: m.templateId,
          templateData: p.templateData,
          headerText: p.headerText,
          headerType: p.headerType,
          footerText: p.footerText,
          buttons: p.buttons,
          content: p.body || p.text || '',
          ...storedMediaOf(p),
          isInternalNote: p.isInternalNote || false,
          authorName: p.authorName,
          authorId: p.authorId,
          authorRole: p.authorRoleLabel,
          editedAt: p.editedAt,
          editedByName: p.editedByName,
          editHistory: p.editHistory,
          timestamp: m.createdAt.toISOString(),
        };
      });
    } catch (e: any) {
      this.logger.warn(`Could not query messages for conversation ${conversationId}: ${e.message}`);
      return [];
    }
  }

  async recordMessage(dto: {
    conversationId: string;
    direction: 'INBOUND' | 'OUTBOUND';
    text: string;
    isInternalNote?: boolean;
    authorName?: string;
    metaMessageId?: string;
    templateId?: string;
    templateData?: any;
    headerText?: string;
    headerType?: string;
    footerText?: string;
    buttons?: any[];
    phone?: string;
    name?: string;
    status?: 'SENT' | 'DELIVERED' | 'FAILED';
    errorCode?: string;
    mediaId?: string;
    mediaType?: string;
    mimeType?: string;
    fileName?: string;
    fileSize?: number;
    caption?: string;
  }, user?: AuthenticatedUser) {
    try {
      // Who sent it comes from the signed-in account, not from what the browser says.
      const author = dto.direction === 'OUTBOUND' ? await this.teamMember(user) : null;
      const authorName = author?.name || dto.authorName;
      const authorRoleLabel = author ? roleLabel(author.role, author.isSuperAdmin) : undefined;
      const status = dto.status && dto.status in MessageStatus ? MessageStatus[dto.status] : MessageStatus.DELIVERED;
      const media = dto.mediaId
        ? storedMediaOf({ mediaId: dto.mediaId, mediaType: dto.mediaType, mimeType: dto.mimeType, fileName: dto.fileName, fileSize: Number(dto.fileSize) || undefined, caption: dto.caption })
        : {};

      let conv = await this.prisma.conversation.findUnique({
        where: { id: dto.conversationId },
      });

      if (!conv) {
        let phone = dto.phone;
        if (!phone && dto.conversationId.startsWith('conv_')) {
          phone = dto.conversationId.replace('conv_', '').replace(/[^0-9]/g, '');
        }

        if (phone) {
          const contact = await this.prisma.contact.upsert({
            where: { phone },
            update: {
              optedIn: true,
              displayName: dto.name || undefined,
            },
            create: {
              phone,
              displayName: dto.name || `+${phone}`,
              optedIn: true,
              tags: ['New Lead'],
            },
          });

          const existingConv = await this.prisma.conversation.findFirst({
            where: {
              OR: [{ contactId: contact.id }, { id: dto.conversationId }],
            },
          });

          if (existingConv) {
            conv = existingConv;
          } else {
            conv = await this.prisma.conversation.create({
              data: {
                id: dto.conversationId,
                contactId: contact.id,
                windowExpiresAt: new Date(Date.now() + 24 * 3600000),
              },
            });
          }
        }
      }

      if (!conv) {
        this.logger.warn(`Could not find or create conversation for ID: ${dto.conversationId}`);
        return {
          id: `msg_${Date.now()}`,
          conversationId: dto.conversationId,
          direction: dto.direction,
          status: 'DELIVERED',
          content: dto.text,
          headerText: dto.headerText,
          headerType: dto.headerType,
          footerText: dto.footerText,
          buttons: dto.buttons,
          timestamp: new Date().toISOString(),
        };
      }

      const msg = await this.prisma.message.create({
        data: {
          conversationId: conv.id,
          direction: dto.direction === 'INBOUND' ? MessageDirection.INBOUND : MessageDirection.OUTBOUND,
          status,
          metaMessageId: dto.metaMessageId,
          templateId: dto.templateId,
          errorCode: dto.errorCode ? String(dto.errorCode).slice(0, 500) : undefined,
          payloadJson: {
            body: dto.text,
            ...media,
            isInternalNote: dto.isInternalNote,
            authorName,
            authorId: author?.id,
            authorRoleLabel,
            templateData: dto.templateData,
            headerText: dto.headerText,
            headerType: dto.headerType,
            footerText: dto.footerText,
            buttons: dto.buttons,
          },
        },
      });

      const isHumanOutbound = dto.direction === 'OUTBOUND' && !dto.isInternalNote && !!author?.id;
      await this.prisma.conversation.update({
        where: { id: conv.id },
        data: {
          updatedAt: new Date(),
          windowExpiresAt: new Date(Date.now() + 24 * 3600000),
          ...(isHumanOutbound ? { botPaused: true } : {}),
        },
      }).catch(() => null);

      if (isHumanOutbound && conv.activeLeadId) {
        await this.prisma.whatsappLead
          .updateMany({
            where: { id: conv.activeLeadId, firstResponseAt: null },
            data: { firstResponseAt: new Date() },
          })
          .catch(() => null);
      }

      return {
        id: msg.id,
        conversationId: conv.id,
        direction: msg.direction,
        status: msg.status,
        templateId: msg.templateId,
        templateData: dto.templateData,
        headerText: dto.headerText,
        headerType: dto.headerType,
        footerText: dto.footerText,
        buttons: dto.buttons,
        content: dto.text,
        ...media,
        timestamp: msg.createdAt.toISOString(),
        authorName,
        authorId: author?.id,
        authorRole: authorRoleLabel,
        isInternalNote: dto.isInternalNote,
      };
    } catch (e: any) {
      this.logger.error(`Could not persist message to database: ${e.message}`);
      return {
        id: `msg_${Date.now()}`,
        conversationId: dto.conversationId,
        direction: dto.direction,
        status: 'DELIVERED',
        content: dto.text,
        headerText: dto.headerText,
        headerType: dto.headerType,
        footerText: dto.footerText,
        buttons: dto.buttons,
        timestamp: new Date().toISOString(),
      };
    }
  }

  private async teamMember(user?: AuthenticatedUser) {
    if (!user?.userId) return null;
    return this.prisma.user
      .findUnique({ where: { id: user.userId }, select: { id: true, name: true, role: true, isSuperAdmin: true } })
      .catch(() => null);
  }

  /**
   * Edits a message the team sent. WhatsApp gives businesses no way to change a message already on the customer's
   * phone, so for a customer message the new text also goes out as one ordinary reply ("✏️ Correction: ..."), and
   * only while the 24-hour window is open. Internal notes change here only. The earlier text is kept in editHistory.
   */
  async editMessage(messageId: string, rawText: string, user: AuthenticatedUser) {
    const text = String(rawText ?? '').trim();
    if (!text) throw new BadRequestException('The message cannot be empty.');
    if (text.length > 4000) throw new BadRequestException('The message is too long for WhatsApp.');

    const editor = await this.teamMember(user);
    if (!editor) throw new ForbiddenException('Sign in again to edit messages.');

    const msg = await this.prisma.message.findUnique({
      where: { id: messageId },
      include: { conversation: { include: { contact: true } } },
    });
    if (!msg) throw new NotFoundException('That message was not found. It may still be saving; try again in a few seconds.');

    const p = (msg.payloadJson as any) || {};
    if ((p.body || '') === text) throw new BadRequestException('The message is unchanged.');

    const now = new Date();
    const decision = decideEdit({
      direction: msg.direction,
      isInternalNote: !!p.isInternalNote,
      isTemplate: !!(msg.templateId || p.templateData || p.templateName),
      hasMedia: !!storedMediaOf(p).mediaType,
      status: msg.status,
      sentAt: msg.createdAt,
      windowExpiresAt: msg.conversation?.windowExpiresAt ?? null,
      authorId: p.authorId,
      editorId: editor.id,
      editorIsAdmin: editor.role === Role.ADMIN || editor.isSuperAdmin,
      now,
    });
    if (!decision.ok) throw new BadRequestException(decision.reason);

    let correctionMessageId: string | undefined;
    if (decision.sendToCustomer) {
      const phone = msg.conversation?.contact?.phone;
      if (!phone) throw new BadRequestException('This chat has no phone number to send the correction to.');
      const res: any = await this.whatsapp.sendTextMessage({ to: phone, text: correctionText(text) });
      if (!res?.success) throw new BadRequestException(`WhatsApp did not accept the correction: ${res?.error || 'unknown error'}`);
      correctionMessageId = res.messageId;
    }

    const editHistory = [
      ...(Array.isArray(p.editHistory) ? p.editHistory : []),
      { text: p.body || '', replacedAt: now.toISOString(), byName: editor.name, correctionMessageId },
    ];
    await this.prisma.message.update({
      where: { id: msg.id },
      data: {
        payloadJson: {
          ...p,
          body: text,
          editedAt: now.toISOString(),
          editedById: editor.id,
          editedByName: editor.name,
          editHistory,
        },
      },
    });

    this.logger.log(`Message ${msg.id} edited by ${editor.name}${correctionMessageId ? ' (correction sent)' : ''}`);
    return {
      success: true,
      id: msg.id,
      content: text,
      editedAt: now.toISOString(),
      editedByName: editor.name,
      editHistory,
      correctionSent: !!correctionMessageId,
    };
  }
}
