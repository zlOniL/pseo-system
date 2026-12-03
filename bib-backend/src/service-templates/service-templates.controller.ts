import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ServiceTemplatesService } from './service-templates.service';
import { SectionLibraryService } from './section-library.service';
import { GenerationService } from '../generation/generation.service';
import { AiUsageService } from '../ai/ai-usage.service';
import { ServicesService } from '../services/services.service';
import { ContentsService } from '../contents/contents.service';
import { ContentSectionsService } from '../contents/content-sections.service';
import { ValidationService } from '../validation/validation.service';
import { normalizeGeneratedHeadings } from '../common/heading-normalizer';
import { SitesService } from '../sites/sites.service';
import { WhitelabelContentService } from '../integrations/whitelabel-api/whitelabel-content.service';
import { FtpHtmlContentService } from '../integrations/ftp-html/ftp-html-content.service';
import {
  parseHtmlSections,
  validateExtractedSections,
} from './html-section-parser';
import { injectImages } from '../common/image-injector';
import { slugify } from '../common/slug';
import { GenerateTemplateDto } from '../services/dto/generate-template.dto';
import { buildExternalSlug } from '../integrations/whitelabel-api/whitelabel-json';
import { formatWhitelabelGenerationIssue } from '../integrations/whitelabel-api/whitelabel.types';
import { SectionKey, ServiceTemplate } from './service-templates.types';
import { buildLocalKeyword } from '../common/location-preposition';
import { HybridService } from './hybrid.service';
import { SectionAssemblerService } from './section-assembler.service';

@Controller('services/:serviceId/templates')
export class ServiceTemplatesController {
  private readonly logger = new Logger(ServiceTemplatesController.name);
  private templateGenerationActive = false;

  constructor(
    private readonly templates: ServiceTemplatesService,
    private readonly library: SectionLibraryService,
    private readonly generation: GenerationService,
    private readonly services: ServicesService,
    private readonly contents: ContentsService,
    private readonly contentSections: ContentSectionsService,
    private readonly validation: ValidationService,
    private readonly sites: SitesService,
    private readonly whitelabelContent: WhitelabelContentService,
    private readonly ftpHtmlContent: FtpHtmlContentService,
    private readonly hybrid: HybridService,
    private readonly assembler: SectionAssemblerService,
    private readonly aiUsage?: AiUsageService,
  ) {}

  @Get()
  list(@Param('serviceId') serviceId: string) {
    return this.templates.findByService(serviceId);
  }

  @Get('library-summary')
  async librarySummary(@Param('serviceId') serviceId: string) {
    const service = await this.services.findById(serviceId);
    const site = service.site_id
      ? await this.sites.findById(service.site_id)
      : null;
    const outputFormat =
      site?.integration_type === 'whitelabel_api' ? 'whitelabel_json' : 'html';
    return this.library.getSummary(serviceId, outputFormat);
  }

  @Post('hybrid/regenerate/:contentId')
  async regenerateHybridLocal(
    @Param('serviceId') serviceId: string,
    @Param('contentId') contentId: string,
  ) {
    const content = await this.contents.findById(contentId);
    if (
      content.service_id !== serviceId ||
      !content.hybrid_manifest ||
      content.generation_mode !== 'hybrid'
    ) {
      throw new BadRequestException('Página sem origem Híbrida neste serviço.');
    }
    const service = await this.services.findById(serviceId);
    return this.assembler.assemble({
      service,
      serviceId,
      city: content.city,
      mode: 'hybrid',
      hybridState: {
        ...content.hybrid_manifest,
        sections: content.hybrid_manifest.sections.map((s) =>
          s.strategy === 'local' ? { ...s, value: undefined } : s,
        ),
      },
    });
  }

  @Get('main-content')
  async mainContent(@Param('serviceId') serviceId: string) {
    return (
      (await this.contents.findLatestMainPageByService(
        serviceId,
        'published',
      )) ?? this.contents.findLatestMainPageByService(serviceId)
    );
  }

