import { queuedContent } from '../contents/queued-content';
import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AiUsageCall, AiUsageService } from './ai-usage.service';
import { aiModelSelection } from './ai-model-selection';

class RateLimitError extends Error {}
class TransientAiError extends Error {}
class EmptyAiResponseError extends Error {}

type OpenRouterResponse = {
  id?: string;
  model?: string;
  openrouter_metadata?: {
    provider_name?: string;
    provider?: string;
  };
  choices?: Array<{
    finish_reason?: string;
    native_finish_reason?: string;
    message?: {
      content?: string;
    };
  }>;
  usage?: {
    cost?: number;
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
    prompt_tokens_details?: {
      cached_tokens?: number;
      cache_write_tokens?: number;
    };
  };
};

type OpenRouterHttpResult = {
  response: Response;
  body: string;
};
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private callSequence = 0;
  private readonly openRouterUrl =
    'https://openrouter.ai/api/v1/chat/completions';
  private readonly exhaustedUntil = new Map<string, number>();

  constructor(private readonly usage?: AiUsageService) {}

  private getModels(): string[] {
    const selected = aiModelSelection.selected();
    if (selected) return [selected];
    const list = process.env.OPENROUTER_MODELS;
    if (list) {
      return list
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean);
    }

    return ['openrouter/owl-alpha'];
  }

  private getMaxTokens(): number {
    const value = Number(process.env.OPENROUTER_MAX_TOKENS);
    return Number.isFinite(value) && value > 0 ? value : 65536;
  }

  private getRequestTimeoutMs(): number {
    const value = Number(process.env.OPENROUTER_TIMEOUT_MS);
    return Number.isFinite(value) && value > 0 ? value : 300_000;
  }
  private isExhausted(model: string): boolean {
    const until = this.exhaustedUntil.get(model);
    return until !== undefined && Date.now() < until;
  }

  private markExhausted(model: string): void {
    const now = new Date();
    const midnight = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
    );
    this.exhaustedUntil.set(model, midnight.getTime());
    this.logger.warn(
      `Model ${model} rate-limited - suspended until ${midnight.toISOString()}`,
    );
  }

  async generateText(
    systemPrompt: string,
    userPrompt: string,
    usageCall: AiUsageCall = {},
  ): Promise<string> {
    const callId = ++this.callSequence;
    const startedAt = Date.now();
    this.logger.log(
      `[PERF] ai_call_start id=${callId} operation=${usageCall.operation ?? 'unknown'} section=${usageCall.sectionKey ?? 'unknown'} attempt=${usageCall.attempt ?? 1} models=${this.getModels().join(',')}`,
    );
    if (!process.env.OPENROUTER_KEY) {
      this.logger.error(
        `[PERF] ai_call_failed id=${callId} duration_ms=${Date.now() - startedAt} reason=missing_key`,
      );
      throw new ServiceUnavailableException(
        'OPENROUTER_KEY nao configurada no backend',
      );
    }

    const available = this.getModels().filter((m) => !this.isExhausted(m));

    if (available.length === 0) {
      this.logger.error(
        `[PERF] ai_call_failed id=${callId} duration_ms=${Date.now() - startedAt} reason=all_models_exhausted`,
      );
      throw new ServiceUnavailableException(
        'OpenRouter 429: todos os modelos de IA estao temporariamente esgotados',
      );
    }

    let sawRateLimit = false;

    for (const model of available) {
      let emptyResponseAttempt = 0;
      while (emptyResponseAttempt < 2) {
        try {
          const result = await this.tryModel(
            model,
            systemPrompt,
            userPrompt,
            usageCall,
          );
          this.logger.log(
            `[PERF] ai_call_done id=${callId} model=${model} duration_ms=${Date.now() - startedAt} output_chars=${result.length}`,
          );
          return result;
        } catch (err) {
          if (err instanceof EmptyAiResponseError) {
            emptyResponseAttempt += 1;
            this.logger.warn(
              `[PERF] ai_empty_response id=${callId} model=${model} operation=${usageCall.operation ?? 'unknown'} section=${usageCall.sectionKey ?? 'unknown'} attempt=${emptyResponseAttempt}/2 details=${err.message}`,
            );
            if (emptyResponseAttempt < 2) continue;
            break;
          }
          if (err instanceof RateLimitError) {
            sawRateLimit = true;
            this.markExhausted(model);
            break;
          }
          if (err instanceof TransientAiError) {
            this.logger.warn(
              `Modelo ${model} falhou temporariamente; tentando proximo modelo se existir.`,
            );
            break;
          }
          this.logger.error(
            `[PERF] ai_call_failed id=${callId} model=${model} operation=${usageCall.operation ?? 'unknown'} section=${usageCall.sectionKey ?? 'unknown'} duration_ms=${Date.now() - startedAt} reason=${this.compactError((err as Error).message)}`,
          );
          throw err;
        }
      }
    }

    this.logger.error(
      `[PERF] ai_call_failed id=${callId} duration_ms=${Date.now() - startedAt} reason=${sawRateLimit ? 'rate_limit' : 'transient_models_failed'}`,
    );
    throw new ServiceUnavailableException(
      sawRateLimit
        ? 'OpenRouter 429: todos os modelos de IA atingiram o limite'
        : 'Todos os modelos de IA disponiveis falharam temporariamente',
    );
  }

  async callOpenRouter(
    systemPrompt: string,
    userPrompt: string,
  ): Promise<string> {
    return this.generateText(systemPrompt, userPrompt);
  }

  private async tryModel(
    model: string,
    systemPrompt: string,
    userPrompt: string,
    usageCall: AiUsageCall,
  ): Promise<string> {
    const startedAt = Date.now();
    this.logger.log(`Calling OpenRouter model: ${model}`);

    const { response, body } = await this.fetchWithTransientRetry(
      this.openRouterUrl,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.OPENROUTER_KEY}`,
          'Content-Type': 'application/json',
          'X-OpenRouter-Metadata': 'enabled',
        },
        body: JSON.stringify({
          model,
          ...(this.usage?.sessionIdForCurrentRun()
            ? { session_id: this.usage.sessionIdForCurrentRun() }
            : {}),
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          max_tokens: this.getMaxTokens(),
        }),
      },
      model,
    );

    if (response.status === 429) {
      this.logger.warn(`Rate limit em ${model}: ${body}`);
      throw new RateLimitError();
    }

    if (!response.ok) {
      this.logger.error(
        `OpenRouter error ${response.status} (${model}): ${body}`,
      );
      if (response.status >= 500 || response.status === 408) {
        throw new TransientAiError(this.compactError(body));
      }
      if (response.status === 401 || response.status === 403) {
        throw new BadRequestException(
          `OpenRouter ${response.status}: verifique a OPENROUTER_KEY e as permissoes da conta`,
        );
      }
      throw new BadRequestException(
        `OpenRouter ${response.status}: ${this.compactError(body)}`,
      );
    }

    const data = JSON.parse(body) as OpenRouterResponse;
    const choice = data.choices?.[0];
    const content = choice?.message?.content ?? '';

    await this.usage?.record({
      ...usageCall,
      model: data.model ?? model,
      provider:
        data.openrouter_metadata?.provider_name ??
        data.openrouter_metadata?.provider,
      requestId: data.id,
      cost: data.usage?.cost,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      reasoningTokens:
        data.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
      cachedTokens: data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      cacheWriteTokens:
        data.usage?.prompt_tokens_details?.cache_write_tokens ?? 0,
      durationMs: Date.now() - startedAt,
    });

    if (!content.trim()) {
      throw new EmptyAiResponseError(
        `request_id=${data.id ?? 'unknown'} provider=${data.openrouter_metadata?.provider_name ?? data.openrouter_metadata?.provider ?? 'unknown'} finish_reason=${choice?.finish_reason ?? 'unknown'} native_finish_reason=${choice?.native_finish_reason ?? 'unknown'} completion_tokens=${data.usage?.completion_tokens ?? 'unknown'} reasoning_tokens=${data.usage?.completion_tokens_details?.reasoning_tokens ?? 'unknown'}`,
      );
    }

    if (choice?.finish_reason === 'length') {
      this.logger.warn(
        `OpenRouter truncated output for ${model}: finish_reason=length native_finish_reason=${choice.native_finish_reason ?? 'unknown'}`,
      );
    }

    return this.stripMarkdown(content);
  }

  private async fetchWithTransientRetry(
    url: string,
    init: RequestInit,
    model: string,
  ): Promise<OpenRouterHttpResult> {
    const maxAttempts = 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const attemptStartedAt = Date.now();
      let response: Response;
      try {
        await this.usage?.reserveCurrentQueueCall?.();
        const providerTimeout = AbortSignal.timeout(this.getRequestTimeoutMs());
        const queueSignal = queuedContent.getStore()?.signal;
        response = await fetch(url, {
          ...init,
          signal: queueSignal ? AbortSignal.any([providerTimeout, queueSignal]) : providerTimeout,
        });
        const body = await response.text();
        this.logger.log(
          `[PERF] ai_http_attempt model=${model} attempt=${attempt}/${maxAttempts} status=${response.status} duration_ms=${Date.now() - attemptStartedAt}`,
        );
        const retryable = response.status >= 500 && response.status !== 524;
        if (!retryable || attempt === maxAttempts) {
          return { response, body };
        }
        this.logger.warn(
          `OpenRouter transient ${response.status} (${model}) attempt ${attempt}/${maxAttempts}: ${this.compactError(body)}`,
        );
      } catch (err) {
        const detail = (err as Error).message || 'falha de rede';
        this.logger.warn(
          `OpenRouter network error (${model}) attempt ${attempt}/${maxAttempts}: ${detail}`,
        );
        if (
          attempt === maxAttempts ||
          /timeout|timed out|abort/i.test(detail)
        ) {
          throw new ServiceUnavailableException(
            `Falha de conexao com a IA. Tente novamente; se persistir, verifique a rede e a OPENROUTER_KEY. Detalhe: ${detail}`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
    throw new ServiceUnavailableException(
      'Falha de conexao com a IA. Tente novamente em instantes.',
    );
  }

  private compactError(error: string): string {
    return error.replace(/\s+/g, ' ').trim().slice(0, 1200);
  }

  private stripMarkdown(raw: string): string {
    return raw
      .replace(/^```[a-z0-9_-]*\s*/i, '')
      .replace(/\s*```\s*$/, '')
      .trim();
  }
}
