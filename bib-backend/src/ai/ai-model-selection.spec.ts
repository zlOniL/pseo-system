import { BadRequestException } from '@nestjs/common';
import { aiModelSelection } from './ai-model-selection';

describe('AI model selection', () => {
  const originalModels = process.env.OPENROUTER_MODELS;

  afterEach(() => {
    if (originalModels === undefined) delete process.env.OPENROUTER_MODELS;
    else process.env.OPENROUTER_MODELS = originalModels;
  });

  it('offers the configured model and GLM 5.3 Flash', () => {
    process.env.OPENROUTER_MODELS = 'deepseek/deepseek-v4-flash';
    expect(aiModelSelection.options()).toEqual({
      defaultModel: 'deepseek/deepseek-v4-flash',
      models: ['deepseek/deepseek-v4-flash', 'z-ai/glm-5.3-flash'],
    });
  });

  it('uses a selected model only inside its own async request', async () => {
    process.env.OPENROUTER_MODELS = 'deepseek/deepseek-v4-flash';
    await aiModelSelection.run('z-ai/glm-5.3-flash', async () => {
      await Promise.resolve();
      expect(aiModelSelection.current()).toBe('z-ai/glm-5.3-flash');
    });
    expect(aiModelSelection.current()).toBe('deepseek/deepseek-v4-flash');
  });

  it('rejects a model outside the offered list', () => {
    expect(() => aiModelSelection.run('other/model', () => null)).toThrow(
      BadRequestException,
    );
  });

  it('clears an inherited selection for a job without a chosen model', () => {
    aiModelSelection.run('z-ai/glm-5.3-flash', () => {
      expect(
        aiModelSelection.run(undefined, () => aiModelSelection.selected()),
      ).toBeUndefined();
    });
  });
});
