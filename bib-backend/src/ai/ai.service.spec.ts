import { AiService } from './ai.service';
import { AiUsageService } from './ai-usage.service';
import { aiModelSelection } from './ai-model-selection';

describe('AiService', () => {
  const originalKey = process.env.OPENROUTER_KEY;
  const originalModels = process.env.OPENROUTER_MODELS;
  const originalTimeout = process.env.OPENROUTER_TIMEOUT_MS;

  it('sends the model selected for this request to OpenRouter', async () => {
    process.env.OPENROUTER_KEY = 'test-key';
    process.env.OPENROUTER_MODELS = 'deepseek/deepseek-v4-flash';
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: 'resultado' } }] }), { status: 200 }),
    );

    await aiModelSelection.run('z-ai/glm-5.3-flash', () =>
      new AiService().generateText('system', 'user'),
    );

    const request = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(request.body)).model).toBe('z-ai/glm-5.3-flash');
  });
  afterEach(() => {
    jest.restoreAllMocks();
    restoreEnv('OPENROUTER_KEY', originalKey);
    restoreEnv('OPENROUTER_MODELS', originalModels);
    restoreEnv('OPENROUTER_TIMEOUT_MS', originalTimeout);
  });

  it('applies the configured timeout to every OpenRouter request', async () => {
    process.env.OPENROUTER_KEY = 'test-key';
    process.env.OPENROUTER_MODELS = 'test/model';
    process.env.OPENROUTER_TIMEOUT_MS = '25000';
    const signal = new AbortController().signal;
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(signal);
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'resultado' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    await expect(new AiService().generateText('system', 'user')).resolves.toBe(
      'resultado',
    );

    expect(timeout).toHaveBeenCalledWith(25_000);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ signal }),
    );
  });

  it('does not retry an ambiguous timeout while reading the response body', async () => {
    process.env.OPENROUTER_KEY = 'test-key';
    process.env.OPENROUTER_MODELS = 'test/model';
    jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      status: 200,
      text: jest.fn().mockRejectedValue(new Error('body timed out')),
    } as unknown as Response);

    await expect(
      new AiService().generateText('system', 'user'),
    ).rejects.toThrow('Falha de conexao com a IA');

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not retry OpenRouter timeout status 524', async () => {
    process.env.OPENROUTER_KEY = 'test-key';
    process.env.OPENROUTER_MODELS = 'test/model';
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('upstream timeout', { status: 524 }));

    await expect(
      new AiService().generateText('system', 'user'),
    ).rejects.toThrow('Todos os modelos de IA');

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('retries one safe transient server failure', async () => {
    process.env.OPENROUTER_KEY = 'test-key';
    process.env.OPENROUTER_MODELS = 'test/model';
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('server error', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'resultado' } }] }),
          { status: 200 },
        ),
      );

    await expect(new AiService().generateText('system', 'user')).resolves.toBe(
      'resultado',
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('retries an empty model response once and then returns its content', async () => {
    process.env.OPENROUTER_KEY = 'test-key';
    process.env.OPENROUTER_MODELS = 'test/model';
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'empty-request',
            model: 'test/model',
            choices: [
              {
                finish_reason: 'length',
                message: { content: '' },
              },
            ],
            usage: {
              completion_tokens: 100,
              completion_tokens_details: { reasoning_tokens: 100 },
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'resultado' } }] }),
          { status: 200 },
        ),
      );

    await expect(
      new AiService().generateText('system', 'user', {
        operation: 'html_section',
        sectionKey: 'intro',
      }),
    ).resolves.toBe('resultado');

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends the cache session and records cached-token usage', async () => {
    process.env.OPENROUTER_KEY = 'test-key';
    process.env.OPENROUTER_MODELS = 'deepseek/deepseek-v4-flash';
    const usage = {
      sessionIdForCurrentRun: jest.fn().mockReturnValue('bib-page-cache-key'),
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as AiUsageService;
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'request-1',
          model: 'deepseek/deepseek-v4-flash',
          openrouter_metadata: { provider_name: 'DeepSeek' },
          choices: [{ message: { content: 'resultado' } }],
          usage: {
            cost: 0.001234,
            prompt_tokens: 1000,
            completion_tokens: 200,
            prompt_tokens_details: { cached_tokens: 900 },
          },
        }),
        { status: 200 },
      ),
    );

    await new AiService(usage).generateText('system', 'user', {
      operation: 'html_section',
      sectionKey: 'intro',
    });

    const request = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(request.body))).toEqual(
      expect.objectContaining({ session_id: 'bib-page-cache-key' }),
    );
    expect(usage.record).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'html_section',
        sectionKey: 'intro',
        requestId: 'request-1',
        cost: 0.001234,
        inputTokens: 1000,
        outputTokens: 200,
        cachedTokens: 900,
      }),
    );
  });
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
