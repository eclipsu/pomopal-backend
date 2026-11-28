import { Module } from '@nestjs/common';
import { StatusController } from './status.controller';
import { StatusService } from './status.service';
import { PresenceModule } from '../presence/presence.module';
import { MailModule } from '../mail/mail.module';
import { StorageModule } from '../storage/storage.module';
import { UserModule } from '../user/user.module';
import { AdminGuard } from '../auth/guards/admin/admin.guard';

@Module({
  imports: [PresenceModule, MailModule, StorageModule, UserModule],
  controllers: [StatusController],
  providers: [StatusService, AdminGuard],
})
export class StatusModule {}
