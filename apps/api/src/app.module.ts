import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { HealthController } from './health/health.controller';
import { AuthModule } from './auth/auth.module';
import { WhatsappIntegrationModule } from './whatsapp-integration/whatsapp-integration.module';
import { TemplatesModule } from './templates/templates.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { BillingModule } from './billing/billing.module';
import { MailModule } from './mail/mail.module';
import { InboxModule } from './inbox/inbox.module';
import { ContactsModule } from './contacts/contacts.module';
import { CampaignsModule } from './campaigns/campaigns.module';
import { AutomationsModule } from './automations/automations.module';
import { ReplyRulesModule } from './reply-rules/reply-rules.module';
import { LeadsModule } from './leads/leads.module';
import { GoogleSheetsBackupModule } from './google-sheets-backup/google-sheets-backup.module';
import { EmailBackupModule } from './email-backup/email-backup.module';
import { PaymentLinksModule } from './payment-links/payment-links.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['apps/api/.env', '.env', '../../.env'],
    }),
    PrismaModule,
    MailModule,
    InboxModule,
    ContactsModule,
    CampaignsModule,
    AutomationsModule,
    ReplyRulesModule,
    LeadsModule,
    GoogleSheetsBackupModule,
    EmailBackupModule,
    AuthModule,
    WhatsappIntegrationModule,
    TemplatesModule,
    WebhooksModule,
    BillingModule,
    PaymentLinksModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
