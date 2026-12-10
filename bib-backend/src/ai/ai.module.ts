import { Module } from '@nestjs/common';
import { AiService } from './ai.service';
import { AiUsageService } from './ai-usage.service';
import { AiModelController } from './ai-model.controller';
import { OpenRouterCreditsController } from './openrouter-credits.controller';
import { OpenRouterCreditsService } from './openrouter-credits.service';

@Module({
  providers: [AiService, AiUsageService, OpenRouterCreditsService],
  controllers: [AiModelController, OpenRouterCreditsController],
  exports: [AiService, AiUsageService, OpenRouterCreditsService],
})
export class AiModule {}
