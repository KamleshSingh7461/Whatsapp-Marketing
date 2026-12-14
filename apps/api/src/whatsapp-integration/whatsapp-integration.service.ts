import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { promises as fs } from 'fs';
import * as path from 'path';
import { MAX_MEDIA_BYTES, outboundKindForMime, parseDataUrl, roleLabel, storedMediaOf } from '../inbox/message-view.logic';
import { PrismaService } from '../prisma/prisma.service';
import { encryptToken } from '../common/crypto/token-cipher';
import { ConnectWhatsappDto } from './dto/connect-whatsapp.dto';
import {
  buildWindow,
  clampDays,
  groupPricing,
  localDay,
  MetaInsightsResult,
  MetaInsightsUnavailable,
  sumMessageAnalytics,
} from './meta-insights';
import { hasHeaderComponent, MediaHeader, mediaHeaderOf, withMediaHeader } from './template-header.logic';

const SINGLETON_ID = 'primary';
// How long a template's header (from Meta) and the uploaded header media are reused. Meta keeps media ids for 30 days.
const TEMPLATE_HEADER_TTL_MS = 10 * 60 * 1000;
const HEADER_MEDIA_TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_HEADER_MEDIA_BYTES = 16 * 1024 * 1024;
// Every open tab asks for the status every few seconds; Meta's answer (tier, quality) changes rarely.
const STATUS_TTL_MS = 60 * 1000;
const META_ANALYTICS_TTL_MS = 5 * 60 * 1000;

@Injectable()
export class WhatsappIntegrationService {
  private readonly logger = new Logger(WhatsappIntegrationService.name);

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {}

  async connect(dto: ConnectWhatsappDto) {
    const encryptionKey = this.config.getOrThrow<string>('ENCRYPTION_KEY');

    let connection: any = null;
    try {
      connection = await this.prisma.wabaConnection.upsert({
        where: { id: SINGLETON_ID },
        update: {
          wabaId: dto.wabaId,
          phoneNumberId: dto.phoneNumberId,
          businessTokenEnc: encryptToken(dto.businessToken, encryptionKey),
        },
        create: {
          id: SINGLETON_ID,
          wabaId: dto.wabaId,
          phoneNumberId: dto.phoneNumberId,
          businessTokenEnc: encryptToken(dto.businessToken, encryptionKey),
        },
      });
    } catch (dbErr) {
      this.logger.warn(`Could not persist WABA connection to database: ${dbErr}`);
    }

    await this.subscribeToWebhooks(dto.wabaId, dto.businessToken);
    this.statusCache = null;

    return { id: connection?.id || SINGLETON_ID, wabaId: dto.wabaId, phoneNumberId: dto.phoneNumberId };
  }

  private statusCache: { at: number; value: Promise<any> } | null = null;

  /** The connection status, reused for a minute so open tabs do not each ask Meta every few seconds. */
  getStatus() {
    if (!this.statusCache || Date.now() - this.statusCache.at > STATUS_TTL_MS) {
      const value = this.readStatus();
      this.statusCache = { at: Date.now(), value };
      value.catch(() => (this.statusCache = null));
    }
    return this.statusCache.value;
  }