  @Get('main-content/summary')
  async mainContentSummary(@Param('serviceId') serviceId: string) {
    const content =
      (await this.contents.findLatestMainPageSummaryByService(
        serviceId,
        'published',
      )) ?? (await this.contents.findLatestMainPageSummaryByService(serviceId));
    return { exists: Boolean(content), status: content?.status ?? null };
  }

  @Post()
  async generate(
    @Param('serviceId') serviceId: string,
    @Body() dto: GenerateTemplateDto,
  ) {
    return this.generateAndSave(serviceId, dto);
  }

  @Put(':templateId')
  async regenerate(
    @Param('serviceId') serviceId: string,
    @Param('templateId') templateId: string,
    @Body() dto: GenerateTemplateDto,
  ) {
    return this.generateAndSave(serviceId, dto, templateId);
  }

  /** Used by the persistent queue; HTTP creation remains backwards-compatible. */
  async generateQueued(
    serviceId: string,
    dto: GenerateTemplateDto,
    existingTemplateId?: string,
    queueClaim?: { jobId: string; claimToken: string },
  ) {
    return this.generateAndSave(serviceId, dto, existingTemplateId, queueClaim);
  }

  @Post(':templateId/reextract')
  @HttpCode(200)
  async reextract(
    @Param('serviceId') serviceId: string,
    @Param('templateId') templateId: string,
  ) {
    const template = await this.templates.findById(templateId);
    if (template.is_main_page) return { sections_saved: 0, keys: [] };
    if (template.output_format === 'whitelabel_json')
      return { sections_saved: 0, keys: [] };
    const { sections } = parseHtmlSections(template.html ?? '');
    validateExtractedSections(sections);
    await this.library.deleteByTemplate(templateId);
    await this.library.saveAll(
      serviceId,
      templateId,
      sections,
      template.base_city!,
      template.site_id,
    );
    return { sections_saved: sections.size, keys: [...sections.keys()] };
  }

  @Post('reextract-all')
  @HttpCode(200)
  async reextractAll(@Param('serviceId') serviceId: string) {
    const allTemplates = await this.templates.findByService(serviceId);
    const results: Array<{
      templateId: string;
      version: number;
      sections_saved: number;
      error?: string;
    }> = [];

    for (const template of allTemplates) {
      if (template.is_main_page) continue;
      if (template.output_format === 'whitelabel_json') continue;
      try {
        const { sections } = parseHtmlSections(template.html ?? '');
        validateExtractedSections(sections);
        await this.library.deleteByTemplate(template.id);
        await this.library.saveAll(
          serviceId,
          template.id,
          sections,
          template.base_city!,
          template.site_id,
        );
        results.push({
          templateId: template.id,
          version: template.version,
          sections_saved: sections.size,
        });
      } catch (error) {
        results.push({
          templateId: template.id,
          version: template.version,
          sections_saved: 0,
          error: (error as Error).message,
        });
      }
    }

    return { templates_processed: results.length, results };
  }

  @Patch(':templateId/label')
  async rename(
    @Param('templateId') templateId: string,
    @Body('label') label: string,
  ) {
    return this.templates.rename(templateId, label ?? '');
  }

  @Delete(':templateId')
  @HttpCode(204)
  async remove(
    @Param('serviceId') serviceId: string,
    @Param('templateId') templateId: string,
  ) {
    await this.library.deleteByTemplate(templateId);
    await this.templates.delete(templateId);
  }

  // ── Private ──────────────────────────────────────────────────────────────

  private async generateAndSave(
    serviceId: string,
    dto: GenerateTemplateDto,
    existingTemplateId?: string,
    queueClaim?: { jobId: string; claimToken: string },
  ) {
    if (this.templateGenerationActive) {
      throw new ConflictException(
        'Ja existe uma geracao de template em andamento. Aguarde a conclusao antes de iniciar outra.',
      );
    }

    this.templateGenerationActive = true;
    try {
      const aiUsage = this.aiUsage;
      if (!aiUsage) {
        return await this.generateAndSaveUnlocked(
          serviceId,
          dto,
          existingTemplateId,
        );
      }
      const service = await this.services.findById(serviceId);
      return await aiUsage.run(
        {
          kind: 'template',
          queueClaim,
          cacheScope: {
            site: service.site_id ?? '',
            service: service.id,
            format: 'template',
          },
        },
        async (runId) => {
          const result = await this.generateAndSaveUnlocked(
            serviceId,
            dto,
            existingTemplateId,
          );
          await aiUsage.completeForContent(runId, result.content.id);
          return result;
        },
      );
    } finally {
      this.templateGenerationActive = false;
    }
  }

