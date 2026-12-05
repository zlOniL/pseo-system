import { BadRequestException } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';

const GLM_MODEL = 'z-ai/glm-5.3-flash';

class AiModelSelection {
  private readonly storage = new AsyncLocalStorage<string | undefined>();

  options(): { defaultModel: string; models: string[] } {
    const configured = (process.env.OPENROUTER_MODELS ?? '')
      .split(',')
      .map((model) => model.trim())
      .filter(Boolean);
    const models = [
      ...new Set([
        ...(configured.length ? configured : ['openrouter/owl-alpha']),
        GLM_MODEL,
      ]),
    ];
    return { defaultModel: models[0], models };
  }

  current(): string {
    return this.storage.getStore() ?? this.options().defaultModel;
  }

  selected(): string | undefined {
    return this.storage.getStore();
  }

  run<T>(model: string | undefined | null, work: () => T): T {
    if (!model) return this.storage.run(undefined, work);
    if (!this.options().models.includes(model)) {
      throw new BadRequestException(
        'Modelo de IA inválido. Selecione um modelo disponível.',
      );
    }
    return this.storage.run(model, work);
  }
}

export const aiModelSelection = new AiModelSelection();
