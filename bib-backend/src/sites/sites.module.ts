import { Module } from '@nestjs/common';
import { DatabaseModule } from '../common/database.module';
import { SitesController } from './sites.controller';
import { SitesService } from './sites.service';
import { FtpSiteConfigsService } from '../integrations/ftp-html/ftp-site-configs.service';
import { BasicFtpRemoteFileClientFactory } from '../integrations/ftp-html/basic-ftp-remote-file.client';

@Module({
  imports: [DatabaseModule],
  controllers: [SitesController],
  providers: [
    SitesService,
    FtpSiteConfigsService,
    BasicFtpRemoteFileClientFactory,
  ],
  exports: [SitesService],
})
export class SitesModule {}
