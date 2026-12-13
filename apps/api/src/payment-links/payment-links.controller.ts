import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { AuthenticatedUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { PaymentLinksService } from './payment-links.service';

// Payment links are for Support Agents (AGENT), Operations Admins (ADMIN) and the Super Admin (an ADMIN with
// isSuperAdmin). Marketers and Viewers get 403. Keep in step with the "payments" tab in ROLE_ALLOWED_TABS (apps/web/src/lib/permissions.ts).
@Controller('payment-links')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.AGENT)
export class PaymentLinksController {
  constructor(private readonly links: PaymentLinksService) {}

  @Get()
  list(@Query() q: { status?: string; q?: string; page?: string; pageSize?: string }) {
    return this.links.list(q ?? {});
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.links.get(id);
  }

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: any) {
    return this.links.create(user, body);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.links.cancel(user, id);
  }

  @Post(':id/resend')
  @HttpCode(200)
  resend(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() body: any) {
    return this.links.resend(user, id, body?.via);
  }

  @Post(':id/refresh')
  @HttpCode(200)
  refresh(@Param('id') id: string) {
    return this.links.refresh(id);
  }

  /** Test mode only (refused for real Razorpay links): simulates the customer paying. */
  @Post(':id/test-payment')
  @HttpCode(200)
  testPayment(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() body: any) {
    return this.links.mockPay(user, id, body?.amount);
  }
}