  private async generateAndSaveUnlocked(
    serviceId: string,
    dto: GenerateTemplateDto,
    existingTemplateId?: string,
  ) {
    const service = await this.services.findById(serviceId);
    const site = service.site_id
      ? await this.sites.findById(service.site_id)
      : null;
    if (site?.integration_type === 'whitelabel_api') {
      return this.generateAndSaveWhitelabel(serviceId, dto, existingTemplateId);
    }
    if (site?.integration_type === 'ftp_html') {
      return this.generateAndSaveFtpHtml(serviceId, dto, existingTemplateId);
    }

    const isMainPage = dto.is_main_page ?? false;
    const baseCity = isMainPage ? null : (dto.base_city ?? 'Lisboa');
    const mainKeyword = isMainPage
      ? service.name
      : buildLocalKeyword(service.name, baseCity);
    const images = service.images ?? [];
    const videoUrl = service.video_url ?? null;

    const relatedServices = dto.related_services?.length
      ? dto.related_services
      : (service.related_services ?? []);

    // 1. Generate raw HTML (before image injection)
    const { html: rawHtml, metaDescription } =
      await this.generation.buildHtmlRaw(
        {
          main_keyword: mainKeyword,
          service: service.name,
          city: baseCity ?? undefined,
          images,
          video_url: videoUrl ?? undefined,
          tone: service.tone,
          min_words: service.min_words,
          service_notes:
            dto.service_notes ?? service.service_notes ?? undefined,
          related_services: relatedServices,
          service_id: serviceId,
          site_id: service.site_id ?? undefined,
        },
        dto.feedback,
      );

    // 2. Inject images; buildHtmlRaw already added the dynamic locality links.
    const htmlWithImages = injectImages(
      rawHtml,
      images,
      mainKeyword,
      service.name,
      baseCity ?? '',
    );
    const finalHtml = normalizeGeneratedHeadings(htmlWithImages);

    const extracted = isMainPage ? null : parseHtmlSections(rawHtml);
    if (extracted) validateExtractedSections(extracted.sections);
    else if (existingTemplateId)
      await this.library.deleteByTemplate(existingTemplateId);

    const templateSaveStartedAt = Date.now();
    let template: ServiceTemplate;
    if (existingTemplateId) {
      template = await this.templates.update(
        existingTemplateId,
        finalHtml,
        baseCity,
        images,
        videoUrl,
        isMainPage,
        dto.label,
      );
    } else {
      template = await this.templates.create(
        serviceId,
        finalHtml,
        baseCity,
        images,
        videoUrl,
        isMainPage,
        dto.label,
        { siteId: service.site_id },
      );
    }

    // 3. Extract sections only for regular templates (not main page)
    this.logger.log(
      `[PERF] template_record_saved template=${template.id} duration_ms=${Date.now() - templateSaveStartedAt}`,
    );
    let sectionsSaved = 0;
    if (!isMainPage) {
      if (existingTemplateId)
        await this.library.deleteByTemplate(existingTemplateId);
      const { sections } = extracted!;
      await this.library.saveAll(
        serviceId,
        template.id,
        sections,
        baseCity!,
        service.site_id,
      );
      sectionsSaved = sections.size;
    }

    // 4. Save content record for preview
    const validationResult = this.validation.validate(
      finalHtml,
      mainKeyword,
      service.min_words ?? 5000,
    );
    const content = await this.contents.save(
      {
        main_keyword: mainKeyword,
        service: service.name,
        city: baseCity ?? undefined,
        images,
        video_url: videoUrl ?? undefined,
        tone: service.tone,
        min_words: service.min_words,
        service_notes: dto.service_notes ?? service.service_notes ?? undefined,
        related_services: relatedServices,
        service_id: serviceId,
        site_id: service.site_id ?? undefined,
        external_page_type: isMainPage ? 'service' : 'service_location',
        external_slug: slugify(
          isMainPage ? service.name : buildLocalKeyword(service.name, baseCity),
        ),
      },
      finalHtml,
      validationResult,
      metaDescription,
      'ai',
      { isTemplate: !isMainPage },
    );
    await this.persistHtmlSections(content.id, finalHtml);

    // Keep service.template_html in sync for backwards compat (only regular templates)
    if (!isMainPage) {
      await this.services.saveTemplate(
        serviceId,
        finalHtml,
        baseCity!,
        images,
        videoUrl,
      );
    }

    return {
      template,
      content,
      sections_saved: sectionsSaved,
      generation_issues: [],
    };
  }