  private async readStatus() {
    let connection: any = null;
    try {
      connection = await this.prisma.wabaConnection.findUnique({ where: { id: SINGLETON_ID } });
    } catch (e) {
      // DB offline fallback
    }

    const defaultWabaId = this.config.get<string>('META_WABA_ID') || '1845046976654799';
    const defaultPhoneId = this.config.get<string>('META_PHONE_NUMBER_ID') || '1268849126320372';
    const systemToken = this.config.get<string>('META_SYSTEM_USER_TOKEN');
    const apiVersion = this.config.get<string>('META_GRAPH_API_VERSION') || 'v21.0';

    const wabaId = connection?.wabaId || defaultWabaId;
    const phoneId = connection?.phoneNumberId || defaultPhoneId;

    let displayPhoneNumber = '+91 86558 51749';
    let verifiedName = 'Freedom Global Sports Network';
    let qualityRating = 'GREEN';
    let tier = 'TIER_250';
    let dailyMessageLimit = 250;

    if (systemToken && phoneId) {
      try {
        const res = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,status,account_mode`, {
          headers: { Authorization: `Bearer ${systemToken}` },
        });
        if (res.ok) {
          const metaData: any = await res.json();
          displayPhoneNumber = metaData.display_phone_number || displayPhoneNumber;
          verifiedName = metaData.verified_name || verifiedName;
          qualityRating = metaData.quality_rating || qualityRating;
          let metaTier: string | undefined = metaData.messaging_limit_tier;
          // Meta moved messaging limits to the business portfolio: the phone number no longer
          // reports messaging_limit_tier, the WABA reports whatsapp_business_manager_messaging_limit.
          if (!metaTier && wabaId) {
            try {
              const wabaRes = await fetch(`https://graph.facebook.com/${apiVersion}/${wabaId}?fields=whatsapp_business_manager_messaging_limit`, {
                headers: { Authorization: `Bearer ${systemToken}` },
              });
              if (wabaRes.ok) {
                const wabaData: any = await wabaRes.json();
                metaTier = wabaData.whatsapp_business_manager_messaging_limit;
              }
            } catch (e: any) {
              this.logger.warn(`Meta WABA messaging limit fetch failed: ${e.message}`);
            }
          }
          tier = metaTier || tier;
          if (tier === 'TIER_250') dailyMessageLimit = 250;
          else if (tier === 'TIER_1K') dailyMessageLimit = 1000;
          else if (tier === 'TIER_2K') dailyMessageLimit = 2000;
          else if (tier === 'TIER_10K') dailyMessageLimit = 10000;
          else if (tier === 'TIER_100K') dailyMessageLimit = 100000;
          else if (tier === 'UNLIMITED' || tier === 'TIER_UNLIMITED') dailyMessageLimit = 1000000;
        }
      } catch (e: any) {
        this.logger.warn(`Meta phone status fetch failed: ${e.message}`);
      }
    }

    return {
      connected: true,
      wabaId,
      phoneNumberId: phoneId,
      displayPhoneNumber,
      verifiedName,
      tier,
      qualityRating,
      dailyMessageLimit,
      connectedAt: connection?.connectedAt || new Date().toISOString(),
    };
  }

  async sendTemplateMessage(dto: { to: string; templateName: string; language?: string; components?: any[] }) {
    const phoneNumberId = this.config.get<string>('META_PHONE_NUMBER_ID') || '1268849126320372';
    const systemToken = this.config.get<string>('META_SYSTEM_USER_TOKEN');
    const apiVersion = this.config.get<string>('META_GRAPH_API_VERSION') || 'v21.0';

    let formattedTo = dto.to.replace(/[^\d]/g, '');
    if (formattedTo.length === 10) {
      formattedTo = '91' + formattedTo;
    }

    // Self-messaging safety check: Meta Graph API rejects messages sent to the sender WABA number itself
    if (formattedTo === '918655851749') {
      return {
        success: false,
        error: 'Meta API restriction: Cannot send a message to your own WABA sender number (+91 86558 51749). Please enter a customer or team member recipient number.',
      };
    }

    const initialLang = dto.language || 'en';

    // A template with an image / video / document header must be sent with that media, or Meta refuses it (#132012).
    let header: { components?: any[]; error?: string };
    try {
      header = await this.withTemplateHeader(dto.templateName, initialLang, dto.components);
    } catch (e: any) {
      header = { error: `Could not attach the template's header media: ${e.message}` };
    }
    if (header.error) {
      this.logger.error(`Template '${dto.templateName}' to +${formattedTo}: ${header.error}`);
      return { success: false, error: header.error };
    }
    dto = { ...dto, components: header.components };

    const executeCall = async (langCode: string, comps?: any[]) => {
      const payload: any = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: formattedTo,
        type: 'template',
        template: {
          name: dto.templateName,
          language: {
            code: langCode,
          },
        },
      };

      if (comps && comps.length > 0) {
        payload.template.components = comps;
      }

      this.logger.log(`Submitting WhatsApp template '${dto.templateName}' (lang: ${langCode}) to +${formattedTo}...`);

      const res = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${systemToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      const responseText = await res.text();
      let data: any = {};
      try { data = JSON.parse(responseText); } catch (e) {}

      return { ok: res.ok, status: res.status, data, responseText };
    };

    try {
      let callResult = await executeCall(initialLang, dto.components);
      const firstResult = callResult;

      // If failed due to language mismatch, automatically retry with alternate language code
      if (!callResult.ok) {
        const errorMsg = callResult.data?.error?.message || '';
        const errorCode = callResult.data?.error?.code || callResult.data?.error?.error_subcode;
        const details = callResult.data?.error?.error_data?.details || '';

        if (errorCode === 132001 || errorMsg.toLowerCase().includes('does not exist in the translated language') || errorMsg.toLowerCase().includes('language')) {
          const alternateLang = initialLang === 'en_US' ? 'en' : initialLang === 'en' ? 'en_US' : 'en_US';
          this.logger.warn(`Retrying template '${dto.templateName}' with alternate language code: '${alternateLang}'...`);
          callResult = await executeCall(alternateLang, dto.components);
        } else if (errorCode === 132000 || details.toLowerCase().includes('localizable_params') || errorMsg.toLowerCase().includes('parameters does not match')) {
          this.logger.warn(`Retrying template '${dto.templateName}' without component parameters due to param count mismatch...`);
          // The media header stays: only the text parameters are dropped.
          const headerOnly = (dto.components || []).filter(c => hasHeaderComponent([c]));
          callResult = await executeCall(initialLang, headerOnly);
          if (!callResult.ok && (initialLang === 'en_US' || initialLang === 'en')) {
            const alternateLang = initialLang === 'en_US' ? 'en' : 'en_US';
            callResult = await executeCall(alternateLang, headerOnly);
          }
        }
      }

      if (!callResult.ok) {
        if (callResult !== firstResult) {
          // The retries are guesses (another language, no parameters); their error, often "does not exist in en",
          // hides the real reason. Report Meta's answer to the send as it was made.
          this.logger.error(`Meta WhatsApp retry also failed (${callResult.status}): ${callResult.responseText}`);
          callResult = firstResult;
        }
        this.logger.error(`Meta WhatsApp send failed (${callResult.status}): ${callResult.responseText}`);
        return {
          success: false,
          error: callResult.data?.error?.message || `Meta API error ${callResult.status}`,
          metaResponse: callResult.data,
        };
      }

      const msgId = callResult.data.messages?.[0]?.id || `wmid.${Date.now()}`;
      this.logger.log(`WhatsApp message successfully sent via Meta Cloud API! WAMID: ${msgId}`);
      return {
        success: true,
        messageId: msgId,
        metaResponse: callResult.data,
      };
    } catch (err: any) {
      this.logger.error(`Meta Cloud API request exception: ${err.message}`);
      return {
        success: false,
        error: err.message,
      };
    }
  }

  private templateHeaders = new Map<string, { at: number; headers: Array<{ language: string; header: MediaHeader | null }> }>();
  private headerMediaIds = new Map<string, { at: number; id: Promise<string> }>();

  /**
   * The caller's components, plus the template's own header media when the template has an image / video / document
   * header and the caller did not choose one. The media is the sample the template was approved with, uploaded to Meta
   * once and reused, so a broadcast does not upload it for every number.
   */
  private async withTemplateHeader(templateName: string, language: string, components?: any[]) {
    if (hasHeaderComponent(components)) return { components };
    const header = await this.templateMediaHeader(templateName, language);
    if (!header) return { components };
    const kind = header.format.toLowerCase();
    if (!header.exampleUrl) {
      return { error: `Template "${templateName}" has a ${kind} header, but Meta returned no ${kind} for it. Re-create the template with its ${kind} in WhatsApp Manager.` };
    }
    const mediaId = await this.headerMediaId(header.exampleUrl);
    return { components: withMediaHeader(components, header.format, mediaId) };
  }

  /** The template's media header from Meta, or null (no media header, or Meta could not be asked: send as before). */
  private async templateMediaHeader(templateName: string, language: string): Promise<MediaHeader | null> {
    let cached = this.templateHeaders.get(templateName);
    if (!cached || Date.now() - cached.at > TEMPLATE_HEADER_TTL_MS) {
      const token = this.config.get<string>('META_SYSTEM_USER_TOKEN');
      const apiVersion = this.config.get<string>('META_GRAPH_API_VERSION') || 'v21.0';
      const wabaId = this.config.get<string>('META_WABA_ID') || '1845046976654799';
      if (!token) return null;
      try {
        const url = `https://graph.facebook.com/${apiVersion}/${wabaId}/message_templates?name=${encodeURIComponent(templateName)}&fields=name,language,components&limit=50`;
        const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        const data: any = await res.json().catch(() => ({}));
        if (!res.ok || !Array.isArray(data.data)) {
          this.logger.warn(`Could not read template '${templateName}' from Meta (${res.status}); sending without a header.`);
          return null;
        }
        // Meta matches names by prefix, so keep only this exact template.
        const headers = data.data
          .filter((t: any) => t.name === templateName)
          .map((t: any) => ({ language: String(t.language || ''), header: mediaHeaderOf(t.components) }));
        cached = { at: Date.now(), headers };
        this.templateHeaders.set(templateName, cached);
      } catch (e: any) {
        this.logger.warn(`Could not read template '${templateName}' from Meta: ${e.message}`);
        return null;
      }
    }
    const match = cached.headers.find(h => h.language === language) ?? cached.headers[0];
    return match?.header ?? null;
  }

  /** Uploads the template's sample media to Meta once and reuses the media id for a week. */
  private headerMediaId(exampleUrl: string): Promise<string> {
    // Meta signs the sample URL afresh on every read, so the part before "?" identifies the file.
    const key = exampleUrl.split('?')[0];
    const cached = this.headerMediaIds.get(key);
    if (cached && Date.now() - cached.at < HEADER_MEDIA_TTL_MS) return cached.id;

    const id = this.uploadHeaderMedia(exampleUrl);
    this.headerMediaIds.set(key, { at: Date.now(), id });
    id.catch(() => this.headerMediaIds.delete(key)); // a failed upload is tried again on the next send
    return id;
  }

  private async uploadHeaderMedia(exampleUrl: string): Promise<string> {
    const phoneNumberId = this.config.get<string>('META_PHONE_NUMBER_ID') || '1268849126320372';
    const systemToken = this.config.get<string>('META_SYSTEM_USER_TOKEN');
    const apiVersion = this.config.get<string>('META_GRAPH_API_VERSION') || 'v21.0';

    const download = await fetch(exampleUrl);
    if (!download.ok) throw new Error(`the template's sample media could not be downloaded (${download.status})`);
    const bytes = new Uint8Array(await download.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_HEADER_MEDIA_BYTES) {
      throw new Error(`the template's sample media is ${bytes.length === 0 ? 'empty' : 'too large'}`);
    }
    const mime = (download.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
    const ext = mime.split('/')[1] || 'bin';

    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mime);
    form.append('file', new Blob([bytes], { type: mime }), `template-header.${ext}`);
    const res = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${systemToken}` },
      body: form,
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data.id) throw new Error(data.error?.message || `Meta media upload error ${res.status}`);
    this.logger.log(`Uploaded template header media (${mime}, ${Math.round(bytes.length / 1024)} KB) as ${data.id}.`);
    // Kept locally too, so Chats can show the template's image without asking Meta again.
    await this.writeMediaCache(String(data.id), Buffer.from(bytes), mime);
    return String(data.id);
  }

  /**
   * The image / video / document at the top of a template, for drawing template messages in Chats. It is the same media
   * every send attaches (see withTemplateHeader), so the team sees what the customer got.
   */
  async getTemplateHeaderMedia(templateName: string): Promise<{ buffer: Buffer; contentType: string }> {
    // Meta template names are lowercase letters, digits and underscores; nothing else is looked up.
    if (!/^[a-z0-9_]{1,512}$/.test(templateName)) throw new Error('Not a template name');
    const header = await this.templateMediaHeader(templateName, '');
    if (!header?.exampleUrl) throw new Error('This template has no header media');
    const mediaId = await this.headerMediaId(header.exampleUrl);
    return this.getMediaStream(mediaId);
  }

  private formatRecipient(to: string): { formattedTo: string; selfError?: string } {
    let formattedTo = String(to || '').replace(/[^\d]/g, '');
    if (formattedTo.length === 10) {
      formattedTo = '91' + formattedTo;
    }
    if (formattedTo === '918655851749') {
      return {
        formattedTo,
        selfError: 'Meta API restriction: Cannot send a message to your own WABA sender number (+91 86558 51749). Please enter a customer or team member recipient number.',
      };
    }
    return { formattedTo };
  }

  private async postMetaMessagePayload(payload: Record<string, any>, label: string) {
    const phoneNumberId = this.config.get<string>('META_PHONE_NUMBER_ID') || '1268849126320372';
    const systemToken = this.config.get<string>('META_SYSTEM_USER_TOKEN');
    const apiVersion = this.config.get<string>('META_GRAPH_API_VERSION') || 'v21.0';

    if (!systemToken) {
      return { success: false, error: 'META_SYSTEM_USER_TOKEN is not configured' };
    }

    const url = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${systemToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });

        const responseText = await res.text();
        let data: any = {};
        try { data = JSON.parse(responseText); } catch (e) {}

        if (res.ok) {
          const msgId = data.messages?.[0]?.id || `wmid.${Date.now()}`;
          this.logger.log(`${label} delivered via Meta! WAMID: ${msgId}`);
          return { success: true, messageId: msgId, metaResponse: data };
        }

        const retryable = res.status === 429 || res.status >= 500;
        if (retryable && attempt < maxAttempts) {
          this.logger.warn(`${label} transient Meta error (${res.status}), retrying (${attempt}/${maxAttempts})...`);
          await new Promise(r => setTimeout(r, attempt * 500));
          continue;
        }

        this.logger.error(`${label} failed (${res.status}): ${responseText}`);
        return { success: false, error: data.error?.message || `Meta API error ${res.status}`, metaResponse: data };
      } catch (err: any) {
        if (attempt < maxAttempts) {
          this.logger.warn(`${label} network error (${err.message}), retrying (${attempt}/${maxAttempts})...`);
          await new Promise(r => setTimeout(r, attempt * 500));
          continue;
        }
        this.logger.error(`${label} exception: ${err.message}`);
        return { success: false, error: err.message };
      }
    }

    return { success: false, error: `${label} failed after retries` };
  }

  async sendTextMessage(dto: { to: string; text: string; previewUrl?: boolean }) {
    const { formattedTo, selfError } = this.formatRecipient(dto.to);
    if (selfError) return { success: false, error: selfError };

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: formattedTo,
      type: 'text',
      text: {
        preview_url: !!dto.previewUrl,
        body: dto.text,
      },
    };

    this.logger.log(`Submitting direct text message to +${formattedTo}...`);
    return this.postMetaMessagePayload(payload, `Direct text to +${formattedTo}`);
  }

  /**
   * Sends a WhatsApp Cloud API interactive reply-button message (up to 3 buttons, max 20 chars per title).
   */
  async sendInteractiveButtons(dto: {
    to: string;
    bodyText: string;
    headerText?: string;
    footerText?: string;
    buttons: Array<{ id: string; title: string }>;
  }) {
    const { formattedTo, selfError } = this.formatRecipient(dto.to);
    if (selfError) return { success: false, error: selfError };

    const interactive: any = {
      type: 'button',
      body: { text: dto.bodyText.slice(0, 1024) },
      action: {
        buttons: dto.buttons.slice(0, 3).map(b => ({
          type: 'reply',
          reply: {
            id: b.id.slice(0, 256),
            title: b.title.slice(0, 20),
          },
        })),
      },
    };
    if (dto.headerText) interactive.header = { type: 'text', text: dto.headerText.slice(0, 60) };
    if (dto.footerText) interactive.footer = { text: dto.footerText.slice(0, 60) };

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: formattedTo,
      type: 'interactive',
      interactive,
    };

    this.logger.log(`Submitting interactive buttons to +${formattedTo}...`);
    return this.postMetaMessagePayload(payload, `Interactive buttons to +${formattedTo}`);
  }

  /**
   * Sends a WhatsApp Cloud API interactive list message (up to 10 rows, max 24 chars title, 72 chars description).
   */
  async sendInteractiveList(dto: {
    to: string;
    bodyText: string;
    headerText?: string;
    footerText?: string;
    buttonLabel: string;
    sectionTitle?: string;
    rows: Array<{ id: string; title: string; description?: string }>;
  }) {
    const { formattedTo, selfError } = this.formatRecipient(dto.to);
    if (selfError) return { success: false, error: selfError };

    const interactive: any = {
      type: 'list',
      body: { text: dto.bodyText.slice(0, 1024) },
      action: {
        button: (dto.buttonLabel || 'Select Option').slice(0, 20),
        sections: [
          {
            title: (dto.sectionTitle || 'Options').slice(0, 24),
            rows: dto.rows.slice(0, 10).map(r => ({
              id: r.id.slice(0, 200),
              title: r.title.slice(0, 24),
              ...(r.description ? { description: r.description.slice(0, 72) } : {}),
            })),
          },
        ],
      },
    };
    if (dto.headerText) interactive.header = { type: 'text', text: dto.headerText.slice(0, 60) };
    if (dto.footerText) interactive.footer = { text: dto.footerText.slice(0, 60) };

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: formattedTo,
      type: 'interactive',
      interactive,
    };

    this.logger.log(`Submitting interactive list to +${formattedTo}...`);
    return this.postMetaMessagePayload(payload, `Interactive list to +${formattedTo}`);
  }

  private async subscribeToWebhooks(wabaId: string, businessToken: string): Promise<void> {
    const apiVersion = this.config.get<string>('META_GRAPH_API_VERSION') ?? 'v21.0';
    try {
      const response = await fetch(
        `https://graph.facebook.com/${apiVersion}/${wabaId}/subscribed_apps`,
        { method: 'POST', headers: { Authorization: `Bearer ${businessToken}` } },
      );
      if (!response.ok) {
        this.logger.error(`Webhook subscription failed for WABA ${wabaId}: ${await response.text()}`);
      }
    } catch (e: any) {
      this.logger.warn(`Subscribe webhooks error: ${e.message}`);
    }
  }

  /**
   * Changes whenever anything the Chats page shows changes: a message (new, edited, delivered, read), a chat, or a
   * contact (name, tags, assignment, status). Cheap to read, so tabs can ask "anything new?" every few seconds.
   */
  private async ledgerVersion(): Promise<string> {
    const [m, c, k] = await Promise.all([
      this.prisma.message.aggregate({ _count: { _all: true }, _max: { updatedAt: true } }),
      this.prisma.conversation.aggregate({ _count: { _all: true }, _max: { updatedAt: true } }),
      this.prisma.contact.aggregate({ _count: { _all: true }, _max: { updatedAt: true } }),
    ]);
    const part = (a: { _count: { _all: number }; _max: { updatedAt: Date | null } }) =>
      `${a._count._all}.${a._max.updatedAt?.getTime() ?? 0}`;
    return [part(m), part(c), part(k)].join('-');
  }

  /** With `since` set to the version the tab already has, answers `unchanged` instead of resending every chat. */
  async getLiveMessagingLedger(since?: string) {
    let version: string | undefined;
    try {
      version = await this.ledgerVersion();
      if (since && since === version) return { unchanged: true, version };
    } catch (e: any) {
      this.logger.warn(`Could not read the chats version: ${e.message}`);
    }
    const ledger: any = await this.buildLedger();
    return { ...ledger, version };
  }

  private metaAnalyticsCache: { at: number; sent: number; delivered: number } | null = null;

  private async buildLedger() {
    try {
      const convs = await this.prisma.conversation.findMany({
        include: {
          contact: true,
          messages: {
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: { updatedAt: 'desc' },
      });

      const users = await this.prisma.user
        .findMany({ select: { id: true, name: true, role: true, isSuperAdmin: true } })
        .catch(() => [] as { id: string; name: string; role: string; isSuperAdmin: boolean }[]);
      const usersById = new Map(users.map(u => [u.id, u]));
      const usersByName = new Map(users.map(u => [u.name, u]));

      const formattedConvs: any[] = [];
      const messagesByConvId: Record<string, any[]> = {};

      let totalOutbound = 0;
      let totalDelivered = 0;
      let totalInbound = 0;

      for (const c of convs) {
        if (!c.contact) continue;
        const phone = c.contact.phone;
        const convId = c.id || `conv_${phone}`;
        const msgs = (c.messages || []).map(m => {
          const payload = (m.payloadJson as any) || {};
          const isOutbound = m.direction === 'OUTBOUND';
          if (isOutbound) {
            totalOutbound++;
            if (m.status !== 'FAILED') totalDelivered++;
          } else {
            totalInbound++;
          }

          const extractedContent =
            payload.body ||
            payload.text ||
            payload.content ||
            (payload.templateName ? `Template: ${payload.templateName}` : null) ||
            (payload.templateData?.name ? `Template: ${payload.templateData.name}` : null) ||
            'WhatsApp Message';
          const media = storedMediaOf(payload);
          // Who on the team sent it. Messages saved before roles were recorded are matched to a team member by name.
          const teamMember = payload.authorId ? usersById.get(payload.authorId) : usersByName.get(payload.authorName);
          const authorRole =
            payload.authorRoleLabel ||
            (teamMember ? roleLabel(teamMember.role, teamMember.isSuperAdmin) : undefined) ||
            (payload.automation || payload.authorName === 'FGSN Auto-Reply Bot' ? 'Auto-reply' : undefined);

          return {
            id: m.id,
            conversationId: convId,
            sender: isOutbound ? 'AGENT' : 'CUSTOMER',
            senderName: isOutbound ? (payload.authorName || 'FGSN Team') : (c.contact.displayName || `+${phone}`),
            direction: m.direction,
            content: extractedContent,
            mediaUrl: media.mediaUrl,
            mediaType: media.mediaType,
            mimeType: media.mimeType,
            fileName: media.fileName,
            fileSize: media.fileSize,
            caption: media.caption,
            timestamp: m.createdAt.toISOString(),
            status: m.status,
            metaMessageId: m.metaMessageId,
            templateId: m.templateId || payload.templateId || payload.templateName,
            templateData: payload.templateData,
            headerText: payload.headerText || payload.templateData?.header?.text,
            headerType: payload.headerType || payload.templateData?.header?.type,
            footerText: payload.footerText || payload.templateData?.footer,
            buttons: payload.buttons || payload.templateData?.buttons,
            isInternalNote: payload.isInternalNote || false,
            authorName: payload.authorName,
            authorId: payload.authorId,
            authorRole,
            editedAt: payload.editedAt,
            editedByName: payload.editedByName,
            editHistory: payload.editHistory,
          };
        });

        // Stored once, under the chat id. The web app adds the conv_<phone> alias itself, so the list is not sent twice.
        messagesByConvId[convId] = msgs;

        const lastMsg = msgs[msgs.length - 1];
        const attrs = (c.contact?.attributes as any) || {};
        const unreadCount = msgs.filter(m => m.direction === 'INBOUND' && m.status !== 'READ').length;

        formattedConvs.push({
          id: convId,
          contact: {
            id: c.contact.id,
            phone: c.contact.phone,
            displayName: c.contact.displayName || `+${c.contact.phone}`,
            avatarUrl: `https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&auto=format&fit=crop&q=80`,
            optedIn: c.contact.optedIn,
            tags: c.contact.tags || ['New Lead'],
          },
          lastMessage: lastMsg ? {
            id: lastMsg.id,
            content: lastMsg.content,
            timestamp: lastMsg.timestamp,
            sender: lastMsg.sender,
          } : undefined,
          unreadCount,
          assignedAgent: attrs.assignedAgent || 'Unassigned',
          status: attrs.status || 'OPEN',
          windowExpiresAt: c.windowExpiresAt ? c.windowExpiresAt.toISOString() : undefined,
          botState: c.botState,
          botCategory: c.botCategory,
          botPaused: c.botPaused,
          humanHandover: c.humanHandover,
          handoverDepartment: c.handoverDepartment,
          activeLeadId: c.activeLeadId,
        });
      }

      // Query official Meta WABA Analytics live from Meta Graph API
      let metaOfficialSent = totalOutbound;
      let metaOfficialDelivered = totalDelivered;

      // Calculate official Meta message breakdown
      let marketingDelivered = 0;
      let serviceDelivered = 0;
      let utilityDelivered = 0;

      for (const c of convs) {
        for (const m of c.messages || []) {
          if (m.direction === 'OUTBOUND' && m.status !== 'FAILED') {
            const p = (m.payloadJson as any) || {};
            if (m.templateId || p.templateId || p.templateName || p.templateData) {
              marketingDelivered++;
            } else {
              serviceDelivered++;
            }
          }
        }
      }

      const marketingCostINR = Number((marketingDelivered * 0.8629).toFixed(2));

      try {
        const wabaId = this.config.get<string>('META_WABA_ID') || '1845046976654799';
        const systemToken = this.config.get<string>('META_SYSTEM_USER_TOKEN');
        const apiVersion = this.config.get<string>('META_GRAPH_API_VERSION') || 'v21.0';

        // Meta's 30-day totals, read at most every 5 minutes rather than on every refresh of every tab.
        const cached = this.metaAnalyticsCache;
        if (cached && Date.now() - cached.at < META_ANALYTICS_TTL_MS) {
          if (cached.sent > 0) {
            metaOfficialSent = Math.max(totalOutbound, cached.sent);
            metaOfficialDelivered = Math.max(totalDelivered, cached.delivered);
          }
        } else if (systemToken && wabaId) {
          const start = Math.floor(Date.now() / 1000) - 30 * 86400;
          const end = Math.floor(Date.now() / 1000);
          const res = await fetch(`https://graph.facebook.com/${apiVersion}/${wabaId}?fields=analytics.start(${start}).end(${end}).granularity(DAY)`, {
            headers: { Authorization: `Bearer ${systemToken}` },
          });
          if (res.ok) {
            const metaAnalyticsData: any = await res.json();
            const dataPoints = metaAnalyticsData.analytics?.data_points || [];
            let sumSent = 0;
            let sumDelivered = 0;
            dataPoints.forEach((dp: any) => {
              sumSent += dp.sent || 0;
              sumDelivered += dp.delivered || 0;
            });
            this.metaAnalyticsCache = { at: Date.now(), sent: sumSent, delivered: sumDelivered };
            if (sumSent > 0) {
              metaOfficialSent = Math.max(totalOutbound, sumSent);
              metaOfficialDelivered = Math.max(totalDelivered, sumDelivered);
            }
          }
        }
      } catch (metaErr: any) {
        this.logger.warn(`Meta official analytics fetch warning: ${metaErr.message}`);
      }

      return {
        conversations: formattedConvs,
        messagesByConvId,
        metrics: {
          totalOutbound: metaOfficialSent,
          totalDelivered: metaOfficialDelivered,
          totalInbound,
          marketingDelivered,
          serviceDelivered,
          utilityDelivered,
          marketingCostINR,
          totalCostINR: marketingCostINR,
        },
      };
    } catch (e: any) {
      this.logger.error(`Failed to get live messaging ledger: ${e.message}`);
      return {
        conversations: [],
        messagesByConvId: {},
        metrics: { totalOutbound: 0, totalDelivered: 0, totalInbound: 0 },
      };
    }
  }

  /**
   * The same figures WhatsApp Manager shows under Insights > "Message delivery insights", read from
   * Meta's own reports so they match it. Never throws: when Meta cannot be reached the caller gets
   * `available: false` and falls back to its own estimates.
   */
  async getMetaInsights(daysInput?: unknown): Promise<MetaInsightsResult | MetaInsightsUnavailable> {
    const days = clampDays(daysInput);
    const wabaId = this.config.get<string>('META_WABA_ID') || '1845046976654799';
    const systemToken = this.config.get<string>('META_SYSTEM_USER_TOKEN');
    // pricing_analytics needs a recent Graph version; kept separate from the version used elsewhere.
    const apiVersion = this.config.get<string>('META_INSIGHTS_API_VERSION') || 'v25.0';

    if (!systemToken || !wabaId) {
      return { available: false, days, reason: 'not_configured' };
    }

    // Same days WhatsApp Manager uses: whole calendar days ending yesterday (0 = today so far).
    const offsetMinutes = Number(this.config.get<string>('META_INSIGHTS_UTC_OFFSET_MINUTES') ?? 330) || 330;
    const { start, end } = buildWindow(Math.floor(Date.now() / 1000), days, offsetMinutes);
    const base = `https://graph.facebook.com/${apiVersion}/${wabaId}`;
    const headers = { Authorization: `Bearer ${systemToken}` };

    try {
      const [analyticsRes, pricingRes, received] = await Promise.all([
        fetch(`${base}?fields=analytics.start(${start}).end(${end}).granularity(DAY)`, { headers }),
        fetch(
          `${base}?fields=pricing_analytics.start(${start}).end(${end}).granularity(DAILY).dimensions(PRICING_CATEGORY,PRICING_TYPE)`,
          { headers },
        ),
        this.prisma.message.count({
          where: {
            direction: 'INBOUND',
            createdAt: { gte: new Date(start * 1000), lte: new Date(end * 1000) },
          },
        }),
      ]);

      if (!analyticsRes.ok || !pricingRes.ok) {
        // Log Meta's status only, never the request headers or token.
        this.logger.warn(
          `Meta insights request failed (analytics ${analyticsRes.status}, pricing_analytics ${pricingRes.status})`,
        );
        return { available: false, days, reason: 'meta_error' };
      }

      const analyticsJson: any = await analyticsRes.json();
      const pricingJson: any = await pricingRes.json();
      const { sent, delivered } = sumMessageAnalytics(analyticsJson?.analytics?.data_points);

      return {
        available: true,
        days,
        startDay: localDay(start, offsetMinutes),
        endDay: localDay(end, offsetMinutes),
        sent,
        delivered,
        received,
        pricing: groupPricing(pricingJson?.pricing_analytics?.data),
      };
    } catch (e: any) {
      this.logger.warn(`Meta insights fetch failed: ${e?.message ?? e}`);
      return { available: false, days, reason: 'meta_error' };
    }
  }

  /**
   * Sends a photo, video, audio file or document through Meta's official media upload: the file is uploaded to Meta,
   * then sent by its media id. Like any free-form reply this only reaches the customer inside the 24-hour window.
   */
  async sendMediaMessage(dto: { to: string; dataUrl: string; fileName?: string; caption?: string }) {
    const phoneNumberId = this.config.get<string>('META_PHONE_NUMBER_ID') || '1268849126320372';
    const systemToken = this.config.get<string>('META_SYSTEM_USER_TOKEN');
    const apiVersion = this.config.get<string>('META_GRAPH_API_VERSION') || 'v21.0';

    let formattedTo = String(dto.to || '').replace(/[^\d]/g, '');
    if (formattedTo.length === 10) {
      formattedTo = '91' + formattedTo;
    }
    if (formattedTo === '918655851749') {
      return { success: false, error: 'Meta API restriction: Cannot send a message to your own WABA sender number.' };
    }

    const file = parseDataUrl(dto.dataUrl);
    if (!file || file.bytes.length === 0) {
      return { success: false, error: 'The attached file could not be read.' };
    }
    const kind = outboundKindForMime(file.mime);
    if (file.bytes.length > MAX_MEDIA_BYTES[kind]) {
      const mb = Math.round(MAX_MEDIA_BYTES[kind] / (1024 * 1024));
      return { success: false, error: `This ${kind} is too large. WhatsApp allows up to ${mb} MB.` };
    }
    const fileName = (dto.fileName || 'attachment').slice(0, 200);

    try {
      // 1. Upload the file to Meta
      const form = new FormData();
      form.append('messaging_product', 'whatsapp');
      form.append('type', file.mime);
      form.append('file', new Blob([new Uint8Array(file.bytes)], { type: file.mime }), fileName);
      const uploadRes = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/media`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${systemToken}` },
        body: form,
      });
      const uploadData: any = await uploadRes.json().catch(() => ({}));
      if (!uploadRes.ok || !uploadData.id) {
        this.logger.error(`Meta media upload failed (${uploadRes.status}): ${JSON.stringify(uploadData)}`);
        return { success: false, error: uploadData.error?.message || `Meta media upload error ${uploadRes.status}` };
      }
      const mediaId: string = uploadData.id;
      // Keep our own copy so the chat can show it even after Meta deletes theirs.
      await this.writeMediaCache(mediaId, file.bytes, file.mime);

      // 2. Send it
      const caption = dto.caption?.trim() || undefined;
      const part: any = { id: mediaId };
      if (caption && kind !== 'audio') part.caption = caption;
      if (kind === 'document') part.filename = fileName;
      const payload = { messaging_product: 'whatsapp', recipient_type: 'individual', to: formattedTo, type: kind, [kind]: part };

      this.logger.log(`Submitting ${kind} message to +${formattedTo}...`);
      const res = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${systemToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        this.logger.error(`Meta media send failed (${res.status}): ${JSON.stringify(data)}`);
        return { success: false, error: data.error?.message || `Meta API error ${res.status}`, mediaId, mediaType: kind, mimeType: file.mime, fileName };
      }
      return {
        success: true,
        messageId: data.messages?.[0]?.id || `wmid.${Date.now()}`,
        mediaId,
        mediaType: kind,
        mimeType: file.mime,
        fileName,
        fileSize: file.bytes.length,
      };
    } catch (err: any) {
      this.logger.error(`Meta media send exception: ${err.message}`);
      return { success: false, error: err.message };
    }
  }

  private mediaCacheDir() {
    return this.config.get<string>('MEDIA_CACHE_DIR') || path.join(process.cwd(), 'media-cache');
  }

  // Media ids are Meta's digits; anything else is never used as a file name.
  private mediaCachePaths(mediaId: string) {
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(mediaId) || mediaId.startsWith('.')) return null;
    const dir = this.mediaCacheDir();
    return { dir, data: path.join(dir, `${mediaId}.bin`), meta: path.join(dir, `${mediaId}.json`) };
  }

  private async writeMediaCache(mediaId: string, buffer: Buffer, contentType: string) {
    const p = this.mediaCachePaths(mediaId);
    if (!p) return;
    try {
      await fs.mkdir(p.dir, { recursive: true });
      await fs.writeFile(p.data, buffer);
      await fs.writeFile(p.meta, JSON.stringify({ contentType }));
    } catch (e: any) {
      this.logger.warn(`Could not save media ${mediaId} to the local cache: ${e.message}`);
    }
  }

  private async readMediaCache(mediaId: string): Promise<{ buffer: Buffer; contentType: string } | null> {
    const p = this.mediaCachePaths(mediaId);
    if (!p) return null;
    try {
      const [buffer, meta] = await Promise.all([fs.readFile(p.data), fs.readFile(p.meta, 'utf8')]);
      return { buffer, contentType: JSON.parse(meta).contentType || 'application/octet-stream' };
    } catch {
      return null;
    }
  }

  async getMediaStream(mediaId: string): Promise<{ buffer: Buffer; contentType: string }> {
    const cached = await this.readMediaCache(mediaId);
    if (cached) return cached;

    const systemToken = this.config.get<string>('META_SYSTEM_USER_TOKEN');
    const apiVersion = this.config.get<string>('META_GRAPH_API_VERSION') || 'v21.0';
    if (!systemToken) {
      throw new Error('Meta API system user token is not configured');
    }

    // 1. Fetch media URL from Meta Graph API
    const metaRes = await fetch(`https://graph.facebook.com/${apiVersion}/${mediaId}`, {
      headers: { Authorization: `Bearer ${systemToken}` },
    });
    if (!metaRes.ok) {
      const errText = await metaRes.text();
      throw new Error(`Meta Graph API media query failed: ${errText}`);
    }

    const metaData: any = await metaRes.json();
    const downloadUrl = metaData.url;
    if (!downloadUrl) {
      throw new Error('No media download URL returned from Meta Graph API');
    }

    // 2. Fetch binary media using Authorization header
    const binRes = await fetch(downloadUrl, {
      headers: { Authorization: `Bearer ${systemToken}` },
    });
    if (!binRes.ok) {
      throw new Error(`Failed to download media binary from Meta: ${binRes.statusText}`);
    }

    const arrayBuf = await binRes.arrayBuffer();
    const media = {
      buffer: Buffer.from(arrayBuf),
      contentType: metaData.mime_type || 'application/octet-stream',
    };
    await this.writeMediaCache(mediaId, media.buffer, media.contentType);
    return media;
  }
}
