import { Module } from '@nestjs/common';
import { EmailBackupController } from './email-backup.controller';
import { EmailBackupService } from './email-backup.service';

@Module({
  controllers: [EmailBackupController],
  providers: [EmailBackupService],
  exports: [EmailBackupService],
})
export class EmailBackupModule {}