  private async generateAndSaveWhitelabel(
    serviceId: string,
    dto: GenerateTemplateDto,
    existingTemplateId?: string,
  ) {
    const totalStartedAt = Date.now();
    const service = await this.services.findById(serviceId);
    if (!service.site_id)
      throw new BadRequestException('Servico whitelabel sem site associado.');
    const site = await this.sites.findById(service.site_id);
    const isMainPage = dto.is_main_page ?? false;
    const baseCity = isMainPage ? null : (dto.base_city ?? 'Lisboa');
    const mainKeyword = isMainPage
      ? service.name
      : buildLocalKeyword(service.name, baseCity);

    const generationStartedAt = Date.now();
    const generated = await this.whitelabelContent.generateTemplate({
      service,
      site,
      dto,
      baseCity,
      isMainPage,
    });
    if (isMainPage && existingTemplateId)
      await this.library.deleteByTemplate(existingTemplateId);
    this.logger.log(
      `[PERF] template_content_generated service=${service.name} city=${baseCity ?? 'main'} duration_ms=${Date.now() - generationStartedAt}`,
    );

    const templateSaveStartedAt = Date.now();
    let template: ServiceTemplate;
    if (existingTemplateId) {
      template = await this.templates.update(
        existingTemplateId,
        null,
        baseCity,
        [],
        null,
        isMainPage,
        dto.label,
        {
          outputFormat: 'whitelabel_json',
          contentJson: generated.contentJson,
          generationIssues: generated.issues,
        },
      );
    } else {
      template = await this.templates.create(
        serviceId,
        null,
        baseCity,
        [],
        null,
        isMainPage,
        dto.label,
        {
          siteId: service.site_id,
          outputFormat: 'whitelabel_json',
          contentJson: generated.contentJson,
          generationIssues: generated.issues,
        },
      );
    }

    this.logger.log(
      `[PERF] template_record_saved template=${template.id} duration_ms=${Date.now() - templateSaveStartedAt}`,
    );
    let sectionsSaved = 0;
    if (!isMainPage) {
      if (existingTemplateId)
        await this.library.deleteByTemplate(existingTemplateId);
      await this.library.saveAllJson(
        serviceId,
        template.id,
        generated.sections,
        baseCity!,
        service.site_id,
      );
      sectionsSaved = generated.sections.size;
    }

    this.logger.log(
      `[PERF] template_library_saved template=${template.id} sections=${sectionsSaved} duration_ms=${Date.now() - templateSaveStartedAt}`,
    );
    const validationResult = {
      score: 100,
      issues: generated.issues.map(formatWhitelabelGenerationIssue),
      breakdown: { structure: 30, seo: 40, content: 30 },
    };
    const content = await this.contents.save(
      {
        main_keyword: mainKeyword,
        service: service.name,
        city: baseCity ?? undefined,
        tone: service.tone,
        min_words: service.min_words,
        service_notes: dto.service_notes ?? service.service_notes ?? undefined,
        related_services: dto.related_services?.length
          ? dto.related_services
          : service.related_services,
        service_id: serviceId,
        site_id: service.site_id,
        output_format: 'whitelabel_json',
        content_json: generated.contentJson,
        external_page_type: isMainPage ? 'service' : 'service_location',
        external_slug: buildExternalSlug(service.name, baseCity ?? undefined),
      },
      null,
      validationResult,
      generated.generated.page.seo_description,
      'ai',
      { isTemplate: !isMainPage },
    );
    await this.persistJsonSections(content.id, generated.sections);
    this.logger.log(
      `[PERF] template_generation_done template=${template.id} content=${content.id} service=${service.name} duration_ms=${Date.now() - totalStartedAt}`,
    );

    return {
      template,
      content,
      sections_saved: sectionsSaved,
      generation_issues: generated.issues,
    };
  }

