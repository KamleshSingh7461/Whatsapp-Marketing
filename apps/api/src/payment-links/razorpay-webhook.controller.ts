import { Body, Controller, ForbiddenException, Headers, HttpCode, Logger, Post, Req } from '@nestjs/common';
import { verifyRazorpaySignature } from './payment-links.logic';
import { PaymentLinksService } from './payment-links.service';

/**
 * Razorpay server-to-server webhook: POST /api/webhooks/razorpay. Public (Razorpay has no login), so every request
 * must carry x-razorpay-signature = HMAC-SHA256(raw body, RAZORPAY_WEBHOOK_SECRET); anything else gets 403.
 * main.ts keeps the raw bytes of this route's body in req.rawBody: the signature is over those exact bytes.
 */
@Controller('webhooks/razorpay')
export class RazorpayWebhookController {
  private readonly logger = new Logger('RazorpayWebhook');

  constructor(private readonly links: PaymentLinksService) {}

  @Post()
  @HttpCode(200)
  async receive(
    @Req() req: { rawBody?: Buffer },
    @Headers('x-razorpay-signature') signature: string | undefined,
    @Headers('x-razorpay-event-id') eventId: string | undefined,
    @Body() body: any,
  ) {
    if (!this.links.webhookSecret) {
      this.logger.error('Razorpay webhook refused: RAZORPAY_WEBHOOK_SECRET is not set');
      throw new ForbiddenException('Webhook secret is not configured');
    }
    if (!verifyRazorpaySignature(req.rawBody, signature, this.links.webhookSecret)) {
      this.logger.warn('Razorpay webhook refused: bad or missing signature');
      throw new ForbiddenException('Invalid signature');
    }
    return this.links.handleWebhook(body, eventId);
  }
}
