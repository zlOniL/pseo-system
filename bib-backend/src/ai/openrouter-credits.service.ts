import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Subject } from 'rxjs';

export type OpenRouterCreditsBalance = {
  totalCredits: number;
  totalUsage: number;
  balance: number;
};

type OpenRouterCreditsResponse = {
  data?: {
    total_credits?: unknown;
    total_usage?: unknown;
  };
};

@Injectable()
export class OpenRouterCreditsService {
  private readonly logger = new Logger(OpenRouterCreditsService.name);
  private readonly creditsUrl = 'https://openrouter.ai/api/v1/credits';
  private readonly updates = new Subject<OpenRouterCreditsBalance>();
  readonly balanceUpdates = this.updates.asObservable();
  private refreshSequence = 0;
  private lastPublishedRefresh = 0;

  async refreshAfterQueueItem(): Promise<void> {
    const refresh = ++this.refreshSequence;
    try {
      const balance = await this.getBalance();
      if (refresh > this.lastPublishedRefresh) {
        this.lastPublishedRefresh = refresh;
        this.updates.next(balance);
      }
    } catch (error) {
      this.logger.warn(
        `Falha ao atualizar o saldo da OpenRouter após item da fila: ${(error as Error).message}`,
      );
    }
  }

  async getBalance(): Promise<OpenRouterCreditsBalance> {
    const managementKey = process.env.OPENROUTER_MANAGEMENT_KEY?.trim();
    if (!managementKey) {
      throw new ServiceUnavailableException(
        'OPENROUTER_MANAGEMENT_KEY nao configurada no backend',
      );
    }

    let response: Response;
    try {
      response = await fetch(this.creditsUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${managementKey}` },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new BadGatewayException(
        'Nao foi possivel consultar os creditos da OpenRouter',
      );
    }

    if (!response.ok) {
      throw new BadGatewayException(
        'Nao foi possivel consultar os creditos da OpenRouter',
      );
    }

    let payload: OpenRouterCreditsResponse;
    try {
      payload = (await response.json()) as OpenRouterCreditsResponse;
    } catch {
      throw new BadGatewayException(
        'A OpenRouter retornou uma resposta de creditos invalida',
      );
    }

    const totalCredits = payload.data?.total_credits;
    const totalUsage = payload.data?.total_usage;
    if (
      typeof totalCredits !== 'number' ||
      !Number.isFinite(totalCredits) ||
      typeof totalUsage !== 'number' ||
      !Number.isFinite(totalUsage)
    ) {
      throw new BadGatewayException(
        'A OpenRouter retornou uma resposta de creditos invalida',
      );
    }

    return {
      totalCredits,
      totalUsage,
      balance: totalCredits - totalUsage,
    };
  }
}