  private async generateAndSaveFtpHtml(
    serviceId: string,
    dto: GenerateTemplateDto,
    existingTemplateId?: string,
  ) {
    const service = await this.services.findById(serviceId);
    const isMainPage = dto.is_main_page ?? false;
    const baseCity = isMainPage ? null : (dto.base_city ?? 'Lisboa');
    const mainKeyword = isMainPage
      ? service.name
      : buildLocalKeyword(service.name, baseCity);
    const images = service.images ?? [];
    const videoUrl = service.video_url ?? null;
    const relatedServices = dto.related_services?.length
      ? dto.related_services
      : (service.related_services ?? []);

    const { html: rawHtml, metaDescription } =
      await this.generation.buildHtmlRaw(
        {
          main_keyword: mainKeyword,
          service: service.name,
          city: baseCity ?? undefined,
          images,
          video_url: videoUrl ?? undefined,
          tone: service.tone,
          min_words: service.min_words,
          service_notes:
            dto.service_notes ?? service.service_notes ?? undefined,
          related_services: relatedServices,
          service_id: serviceId,
          site_id: service.site_id ?? undefined,
        },
        dto.feedback,
      );

    const extracted = isMainPage ? null : parseHtmlSections(rawHtml);
    if (extracted) validateExtractedSections(extracted.sections);

    const fragmentHtml = normalizeGeneratedHeadings(
      injectImages(rawHtml, images, mainKeyword, service.name, baseCity ?? ''),
    );
    const composed = await this.ftpHtmlContent.compose({
      service,
      fragmentHtml,
      mainKeyword,
      metaDescription,
      city: baseCity,
    });
    if (isMainPage && existingTemplateId)
      await this.library.deleteByTemplate(existingTemplateId);

    const templateSaveStartedAt = Date.now();
    const template = existingTemplateId
      ? await this.templates.update(
          existingTemplateId,
          composed.html,
          baseCity,
          images,
          videoUrl,
          isMainPage,
          dto.label,
        )
      : await this.templates.create(
          serviceId,
          composed.html,
          baseCity,
          images,
          videoUrl,
          isMainPage,
          dto.label,
          { siteId: service.site_id },
        );

    this.logger.log(
      `[PERF] ftp_template_record_saved template=${template.id} duration_ms=${Date.now() - templateSaveStartedAt}`,
    );

    let sectionsSaved = 0;
    if (!isMainPage) {
      if (existingTemplateId)
        await this.library.deleteByTemplate(existingTemplateId);
      const { sections } = extracted!;
      await this.library.saveAll(
        serviceId,
        template.id,
        sections,
        baseCity!,
        service.site_id,
      );
      sectionsSaved = sections.size;
    }

    const validationResult = this.validation.validate(
      composed.html,
      mainKeyword,
      service.min_words ?? 5000,
    );
    const content = await this.contents.save(
      {
        main_keyword: mainKeyword,
        service: service.name,
        city: baseCity ?? undefined,
        images,
        video_url: videoUrl ?? undefined,
        tone: service.tone,
        min_words: service.min_words,
        service_notes: dto.service_notes ?? service.service_notes ?? undefined,
        related_services: relatedServices,
        service_id: serviceId,
        site_id: service.site_id ?? undefined,
        external_page_type: isMainPage ? 'service' : 'service_location',
        external_slug: composed.externalSlug,
      },
      composed.html,
      validationResult,
      metaDescription,
      'ai',
      {
        ftp_remote_page_id: composed.remotePage.id,
        render_mode: 'full_document',
        deployment_status: 'not_deployed',
        external_page_url: composed.externalUrl,
        isTemplate: !isMainPage,
      },
    );
    await this.persistHtmlSections(content.id, composed.html);

    return {
      template,
      content,
      sections_saved: sectionsSaved,
      generation_issues: [],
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
