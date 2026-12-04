import { Body, Controller, Get, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { EmailBackupService } from './email-backup.service';

@Controller('backup/email')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
export class EmailBackupController {
  constructor(private readonly backup: EmailBackupService) {}

  @Get()
  getStatus() {
    return this.backup.getStatus();
  }

  @Patch()
  updateConfig(@Body() body: any) {
    return this.backup.updateConfig(body || {});
  }

  @Post('send-now')
  sendNow() {
    return this.backup.sendNow('MANUAL');
  }

  @Get('logs')
  getLogs(@Query('limit') limit?: string) {
    return this.backup.getLogs(limit);
  }
}
