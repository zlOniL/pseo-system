import { Controller, Get, Sse, type MessageEvent } from '@nestjs/common';
import { map, merge, timer, type Observable } from 'rxjs';
import { OpenRouterCreditsService } from './openrouter-credits.service';

@Controller('ai/credits')
export class OpenRouterCreditsController {
  constructor(private readonly credits: OpenRouterCreditsService) {}

  @Get()
  getBalance() {
    return this.credits.getBalance();
  }

  @Sse('events')
  streamBalance(): Observable<MessageEvent> {
    return merge(
      this.credits.balanceUpdates.pipe(map((data) => ({ data }))),
      timer(0, 15_000).pipe(map(() => ({ type: 'heartbeat', data: {} }))),
    );
  }
}
