import { Module } from '@nestjs/common';
import { WhatsappIntegrationModule } from '../whatsapp-integration/whatsapp-integration.module';
import { BotEngineService } from './bot-engine.service';
import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';

@Module({
  imports: [WhatsappIntegrationModule],
  controllers: [LeadsController],
  providers: [BotEngineService, LeadsService],
  exports: [BotEngineService, LeadsService],
})
export class LeadsModule {}
