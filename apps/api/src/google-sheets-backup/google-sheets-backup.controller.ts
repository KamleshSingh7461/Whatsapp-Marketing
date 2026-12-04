import { Body, Controller, Get, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { GoogleSheetsBackupService } from './google-sheets-backup.service';

@Controller('backup/google-sheets')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
export class GoogleSheetsBackupController {
  constructor(private readonly backup: GoogleSheetsBackupService) {}

  @Get()
  getStatus() {
    return this.backup.getStatus();
  }

  @Patch()
  updateConfig(@Body() body: any) {
    return this.backup.updateConfig(body || {});
  }

  @Post('create-sheet')
  createSheet(
    @Body() body: { title?: string; shareWithEmail?: string; driveFolderId?: string },
  ) {
    return this.backup.createSpreadsheetAndSync(body);
  }

  @Post('sync')
  syncNow() {
    return this.backup.syncNow('MANUAL');
  }

  @Get('logs')
  getLogs(@Query('limit') limit?: string) {
    return this.backup.getLogs(limit);
  }
}
