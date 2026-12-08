import {
  BadGatewayException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OpenRouterCreditsService } from './openrouter-credits.service';

describe('OpenRouterCreditsService', () => {
  const originalKey = process.env.OPENROUTER_MANAGEMENT_KEY;

  afterEach(() => {
    jest.restoreAllMocks();
    restoreEnv('OPENROUTER_MANAGEMENT_KEY', originalKey);
  });

  it('returns total credits, usage and the calculated account balance', async () => {
    process.env.OPENROUTER_MANAGEMENT_KEY = 'management-test-key';
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          data: { total_credits: 100.5, total_usage: 25.75 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await expect(new OpenRouterCreditsService().getBalance()).resolves.toEqual({
      totalCredits: 100.5,
      totalUsage: 25.75,
      balance: 74.75,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/credits',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer management-test-key' },
      },
    );
  });

  it('preserves a negative balance when usage exceeds purchased credits', async () => {
    process.env.OPENROUTER_MANAGEMENT_KEY = 'management-test-key';
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ data: { total_credits: 10, total_usage: 12.5 } }),
        { status: 200 },
      ),
    );

    await expect(new OpenRouterCreditsService().getBalance()).resolves.toEqual({
      totalCredits: 10,
      totalUsage: 12.5,
      balance: -2.5,
    });
  });

  it('rejects a missing management key without contacting OpenRouter', async () => {
    delete process.env.OPENROUTER_MANAGEMENT_KEY;
    const fetchMock = jest.spyOn(global, 'fetch');

    await expect(
      new OpenRouterCreditsService().getBalance(),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps a non-successful OpenRouter response to a safe gateway error', async () => {
    process.env.OPENROUTER_MANAGEMENT_KEY = 'management-test-key';
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('sensitive upstream details', { status: 403 }));

    const promise = new OpenRouterCreditsService().getBalance();

    await expect(promise).rejects.toBeInstanceOf(BadGatewayException);
    await expect(promise).rejects.not.toThrow('sensitive upstream details');
  });

  it('maps a network failure to a safe gateway error', async () => {
    process.env.OPENROUTER_MANAGEMENT_KEY = 'management-test-key';
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('socket failed with secret context'));

    const promise = new OpenRouterCreditsService().getBalance();

    await expect(promise).rejects.toBeInstanceOf(BadGatewayException);
    await expect(promise).rejects.not.toThrow('secret context');
  });

  it.each([
    { total_credits: '100.5', total_usage: 25.75 },
    { total_credits: 100.5, total_usage: null },
    {},
  ])('rejects a malformed credits payload: %p', async (data) => {
    process.env.OPENROUTER_MANAGEMENT_KEY = 'management-test-key';
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ data }), { status: 200 }),
    );

    await expect(
      new OpenRouterCreditsService().getBalance(),
    ).rejects.toBeInstanceOf(BadGatewayException);
  });
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
