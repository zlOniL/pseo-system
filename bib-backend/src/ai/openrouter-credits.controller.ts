import { Controller, Get } from '@nestjs/common';
import { OpenRouterCreditsService } from './openrouter-credits.service';

@Controller('ai/credits')
export class OpenRouterCreditsController {
  constructor(private readonly credits: OpenRouterCreditsService) {}

  @Get()
  getBalance() {
    return this.credits.getBalance();
  }
}
