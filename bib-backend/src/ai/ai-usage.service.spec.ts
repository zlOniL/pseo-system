import { SupabaseService } from '../common/supabase.service';
import { AiUsageService } from './ai-usage.service';

describe('AiUsageService', () => {
  it('prices cached input at the configured discounted rate', () => {
    const service = new AiUsageService({} as SupabaseService);
    const estimate = (
      service as unknown as {
        estimateCost: (event: {
          inputTokens: number;
          outputTokens: number;
          cachedTokens: number;
        }) => { cost: number; cacheSavings: number };
      }
    ).estimateCost({
      inputTokens: 1_000,
      cachedTokens: 900,
      outputTokens: 200,
    });

    expect(estimate.cost).toBeCloseTo(0.0000348, 10);
    expect(estimate.cacheSavings).toBeCloseTo(0.0000324, 10);
  });

  it('keeps one cache session and persists the run summary on its content', async () => {
    const events: Array<Record<string, unknown>> = [];
    const updates: Array<{ table: string; values: Record<string, unknown> }> = [];
    const client = {
      from: (table: string) => ({
        insert: async (values: Record<string, unknown>) => {
          if (table === 'ai_usage_events') events.push(values);
          return { error: null };
        },
        select: () => ({
          eq: async () => ({ data: events, error: null }),
        }),
        update: (values: Record<string, unknown>) => ({
          eq: async () => {
            updates.push({ table, values });
            return { error: null };
          },
        }),
      }),
    };
    const service = new AiUsageService({ getClient: () => client } as never);

    const summary = await service.run(
      { kind: 'page', cacheScope: { site: 'site-1', service: 'service-1' } },
      async (runId) => {
        const sessionId = service.sessionIdForCurrentRun();
        expect(sessionId).toMatch(/^bib-page-/);
        await service.record({
          model: 'deepseek/deepseek-v4-flash',
          cost: 0.001234,
          inputTokens: 1_000,
          outputTokens: 200,
          reasoningTokens: 0,
          cachedTokens: 900,
          cacheWriteTokens: 0,
          durationMs: 50,
        });
        await service.record({
          operation: 'html_repair',
          model: 'deepseek/deepseek-v4-flash',
          cost: 0.000066,
          inputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          cachedTokens: 0,
          cacheWriteTokens: 0,
          durationMs: 20,
        });
        return service.completeForContent(runId, 'content-1');
      },
    );

    expect(events[0]).toEqual(
      expect.objectContaining({
        cached_tokens: 900,
        estimated_cost_usd: 0.001234,
        cost_source: 'openrouter',
        session_id: expect.any(String),
      }),
    );
    expect(summary.cost).toBeCloseTo(0.0013, 10);
    expect(summary).toMatchObject({
      calls: 2,
      cacheHitRate: 0.9,
      costSource: 'openrouter',
      models: ['deepseek/deepseek-v4-flash'],
    });
    expect(updates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: 'contents',
          values: expect.objectContaining({ ai_call_count: 2 }),
        }),
      ]),
    );
    const contentUpdate = updates.find((update) => update.table === 'contents');
    expect(Number(contentUpdate?.values.ai_cost_usd)).toBeCloseTo(0.0013, 10);
    expect(contentUpdate?.values).toMatchObject({
      ai_cost_source: 'openrouter',
      ai_models: ['deepseek/deepseek-v4-flash'],
    });
  });

  it('marks fallback and multiple models in a run with mixed cost sources', async () => {
    const events: Array<Record<string, unknown>> = [];
    const contentUpdates: Array<Record<string, unknown>> = [];
    const client = {
      from: (table: string) => ({
        insert: async (values: Record<string, unknown>) => {
          if (table === 'ai_usage_events') events.push(values);
          return { error: null };
        },
        select: () => ({ eq: async () => ({ data: events, error: null }) }),
        update: (values: Record<string, unknown>) => ({
          eq: async () => {
            if (table === 'contents') contentUpdates.push(values);
            return { error: null };
          },
        }),
      }),
    };
    const service = new AiUsageService({ getClient: () => client } as never);

    const summary = await service.run({ kind: 'page', cacheScope: 'mixed' }, async (runId) => {
      for (const [model, cost] of [
        ['deepseek/deepseek-v4-flash', 0.002],
        ['z-ai/glm-5.3-flash', undefined],
        ['z-ai/glm-5.3-flash', 0],
      ] as const) {
        await service.record({
          model,
          cost,
          inputTokens: 1_000,
          outputTokens: 200,
          reasoningTokens: 0,
          cachedTokens: 0,
          cacheWriteTokens: 0,
          durationMs: 10,
        });
      }
      return service.completeForContent(runId, 'content-2');
    });

    expect(events.map((event) => event.cost_source)).toEqual([
      'openrouter',
      'fallback',
      'openrouter',
    ]);
    expect(summary).toMatchObject({
      costSource: 'mixed',
      models: ['deepseek/deepseek-v4-flash', 'z-ai/glm-5.3-flash'],
    });
    expect(contentUpdates[0]).toMatchObject({
      ai_cost_source: 'mixed',
      ai_models: ['deepseek/deepseek-v4-flash', 'z-ai/glm-5.3-flash'],
    });
  });
});
