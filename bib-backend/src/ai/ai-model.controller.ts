import { Controller, Get } from '@nestjs/common';
import { aiModelSelection } from './ai-model-selection';

@Controller('ai/models')
export class AiModelController {
  @Get()
  options() {
    return aiModelSelection.options();
  }
}
