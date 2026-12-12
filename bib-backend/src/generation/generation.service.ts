import {
  BadRequestException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { AiService } from '../ai/ai.service';
import { AiUsageService } from '../ai/ai-usage.service';
import { parse } from 'node-html-parser';
import { ValidationService } from '../validation/validation.service';
import { ContentsService, Content } from '../contents/contents.service';
import { ContentSectionsService } from '../contents/content-sections.service';
import { buildPrompt } from './prompt.builder';
import { slugify } from '../common/slug';
import { buildLocalKeyword } from '../common/location-preposition';
import { injectImages } from '../common/image-injector';
import { normalizeGeneratedHeadings } from '../common/heading-normalizer';
import { LocalityLinksService } from '../cities/locality-links.service';
import { parseHtmlSections } from '../service-templates/html-section-parser';
import { GenerateDto } from './dto/generate.dto';
import { RegenerateDto } from './dto/regenerate.dto';
import { SitesService } from '../sites/sites.service';
import { WhitelabelContentService } from '../integrations/whitelabel-api/whitelabel-content.service';
import { buildExternalSlug } from '../integrations/whitelabel-api/whitelabel-json';
import { formatWhitelabelGenerationIssue } from '../integrations/whitelabel-api/whitelabel.types';
import { Service } from '../services/services.service';
import { PromptContextService } from '../prompt-context/prompt-context.service';
import { PromptContext } from '../prompt-context/prompt-context.types';
import { FtpHtmlContentService } from '../integrations/ftp-html/ftp-html-content.service';
import { ServicesService } from '../services/services.service';
import { runWithConcurrency } from '../common/run-with-concurrency';
import {
  HtmlSectionKey,
  SECTION_KEYS,
  SectionKey,
} from '../service-templates/service-templates.types';
import {
  buildWpSectionExpansionPrompt,
  buildWpSectionPrompt,
} from './wp-section-prompt.builder';
import {
  finalMaximumWords,
  finalMinimumWords,
  getSectionVolumeConfig,
  sectionMaximumWords,
  sectionMinimumWords,
  sectionTargetWords,
} from './section-volume-policy';

@Injectable()
export class GenerationService {
  private readonly logger = new Logger(GenerationService.name);

  constructor(
    private readonly ai: AiService,
    private readonly validation: ValidationService,
    private readonly contents: ContentsService,
    private readonly contentSections: ContentSectionsService,
    private readonly sites: SitesService,
    private readonly whitelabelContent: WhitelabelContentService,
    private readonly promptContext: PromptContextService,
    private readonly localityLinks: LocalityLinksService,
    private readonly ftpHtmlContent: FtpHtmlContentService,
    @Inject(forwardRef(() => ServicesService))
    private readonly services: ServicesService,
    private readonly aiUsage?: AiUsageService,
  ) {}

  async generate(dto: GenerateDto): Promise<Content> {
    const aiUsage = this.aiUsage;
    if (!aiUsage) return this.generateInternal(dto);
    return aiUsage.run(
      { kind: 'page', cacheScope: this.cacheScope(dto) },
      async (runId) => {
        const content = await this.generateInternal(dto);
        const usage = await aiUsage.completeForContent(runId, content.id);
        return this.withUsage(content, usage);
      },
    );
  }

  private async generateInternal(dto: GenerateDto): Promise<Content> {
    const totalStartedAt = Date.now();
    this.logger.log(
      `[PERF] page_generation_start service=${dto.service} city=${dto.city ?? 'main'}`,
    );
    const site = dto.site_id ? await this.sites.findById(dto.site_id) : null;
    if (!site) {
      throw new BadRequestException(
        'Selecione um site antes de gerar conteudo.',
      );
    }
    this.logger.log(
      `Generate route using site ${site.name} (${site.integration_type})`,
    );
    if (site.integration_type === 'whitelabel_api') {
      const content = await this.generateWhitelabel(dto, site);
      this.logger.log(
        `[PERF] page_generation_done format=whitelabel_json service=${dto.service} city=${dto.city ?? 'main'} duration_ms=${Date.now() - totalStartedAt}`,
      );
      return content;
    }
    if (site.integration_type === 'ftp_html') {
      const content = await this.generateFtpHtml(dto);
      this.logger.log(
        `[PERF] page_generation_done format=ftp_html service=${dto.service} city=${dto.city ?? 'main'} duration_ms=${Date.now() - totalStartedAt}`,
      );
      return content;
    }

    const htmlStartedAt = Date.now();
    const { html, metaDescription } = await this.buildHtml(dto);
    this.logger.log(
      `[PERF] page_html_ready service=${dto.service} duration_ms=${Date.now() - htmlStartedAt}`,
    );
    const minWords = dto.min_words ?? 5000;
    const result = this.validation.validate(
      html,
      dto.main_keyword,
      finalMinimumWords(minWords),
    );
    const content = await this.contents.save(
      dto,
      html,
      result,
      metaDescription,
    );
    await this.persistHtmlSections(content.id, html);
    this.logger.log(
      `[PERF] page_generation_done format=html service=${dto.service} city=${dto.city ?? 'main'} duration_ms=${Date.now() - totalStartedAt}`,
    );
    return content;
  }

  async regenerate(dto: RegenerateDto): Promise<Content> {
    const aiUsage = this.aiUsage;
    if (!aiUsage) return this.regenerateInternal(dto);
    return aiUsage.run(
      { kind: 'page', cacheScope: this.cacheScope(dto) },
      async (runId) => {
        const content = await this.regenerateInternal(dto);
        const usage = await aiUsage.completeForContent(runId, content.id);
        return this.withUsage(content, usage);
      },
    );
  }

  private async regenerateInternal(dto: RegenerateDto): Promise<Content> {
    const totalStartedAt = Date.now();
    const existing = await this.contents.findById(dto.content_id);
    dto.site_id = dto.site_id ?? existing.site_id ?? undefined;
    dto.service_id = dto.service_id ?? existing.service_id ?? undefined;

    const site = dto.site_id ? await this.sites.findById(dto.site_id) : null;
    if (site?.integration_type === 'whitelabel_api') {
      return this.regenerateWhitelabel(dto, site);
    }
    if (site?.integration_type === 'ftp_html') {
      return this.regenerateFtpHtml(dto, totalStartedAt);
    }

    const { html, metaDescription } = await this.buildHtml(dto, dto.feedback);
    const minWords = dto.min_words ?? 5000;
    const result = this.validation.validate(
      html,
      dto.main_keyword,
      finalMinimumWords(minWords),
    );
    const content = await this.contents.update(
      dto.content_id,
      html,
      result,
      {
        video_url: dto.video_url,
        images: dto.images,
        related_services: dto.related_services,
      },
      metaDescription,
    );
    await this.persistHtmlSections(content.id, html);
    this.logger.log(
      `[PERF] page_generation_done format=html service=${dto.service} city=${dto.city ?? 'main'} duration_ms=${Date.now() - totalStartedAt}`,
    );
    return content;
  }

  /** Returns raw HTML before backend image placement. */
  async buildHtmlRaw(
    dto: GenerateDto,
    feedback?: string,
  ): Promise<{ html: string; metaDescription: string }> {
    const raw = this.isHtmlSectionGenerationEnabled()
      ? await this.generateHtmlRawBySections(dto, feedback)
      : await this.generateHtmlRawMonolithic(dto, feedback);

    const metaMatch = raw.match(/<!--\s*BIB_META:\s*([\s\S]*?)\s*-->/);
    let metaDescription = metaMatch ? metaMatch[1].trim() : '';
    let html = raw.replace(/<!--\s*BIB_META:[\s\S]*?-->\s*/g, '');
    const cleaned = stripVisibleIntroMetadata(html, metaDescription);
    html = cleaned.html;
    metaDescription = cleaned.metaDescription;

    // When no city, strip any leftover {{CITY}} placeholders the AI may have missed
    if (!dto.city) {
      html = html
        .replace(/\s+em\s+\{\{CITY\}\}/gi, '')
        .replace(/\{\{CITY\}\}/gi, '');
    }

    html = await this.localityLinks.html(html, dto);

    return { html, metaDescription };
  }

  // ── Private ──────────────────────────────────────────────────────────────

  private async generateHtmlRawMonolithic(
    dto: GenerateDto,
    feedback?: string,
  ): Promise<string> {
    const promptContext = this.promptContext.resolve({ service: dto.service });
    const { system, user } = buildPrompt(dto, feedback, promptContext);
    return this.ai.generateText(system, user);
  }

  private isHtmlSectionGenerationEnabled(): boolean {
    if (/^(false|0)$/i.test(process.env.SECTION_GENERATION_ENABLED ?? '')) {
      return false;
    }

    const formats = (
      process.env.SECTION_GENERATION_FORMATS ?? 'html,whitelabel_json'
    )
      .split(',')
      .map((format) => format.trim())
      .filter(Boolean);

    return formats.includes('html');
  }

  private async generateHtmlRawBySections(
    dto: GenerateDto,
    feedback?: string,
  ): Promise<string> {
    const totalStartedAt = Date.now();
    const minWords = dto.min_words ?? 5000;
    this.logger.log(
      `[PERF] html_sections_start service=${dto.service} sections=${SECTION_KEYS.length} concurrency=${getSectionVolumeConfig().sectionConcurrency}`,
    );

    const sections = {} as Partial<Record<HtmlSectionKey, string>>;
    const promptContext = this.promptContext.resolve({ service: dto.service });
    const config = getSectionVolumeConfig();

    const generateSection = async (sectionKey: HtmlSectionKey): Promise<void> => {
      const startedAt = Date.now();
      const html = await this.generateHtmlSection(
        dto,
        sectionKey,
        feedback,
        promptContext,
      );
      sections[sectionKey] = html;
      this.logger.log(
        `Generated WP section ${sectionKey} (${this.countVisibleWords(html)} words) in ${Date.now() - startedAt}ms`,
      );
    };

    // Fail fast on a missing H1 before spending calls on the other sections.
    await generateSection('intro');
    await runWithConcurrency(
      SECTION_KEYS.filter((sectionKey) => sectionKey !== 'intro'),
      config.sectionConcurrency,
      generateSection,
    );

    this.logger.log(
      `[PERF] html_initial_sections_done service=${dto.service} duration_ms=${Date.now() - totalStartedAt}`,
    );
    const expansionStartedAt = Date.now();
    const expanded = await this.expandWpShortSectionsIfNeeded(
      dto,
      sections,
      minWords,
      feedback,
    );

    this.logger.log(
      `[PERF] html_expansion_done service=${dto.service} duration_ms=${Date.now() - expansionStartedAt}`,
    );
    const html = SECTION_KEYS.map((key) => expanded[key])
      .filter(Boolean)
      .join('\n\n');
    const finalWords = this.countVisibleWords(html);
    const minimumFinalWords = finalMinimumWords(minWords, config);
    const maximumFinalWords = finalMaximumWords(minWords, config);
    if (finalWords < minimumFinalWords) {
      throw new BadRequestException(
        `A IA gerou ${finalWords}/${minimumFinalWords} palavras apos expansao por secoes.`,
      );
    }
    if (finalWords > maximumFinalWords) {
      this.logger.warn(
        `WP section generation above target range (${finalWords}/${maximumFinalWords}) for ${dto.service}`,
      );
    }

    this.logger.log(
      `[PERF] html_sections_done service=${dto.service} words=${finalWords} duration_ms=${Date.now() - totalStartedAt}`,
    );
    return html;
  }

  async generateHtmlSection(
    dto: GenerateDto,
    sectionKey: HtmlSectionKey,
    feedback?: string,
    promptContext = this.promptContext.resolve({ service: dto.service }),
  ): Promise<string> {
    const minWords = dto.min_words ?? 5000;
    const config = getSectionVolumeConfig();
    return this.generateWpSectionWithRepair({
      dto,
      feedback,
      sectionKey,
      promptContext,
      targetWords: sectionTargetWords(sectionKey, minWords, config),
      minimumWords: sectionMinimumWords(sectionKey, minWords, config),
      maximumWords: sectionMaximumWords(sectionKey, minWords, config),
      generatedSummary: this.parallelSectionSummary(sectionKey),
    });
  }

  private async generateWpSection(input: {
    dto: GenerateDto;
    feedback?: string;
    sectionKey: HtmlSectionKey;
    targetWords: number;
    minimumWords: number;
    maximumWords: number;
    generatedSummary?: string;
    promptContext?: PromptContext;
  }): Promise<string> {
    const { system, user } = buildWpSectionPrompt(input);
    const raw = await this.ai.generateText(system, user, {
      operation: 'html_section',
      sectionKey: input.sectionKey,
    });
    return this.cleanSectionHtml(raw, input.sectionKey);
  }

  private async generateWpSectionWithRepair(input: {
    dto: GenerateDto;
    feedback?: string;
    sectionKey: HtmlSectionKey;
    targetWords: number;
    minimumWords: number;
    maximumWords: number;
    generatedSummary?: string;
    promptContext?: PromptContext;
  }): Promise<string> {
    const config = getSectionVolumeConfig();
    const minimumWords = input.minimumWords;
    let html = await this.generateWpSection(input);
    let words = this.countVisibleWords(html);

    for (
      let attempt = 1;
      words < minimumWords && attempt <= config.repairAttempts;
      attempt += 1
    ) {
      const repairStartedAt = Date.now();
      this.logger.warn(
        `WP section ${input.sectionKey} below target (${words}/${minimumWords}); repair attempt ${attempt}/${config.repairAttempts}`,
      );
      const { system, user } = buildWpSectionExpansionPrompt({
        ...input,
        currentHtml: html,
        currentWords: words,
      });
      const raw = await this.ai.generateText(system, user, {
        operation: 'html_repair',
        sectionKey: input.sectionKey,
        attempt,
      });
      html = this.cleanSectionHtml(raw, input.sectionKey);
      words = this.countVisibleWords(html);
      this.logger.log(
        `[PERF] html_section_repair section=${input.sectionKey} attempt=${attempt}/${config.repairAttempts} words=${words}/${minimumWords} duration_ms=${Date.now() - repairStartedAt}`,
      );
    }

    return html;
  }

  private async expandWpShortSectionsIfNeeded(
    dto: GenerateDto,
    sections: Partial<Record<HtmlSectionKey, string>>,
    minWords: number,
    feedback?: string,
  ): Promise<Partial<Record<HtmlSectionKey, string>>> {
    const config = getSectionVolumeConfig();
    const maxRounds = config.finalExpansionRounds;
    const maxSectionsPerRound = config.maxSectionsPerExpansionRound;
    const current = { ...sections };

    for (let round = 1; round <= maxRounds; round += 1) {
      const roundStartedAt = Date.now();
      const totalWords = this.countVisibleWords(
        SECTION_KEYS.map((key) => current[key]).join('\n\n'),
      );
      const minimumFinalWords = finalMinimumWords(minWords, config);
      if (totalWords >= minimumFinalWords) return current;

      this.logger.warn(
        `WP section generation below target range (${totalWords}/${minimumFinalWords}); expansion round ${round}/${maxRounds}`,
      );

      const deficit = minimumFinalWords - totalWords;
      const candidates = this.expansionCandidates(
        current,
        minWords,
        deficit,
        maxSectionsPerRound,
      ).slice(0, maxSectionsPerRound);
      if (candidates.length === 0) return current;

      const promptContext = this.promptContext.resolve({
        service: dto.service,
      });
      const expansions = await runWithConcurrency(
        candidates,
        config.sectionConcurrency,
        async (candidate) => {
          const currentHtml = current[candidate.sectionKey] ?? '';
          const minimumWords = sectionMinimumWords(
            candidate.sectionKey,
            minWords,
            config,
          );
          const maximumWords = sectionMaximumWords(
            candidate.sectionKey,
            minWords,
            config,
          );
          const { system, user } = buildWpSectionExpansionPrompt({
            dto,
            feedback,
            sectionKey: candidate.sectionKey,
            targetWords: candidate.targetWords,
            minimumWords,
            maximumWords,
            currentHtml,
            currentWords: candidate.currentWords,
            promptContext,
          });
          const raw = await this.ai.generateText(system, user, {
            operation: 'html_expansion',
            sectionKey: candidate.sectionKey,
            attempt: round,
          });
          const expanded = this.cleanSectionHtml(raw, candidate.sectionKey);
          this.logger.log(
            `Expanded WP section ${candidate.sectionKey}: ${candidate.currentWords} -> ${this.countVisibleWords(expanded)} words`,
          );
          return { sectionKey: candidate.sectionKey, expanded };
        },
      );

      for (const expansion of expansions) {
        current[expansion.sectionKey] = expansion.expanded;
      }
      this.logger.log(
        `[PERF] html_expansion_round round=${round}/${maxRounds} sections=${expansions.length} duration_ms=${Date.now() - roundStartedAt}`,
      );
    }

    return current;
  }

  private parallelSectionSummary(sectionKey: HtmlSectionKey): string {
    const otherSections = SECTION_KEYS.filter((key) => key !== sectionKey);
    return [
      'As secoes desta pagina sao geradas em paralelo.',
      `Esta chamada deve focar apenas em "${sectionKey}".`,
      `Evita antecipar ou repetir em profundidade os temas reservados para: ${otherSections.join(', ')}.`,
    ].join('\n');
  }

  private cacheScope(dto: GenerateDto): Record<string, string> {
    return {
      site: dto.site_id ?? '',
      service: dto.service_id ?? dto.service,
      format: dto.output_format ?? 'html',
    };
  }

  private withUsage(
    content: Content,
    usage: {
      cost: number;
      costSource: 'openrouter' | 'fallback' | 'mixed' | null;
      models: string[];
      cacheSavings: number;
      cacheHitRate: number;
      calls: number;
    },
  ): Content {
    return {
      ...content,
      ai_cost_usd: usage.cost,
      ai_cost_source: usage.costSource,
      ai_models: usage.models,
      ai_cache_savings_usd: usage.cacheSavings,
      ai_cache_hit_rate: usage.cacheHitRate,
      ai_call_count: usage.calls,
    };
  }

  private expansionCandidates(
    sections: Partial<Record<HtmlSectionKey, string>>,
    minWords: number,
    deficit: number,
    maxSectionsPerRound: number,
  ): Array<{
    sectionKey: HtmlSectionKey;
    currentWords: number;
    targetWords: number;
    deficit: number;
    priority: number;
  }> {
    const priority: HtmlSectionKey[] = [
      'intro',
      'avarias_comuns',
      'assistencia_especializada',
      'prevencao',
      'tipos',
      'servicos',
      'servico_24h',
      'reparar_ou_substituir',
      'por_que_escolher',
      'integracao_servicos',
      'contexto_local',
      'perguntas_frequentes',
      'contacte_empresa',
      'mais_sobre',
      'como_funciona',
    ];

    return priority
      .map((sectionKey, index) => {
        const currentWords = this.countVisibleWords(sections[sectionKey] ?? '');
        const targetWords = Math.max(
          sectionTargetWords(sectionKey, minWords),
          currentWords + Math.ceil(deficit / Math.max(1, maxSectionsPerRound)),
        );
        return {
          sectionKey,
          currentWords,
          targetWords,
          deficit: Math.max(0, targetWords - currentWords),
          priority: index,
        };
      })
      .filter((candidate) => candidate.deficit > 0)
      .sort((a, b) => b.deficit - a.deficit || a.priority - b.priority);
  }

  private cleanSectionHtml(raw: string, sectionKey: HtmlSectionKey): string {
    let html = raw
      .replace(/^```[a-z0-9_-]*\s*/i, '')
      .replace(/\s*```\s*$/i, '')
      .trim();

    html = html
      .replace(/<!DOCTYPE[\s\S]*?<body[^>]*>/i, '')
      .replace(/<\/body>[\s\S]*$/i, '')
      .replace(/<\/?html[^>]*>/gi, '')
      .replace(
        new RegExp(`<!--\\s*/?BIB_SECTION:${sectionKey}\\s*-->`, 'gi'),
        '',
      )
      .trim();

    const sectionHtml = `<!-- BIB_SECTION:${sectionKey} -->\n${html}\n<!-- /BIB_SECTION:${sectionKey} -->`;
    if (sectionKey === 'intro') {
      const h1Count = parse(sectionHtml).querySelectorAll('h1').length;
      if (h1Count !== 1) {
        throw new BadRequestException(
          `Secao intro invalida: esperado exatamente 1 H1, encontrado ${h1Count}.`,
        );
      }
    }

    return sectionHtml;
  }

  private countVisibleWords(html: string): number {
    const text = html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\{\{IMAGE_\d+\}\}/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return text.match(/[\p{L}\p{N}]+(?:[.'’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  }

  private async buildHtml(
    dto: GenerateDto,
    feedback?: string,
  ): Promise<{ html: string; metaDescription: string }> {
    const { html: rawHtml, metaDescription } = await this.buildHtmlRaw(
      dto,
      feedback,
    );
    const html = normalizeGeneratedHeadings(
      injectImages(
        rawHtml,
        dto.images ?? [],
        dto.main_keyword,
        dto.service,
        dto.city ?? '',
      ),
    );
    return { html, metaDescription };
  }

  private async generateFtpHtml(dto: GenerateDto): Promise<Content> {
    const service = await this.buildFtpService(dto);
    if (!service.id) {
      throw new BadRequestException(
        'Selecione um servico cadastrado antes de gerar HTML via FTP.',
      );
    }

    const compose = await this.ftpHtmlContent.prepare({
      service,
      mainKeyword: dto.main_keyword,
      city: dto.city ?? null,
    });
    const { html: fragmentHtml, metaDescription } = await this.buildHtml(dto);
    const composed = compose(fragmentHtml, metaDescription);
    const minWords = dto.min_words ?? 5000;
    const result = this.validation.validate(
      composed.html,
      dto.main_keyword,
      finalMinimumWords(minWords),
    );
    const content = await this.contents.save(
      {
        ...dto,
        external_page_type: dto.city ? 'service_location' : 'service',
        external_slug: composed.externalSlug,
      },
      composed.html,
      result,
      metaDescription,
      'ai',
      {
        ftp_remote_page_id: composed.remotePage.id,
        render_mode: 'full_document',
        deployment_status: 'not_deployed',
        external_page_url: composed.externalUrl,
      },
    );
    await this.persistHtmlSections(content.id, composed.html);
    return content;
  }

  private async regenerateFtpHtml(
    dto: RegenerateDto,
    totalStartedAt: number,
  ): Promise<Content> {
    const service = await this.buildFtpService(dto);
    if (!service.id) {
      throw new BadRequestException(
        'Selecione um servico cadastrado antes de regenerar HTML via FTP.',
      );
    }

    const compose = await this.ftpHtmlContent.prepare({
      service,
      mainKeyword: dto.main_keyword,
      city: dto.city ?? null,
    });
    const { html: fragmentHtml, metaDescription } = await this.buildHtml(
      dto,
      dto.feedback,
    );
    const composed = compose(fragmentHtml, metaDescription);
    const minWords = dto.min_words ?? 5000;
    const result = this.validation.validate(
      composed.html,
      dto.main_keyword,
      finalMinimumWords(minWords),
    );
    const content = await this.contents.update(
      dto.content_id,
      composed.html,
      result,
      {
        video_url: dto.video_url,
        images: dto.images,
        related_services: dto.related_services,
      },
      metaDescription,
      {
        ftp_remote_page_id: composed.remotePage.id,
        render_mode: 'full_document',
        deployment_status: 'not_deployed',
        external_page_url: composed.externalUrl,
        external_page_type: dto.city ? 'service_location' : 'service',
        external_slug: composed.externalSlug,
        wp_post_url: null,
        last_publish_run_id: null,
      },
    );
    await this.persistHtmlSections(content.id, composed.html);
    this.logger.log(
      `[PERF] page_generation_done format=ftp_html service=${dto.service} city=${dto.city ?? 'main'} duration_ms=${Date.now() - totalStartedAt}`,
    );
    return content;
  }

  private async generateWhitelabel(
    dto: GenerateDto,
    site: Awaited<ReturnType<SitesService['findById']>>,
  ): Promise<Content> {
    const service = this.buildSyntheticService(dto);
    const baseCity = dto.city ?? null;
    const generated = await this.whitelabelContent.generateTemplate({
      service,
      site,
      dto: {
        base_city: baseCity ?? undefined,
        service_notes: dto.service_notes,
        related_services: dto.related_services,
      },
      baseCity,
      isMainPage: !baseCity,
      skipBacklinks: dto.skip_backlinks,
    });

    const validationResult = {
      score: 100,
      issues: generated.issues.map(formatWhitelabelGenerationIssue),
      breakdown: { structure: 30, seo: 40, content: 30 },
    };
    const mainKeyword = buildLocalKeyword(dto.service, baseCity);
    const content = await this.contents.save(
      {
        ...dto,
        main_keyword: mainKeyword,
        site_id: site.id,
        service_id: dto.service_id,
        output_format: 'whitelabel_json',
        content_json: generated.contentJson,
        external_page_type: baseCity ? 'service_location' : 'service',
        external_slug: buildExternalSlug(dto.service, baseCity ?? undefined),
      },
      null,
      validationResult,
      generated.generated.page.seo_description,
      'ai',
    );
    await this.persistJsonSections(content.id, generated.sections);
    return content;
  }

  private async regenerateWhitelabel(
    dto: RegenerateDto,
    site: Awaited<ReturnType<SitesService['findById']>>,
  ): Promise<Content> {
    const service = this.buildSyntheticService(dto);
    const baseCity = dto.city || null;
    const generated = await this.whitelabelContent.generateTemplate({
      service,
      site,
      dto: {
        base_city: baseCity ?? undefined,
        service_notes: dto.service_notes,
        related_services: dto.related_services,
        feedback: dto.feedback,
      },
      baseCity,
      isMainPage: !baseCity,
      skipBacklinks: dto.skip_backlinks,
    });

    const validationResult = {
      score: 100,
      issues: generated.issues.map(formatWhitelabelGenerationIssue),
      breakdown: { structure: 30, seo: 40, content: 30 },
    };
    const mainKeyword = buildLocalKeyword(dto.service, baseCity);

    return this.contents.updateWhitelabel(
      dto.content_id,
      generated.contentJson,
      validationResult,
      {
        video_url: dto.video_url,
        images: dto.images,
        related_services: dto.related_services,
        main_keyword: mainKeyword,
        external_page_type: baseCity ? 'service_location' : 'service',
        external_slug: buildExternalSlug(dto.service, baseCity ?? undefined),
      },
      generated.generated.page.seo_description,
    );
  }

  private buildSyntheticService(dto: GenerateDto): Service {
    return {
      id: dto.service_id ?? '',
      created_at: new Date().toISOString(),
      site_id: dto.site_id ?? null,
      name: dto.service,
      slug: slugify(dto.service),
      video_url: dto.video_url ?? null,
      images: dto.images ?? [],
      related_services: dto.related_services ?? [],
      service_notes: dto.service_notes ?? null,
      tone: dto.tone ?? '',
      min_words: dto.min_words ?? 5000,
      status: 'active',
      wordpress_category: dto.wordpress_category ?? null,
      featured_image_asset_id: null,
      featured_image_alt: null,
      featured_image_url: null,
      template_html: null,
      template_base_city: null,
      seo_title: null,
      seo_description: null,
    };
  }

  private async buildFtpService(dto: GenerateDto): Promise<Service> {
    if (!dto.service_id) return this.buildSyntheticService(dto);
    const persisted = await this.services.findById(dto.service_id);
    if (persisted.site_id !== dto.site_id) {
      throw new BadRequestException(
        'O servico nao pertence ao site selecionado.',
      );
    }
    return {
      ...persisted,
      name: dto.service || persisted.name,
      video_url: dto.video_url ?? persisted.video_url,
      images: dto.images ?? persisted.images,
      related_services: dto.related_services ?? persisted.related_services,
      service_notes: dto.service_notes ?? persisted.service_notes,
      tone: dto.tone ?? persisted.tone,
      min_words: dto.min_words ?? persisted.min_words,
    };
  }

  private async persistHtmlSections(
    contentId: string,
    html: string,
  ): Promise<void> {
    try {
      const { sections } = parseHtmlSections(html);
      await this.contentSections.replaceHtmlSections(contentId, sections);
    } catch (err) {
      this.logger.warn(
        `Could not persist HTML sections for content ${contentId}: ${(err as Error).message}`,
      );
    }
  }

  private async persistJsonSections(
    contentId: string,
    sections: Map<SectionKey, unknown>,
  ): Promise<void> {
    try {
      await this.contentSections.replaceJsonSections(contentId, sections);
    } catch (err) {
      this.logger.warn(
        `Could not persist JSON sections for content ${contentId}: ${(err as Error).message}`,
      );
    }
  }
}

function stripVisibleIntroMetadata(
  html: string,
  metaDescription: string,
): { html: string; metaDescription: string } {
  const h1Index = html.search(/<h1\b/i);
  if (h1Index < 0) return { html, metaDescription };

  const prefix = html.slice(0, h1Index);
  const visiblePrefix = prefix
    .replace(/<!--\s*\/?BIB_SECTION:[\s\S]*?-->/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  if (!visiblePrefix || /<[^>]+>/.test(visiblePrefix)) {
    return { html, metaDescription };
  }

  const nextMeta = isPlaceholderMetaDescription(metaDescription)
    ? visiblePrefix
    : metaDescription;
  return {
    html: `${prefix.replace(visiblePrefix, '')}${html.slice(h1Index)}`,
    metaDescription: nextMeta,
  };
}

function isPlaceholderMetaDescription(value: string): boolean {
  return (
    !value.trim() ||
    /descri[cç][aã]o\s+SEO|140-160|citando atendimento/i.test(value)
  );
}
