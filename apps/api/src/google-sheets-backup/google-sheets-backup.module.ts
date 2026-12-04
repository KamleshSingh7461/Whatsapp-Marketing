import { Module } from '@nestjs/common';
import { GoogleSheetsBackupController } from './google-sheets-backup.controller';
import { GoogleSheetsBackupService } from './google-sheets-backup.service';

@Module({
  controllers: [GoogleSheetsBackupController],
  providers: [GoogleSheetsBackupService],
  exports: [GoogleSheetsBackupService],
})
export class GoogleSheetsBackupModule {}
