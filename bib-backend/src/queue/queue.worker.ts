import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { QueueService, QueueItem } from './queue.service';
import { ServicesService, Service } from '../services/services.service';
import { GenerationService } from '../generation/generation.service';
import { TemplateEngineService } from '../template-engine/template-engine.service';
import { SectionAssemblerService } from '../service-templates/section-assembler.service';
import { ServiceTemplatesService } from '../service-templates/service-templates.service';
import { Content, ContentsService } from '../contents/contents.service';
import { SitesService } from '../sites/sites.service';
import { buildLocalKeyword } from '../common/location-preposition';
import { ServiceTemplatesController } from '../service-templates/service-templates.controller';
import { AiUsageService } from '../ai/ai-usage.service';
import { aiModelSelection } from '../ai/ai-model-selection';
import { queuedContent } from '../contents/queued-content';
import { deploymentPaused } from '../common/deployment-control';

const POLL_MS = 15_000;
const HEARTBEAT_MS = 15_000;
const MAX_RUNTIME_MS = 45 * 60_000;

@Injectable()
export class QueueWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueWorker.name);
  private isRunning = false;
  private stopping = false;
  private poll?: ReturnType<typeof setInterval>;

  constructor(
    private readonly queue: QueueService,
    private readonly services: ServicesService,
    private readonly generation: GenerationService,
    private readonly templateEngine: TemplateEngineService,
    private readonly assembler: SectionAssemblerService,
    private readonly serviceTemplates: ServiceTemplatesService,
    private readonly contents: ContentsService,
    private readonly sites: SitesService,
    private readonly templateGeneration: ServiceTemplatesController,
    private readonly aiUsage: AiUsageService,
  ) {}

  onModuleInit(): void {
    if (process.env.QUEUE_WORKER_ENABLED === 'false') {
      this.logger.log('Queue worker disabled by QUEUE_WORKER_ENABLED.');
      return;
    }

    this.poll = setInterval(() => void this.processQueue(), POLL_MS);
    this.poll.unref();
    void this.processQueue();
  }

  onModuleDestroy(): void {
    this.stopping = true;
    clearInterval(this.poll);
  }

  async processQueue(): Promise<void> {
    if (!this.isEnabled() || this.isRunning || this.stopping) return;
    this.isRunning = true;
    try {
      while (!this.stopping && this.isEnabled()) {
        const item = await this.queue.pickAndClaim();
        if (!item) break;
        await this.runClaim(item);
      }
    } catch (error) {
      this.logger.error(`Queue poll failed: ${this.userFacingError(error)}`);
    } finally {
      this.isRunning = false;
    }
  }

  private async runClaim(item: QueueItem): Promise<void> {
    const controller = new AbortController();
    const claim = { jobId: item.id, claimToken: item.claim_token!, signal: controller.signal };
    const deadline = setTimeout(
      () => controller.abort(new Error('O trabalho excedeu o prazo de execução.')),
      MAX_RUNTIME_MS,
    );
    deadline.unref();
    let renewing = false;
    const heartbeat = setInterval(async () => {
      if (renewing || this.stopping) return;
      renewing = true;
      try {
        if (!(await this.queue.heartbeat(item.id, claim.claimToken))) {
          controller.abort(new Error('A atribuição do trabalho expirou.'));
        }
      } catch (error) {
        this.logger.warn(`Queue heartbeat failed for ${item.id}: ${this.userFacingError(error)}`);
      } finally {
        renewing = false;
      }
    }, HEARTBEAT_MS);
    heartbeat.unref();

    try {
      const interrupted = new Promise<void>((resolve) => {
        claim.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      const work = queuedContent.run(claim, () =>
        item.job_type === 'template' ? this.processTemplateItem(item) : this.processItem(item),
      );
      await Promise.race([work, interrupted]);
      if (claim.signal.aborted) {
        this.logger.warn(`Queue job interrupted: ${item.id}`);
      }
    } finally {
      clearTimeout(deadline);
      clearInterval(heartbeat);
    }
  }

  private async processTemplateItem(item: QueueItem): Promise<void> {
    const startedAt = Date.now();
    try {
      if (item.content_id && item.template_id) {
        await this.queue.markDone(item.id, item.content_id, item.claim_token!, item.template_id);
        return;
      }
      const payload = item.payload;
      if (!payload) throw new Error('Job de template sem payload.');
      const result = await aiModelSelection.run(payload.ai_model, () =>
        this.templateGeneration.generateQueued(
          item.service_id,
          payload,
          item.template_id ?? undefined,
          { jobId: item.id, claimToken: item.claim_token! },
        ),
      );
      await this.queue.markDone(item.id, result.content.id, item.claim_token!, result.template.id);
      this.logger.log(
        `[PERF] template_job_done id=${item.id} template=${result.template.id} duration_ms=${Date.now() - startedAt}`,
      );
    } catch (err) {
      const msg = this.userFacingError(err);
      await this.queue.markFailed(item.id, msg, item.claim_token!);
      this.logger.error(
        `[PERF] template_job_failed id=${item.id} duration_ms=${Date.now() - startedAt} error=${msg}`,
      );
    }
  }

  private async processItem(item: QueueItem): Promise<void> {
    const mode = item.mode ?? 'ai';
    const startedAt = Date.now();
    this.logger.log(
      `[PERF] queue_item_start id=${item.id} mode=${mode} city=${item.city}`,
    );
    try {
      if (item.content_id) {
        await this.queue.markDone(item.id, item.content_id, item.claim_token!);
        return;
      }

      const city = item.city;
      if (!city) throw new Error('Job de pagina sem cidade.');
      const service = await this.services.findById(item.service_id);
      const mainKeyword = buildLocalKeyword(service.name, city);
      const site = service.site_id
        ? await this.sites.findById(service.site_id)
        : null;

      this.logger.log(`Processing [${mode}]: ${mainKeyword}`);

      const existing = await this.contents.findByServiceAndCity(
        service.id,
        city,
      );

      // A published page is already the final result for this locality.
      // Keep it intact if the city is accidentally queued again.
      const published = existing.find(
        (content) => !content.is_template && content.status === 'published',
      );
      if (published && !item.payload?.recreate) {
        await this.queue.markDone(item.id, published.id, item.claim_token!);
        this.logger.log(
          `Skipped regeneration for published content ${published.id} at ${city}`,
        );
        return;
      }

      const content = await aiModelSelection.run(item.payload?.ai_model, () =>
        this.aiUsage.withQueueClaim(
          { jobId: item.id, claimToken: item.claim_token! },
          () => this.generateContentForItem(
            item, mode, service, mainKeyword,
            site?.integration_type === 'whitelabel_api',
          ),
        ),
      );

      await this.queue.markDone(item.id, content.id, item.claim_token!);
      this.logger.log(
        `[PERF] queue_item_done id=${item.id} mode=${mode} city=${item.city} content=${content.id} duration_ms=${Date.now() - startedAt}`,
      );
    } catch (err) {
      const msg = this.userFacingError(err);
      await this.queue.markFailed(item.id, msg, item.claim_token!);
      this.logger.error(
        `[PERF] queue_item_failed id=${item.id} mode=${mode} city=${item.city} duration_ms=${Date.now() - startedAt} error=${msg}`,
      );
    }
  }

  private async generateContentForItem(
    item: QueueItem,
    mode: 'ai' | 'template' | 'library' | 'hybrid',
    service: Service,
    mainKeyword: string,
    isWhitelabelApiSite: boolean,
  ): Promise<Content> {
    if (
      mode === 'hybrid' ||
      mode === 'library' ||
      (mode === 'template' && isWhitelabelApiSite)
    ) {
      return this.assembler.assemble({
        service,
        city: item.city!,
        serviceId: service.id,
        mode: mode === 'hybrid' ? 'hybrid' : 'library',
        hybridState: item.hybrid_state ?? undefined,
        checkpoint:
          mode === 'hybrid'
            ? (state) => this.queue.saveHybridState(item.id, item.claim_token!, state)
            : undefined,
      });
    }

    if (mode === 'template') {
      const templateHtml = item.template_id
        ? ((await this.serviceTemplates.findById(item.template_id)).html ??
          undefined)
        : undefined;

      return this.templateEngine.generate({
        service,
        city: item.city!,
        templateHtml,
      });
    }

    return this.generation.generate({
      main_keyword: mainKeyword,
      service: service.name,
      city: item.city!,
      video_url: service.video_url ?? undefined,
      images: service.images.length ? service.images : undefined,
      related_services: service.related_services.length
        ? service.related_services
        : undefined,
      service_notes: service.service_notes ?? undefined,
      tone: service.tone ?? undefined,
      min_words: service.min_words,
      service_id: service.id,
      site_id: service.site_id ?? undefined,
    });
  }

  private isEnabled(): boolean {
    return process.env.QUEUE_WORKER_ENABLED !== 'false' && !deploymentPaused();
  }

  private userFacingError(err: unknown): string {
    const message = (err as Error).message || String(err);
    if (/fetch failed/i.test(message)) {
      return 'Falha de conexao com uma API externa. Tente novamente; se persistir, verifique rede, dominio do site e chaves configuradas.';
    }
    return message;
  }
}
