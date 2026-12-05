import { Module } from '@nestjs/common';
import { AiService } from './ai.service';
import { AiUsageService } from './ai-usage.service';
import { AiModelController } from './ai-model.controller';

@Module({
  providers: [AiService, AiUsageService],
  controllers: [AiModelController],
  exports: [AiService, AiUsageService],
})
export class AiModule {}
