import { Module } from '@nestjs/common';
import { PaymentLinksController } from './payment-links.controller';
import { PaymentLinksService } from './payment-links.service';
import { RazorpayWebhookController } from './razorpay-webhook.controller';

@Module({
  controllers: [PaymentLinksController, RazorpayWebhookController],
  providers: [PaymentLinksService],
})
export class PaymentLinksModule {}
