import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { SupabaseService } from '../common/supabase.service';
import { DbCountResult, DbResult } from '../common/supabase.types';
import { Content, ContentsService } from '../contents/contents.service';
import { GenerateTemplateDto } from '../services/dto/generate-template.dto';

import { HybridManifest } from '../service-templates/hybrid.service';
import { aiModelSelection } from '../ai/ai-model-selection';
import { OpenRouterCreditsService } from '../ai/openrouter-credits.service';

export type QueueJobType = 'page' | 'template';

export interface TemplateQueuePayload extends GenerateTemplateDto {
  template_id?: string;
  recreate?: boolean;
  ai_model?: string;
}

export interface QueueItem {
  hybrid_state?: HybridManifest | null;
  id: string;
  created_at: string;
  site_id: string | null;
  service_id: string;
  city: string | null;
  status: 'pending' | 'processing' | 'done' | 'failed';
  job_type: QueueJobType;
  mode: 'ai' | 'template' | 'library' | 'hybrid';
  template_id: string | null;
  payload: TemplateQueuePayload | null;
  content_id: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  attempts: number;
  claim_token: string | null;
  heartbeat_at: string | null;
  ai_call_count: number;
}

export interface QueueItemWithService extends QueueItem {
  content: { id: string; status: 'draft' | 'approved' | 'published'; created_at: string } | null;
  service: {
    id: string;
    name: string;
    site_id: string | null;
  } | null;
}

export interface QueueStats {
  pending: number;
  processing: number;
  done: number;
  failed: number;
}

export interface QueueFilters {
  status?: string;
  site_id?: string;
  service_id?: string;
  mode?: string;
  job_type?: string;
  city?: string;
  cities?: string;
  from?: string;
  to?: string;
  has_error?: boolean;
  service_ids?: string[];
  queue_order?: boolean;
}

export interface PaginatedQueueItems {
  data: QueueItemWithService[];
  total: number;
  page: number;
  limit: number;
}

const VALID_PAGE_LIMITS = [50, 100, 250, 500, 1000];
const DEFAULT_PAGE_LIMIT = 50;
const EMPTY_UUID = '00000000-0000-0000-0000-000000000000';
const SUPABASE_IN_CHUNK_SIZE = 25;
const QUEUE_SUMMARY_COLUMNS =
  'id,created_at,site_id,service_id,city,status,job_type,mode,template_id,payload,content_id,error,started_at,finished_at,attempts,heartbeat_at,ai_call_count';

@Injectable()
export class QueueService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly contents: ContentsService,
    private readonly credits: OpenRouterCreditsService,
  ) {}

  async saveHybridState(id: string, state: HybridManifest): Promise<void> {
    const { error } = await this.supabase
      .getClient()
      .from('queue')
      .update({ hybrid_state: state })
      .eq('id', id);
    if (error) throw new BadRequestException(error.message);
  }

  async enqueue(
    serviceId: string,
    cities: string[],
    mode: 'ai' | 'template' | 'library' | 'hybrid' = 'ai',
    templateId?: string,
    existing: 'skip' | 'recreate' = 'skip',
  ): Promise<QueueItem[]> {
    const { data: service, error: serviceError } = (await this.supabase
      .getClient()
      .from('services')
      .select('site_id')
      .eq('id', serviceId)
      .single()) as DbResult<{ site_id: string | null }>;

    if (serviceError) {
      throw new NotFoundException(
        `Servico ${serviceId} nao encontrado. Selecione um servico valido antes de gerar localidades.`,
      );
    }

    const mainPage = await this.contents.findLatestMainPageByService(
      serviceId,
      'published',
    );
    if (!mainPage) {
      throw new BadRequestException(
        'Publique a pagina principal deste servico antes de gerar paginas de localidade.',
      );
    }

    // Remove failed and done items so they can be re-queued fresh
    await this.supabase
      .getClient()
      .from('queue')
      .delete()
      .eq('service_id', serviceId)
      .eq('job_type', 'page')
      .in('city', cities)
      .in('status', ['failed', 'done']);

    const { data: activeItems, error: activeItemsError } = (await this.supabase
      .getClient()
      .from('queue')
      .select('city')
      .eq('service_id', serviceId)
      .eq('job_type', 'page')
      .in('city', cities)
      .in('status', ['pending', 'processing'])) as DbResult<
      Array<{ city: string }>
    >;

    if (activeItemsError)
      throw new BadRequestException(activeItemsError.message);

    const activeCities = new Set(activeItems?.map((item) => item.city) ?? []);
    const existingCities = new Set(
      (await this.findExistingPages(serviceId, cities)).map((content) =>
        content.city.trim(),
      ),
    );
    const citiesToEnqueue =
      existing === 'skip'
        ? cities.filter((city) => !existingCities.has(city))
        : cities;

    const rows = citiesToEnqueue
      .filter((city) => !activeCities.has(city))
      .map((city) => ({
        service_id: serviceId,
        site_id: service?.site_id ?? null,
        city,
        status: 'pending',
        job_type: 'page',
        mode,
        template_id: templateId ?? null,
        payload: existing === 'recreate' || aiModelSelection.selected()
          ? {
              ...(existing === 'recreate' ? { recreate: true } : {}),
              ...(aiModelSelection.selected() ? { ai_model: aiModelSelection.selected() } : {}),
            }
          : null,
      }));

    if (rows.length === 0) return [];

    const { data, error } = (await this.supabase
      .getClient()
      .from('queue')
      .insert(rows)
      .select()) as DbResult<QueueItem[]>;

    if (error) throw new BadRequestException(error.message);
    return data ?? [];
  }

  async findExistingPages(
    serviceId: string,
    cities: string[],
  ): Promise<Array<Pick<Content, 'id' | 'city' | 'status'>>> {
    return this.contents.findByServiceAndCities(serviceId, cities);
  }

  async enqueueTemplates(
    serviceId: string,
    templates: TemplateQueuePayload[],
  ): Promise<QueueItem[]> {
    const client = this.supabase.getClient();
    const { data: service, error: serviceError } = (await client
      .from('services')
      .select('site_id')
      .eq('id', serviceId)
      .single()) as DbResult<{ site_id: string | null }>;

    if (serviceError) {
      throw new NotFoundException(
        `Servico ${serviceId} nao encontrado. Selecione um servico valido antes de criar templates.`,
      );
    }

    const mainPageRequests = templates.filter((template) => template.is_main_page);
    if (mainPageRequests.length > 1) {
      throw new BadRequestException(
        'Adicione apenas uma pagina principal por vez para este servico.',
      );
    }

    if (mainPageRequests.length === 1) {
      const { data: activeJobs, error: activeJobsError } = (await client
        .from('queue')
        .select('payload')
        .eq('service_id', serviceId)
        .eq('job_type', 'template')
        .eq('payload->>is_main_page', 'true')
        .in('status', ['pending', 'processing'])) as DbResult<
        Array<{ payload: TemplateQueuePayload | null }>
      >;

      if (activeJobsError) throw new BadRequestException(activeJobsError.message);
      if (activeJobs?.some((job) => job.payload?.is_main_page)) {
        throw new ConflictException(
          'Ja existe uma criacao de pagina principal na fila para este servico.',
        );
      }
    }

    const rows = templates.map((template) => {
      const isMainPage = template.is_main_page ?? false;
      const city = isMainPage ? null : template.base_city?.trim() || 'Lisboa';
      return {
        service_id: serviceId,
        site_id: service?.site_id ?? null,
        city,
        status: 'pending',
        job_type: 'template' as const,
        // The column remains non-null for backwards compatibility with page jobs.
        mode: 'ai' as const,
        template_id: template.template_id ?? null,
        payload: {
          ...template,
          ...(aiModelSelection.selected() ? { ai_model: aiModelSelection.selected() } : {}),
          base_city: city ?? undefined,
          is_main_page: isMainPage,
        },
      };
    });

    const { data, error } = (await this.supabase
      .getClient()
      .from('queue')
      .insert(rows)
      .select()) as DbResult<QueueItem[]>;

    if (error?.code === '23505' && mainPageRequests.length === 1) {
      throw new ConflictException(
        'Ja existe uma criacao de pagina principal na fila para este servico.',
      );
    }
    if (error) throw new BadRequestException(error.message);
    return data ?? [];
  }

  async pickNext(): Promise<QueueItem | null> {
    const { data, error } = (await this.supabase
      .getClient()
      .from('queue')
      .select()
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()) as DbResult<QueueItem>;

    if (error) throw new BadRequestException(error.message);
    return data;
  }

  async pickAndClaim(
    mode: 'ai' | 'template' | 'library' | 'hybrid',
    jobType: QueueJobType = 'page',
  ): Promise<QueueItem | null> {
    const modeFilter =
      mode === 'ai' ? 'mode.eq.ai,mode.is.null' : `mode.eq.${mode}`;

    const { data: item } = (await this.supabase
      .getClient()
      .from('queue')
      .select()
      .eq('status', 'pending')
      .eq('job_type', jobType)
      .or(modeFilter)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()) as DbResult<QueueItem>;

    if (!item) return null;

    const now = new Date().toISOString();
    const { data: claimed } = (await this.supabase
      .getClient()
      .from('queue')
      .update({
        status: 'processing',
        started_at: now,
        heartbeat_at: now,
        claim_token: randomUUID(),
        attempts: item.attempts + 1,
      })
      .eq('id', item.id)
      .eq('status', 'pending')
      .select()
      .maybeSingle()) as DbResult<QueueItem>;

    return claimed ?? null;
  }

  async hasPending(
    mode?: 'ai' | 'template' | 'library' | 'hybrid',
    jobType: QueueJobType = 'page',
  ): Promise<boolean> {
    let query = this.supabase
      .getClient()
      .from('queue')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'pending')
      .eq('job_type', jobType);

    if (mode) {
      query =
        mode === 'ai'
          ? query.or('mode.eq.ai,mode.is.null')
          : query.eq('mode', mode);
    }

    const { count, error } = (await query) as DbCountResult<null>;
    if (error) throw new BadRequestException(error.message);
    return (count ?? 0) > 0;
  }

  async markProcessing(id: string): Promise<void> {
    // First read current attempts
    const { data: row } = (await this.supabase
      .getClient()
      .from('queue')
      .select('attempts')
      .eq('id', id)
      .single()) as DbResult<{ attempts: number | null }>;

    await this.supabase
      .getClient()
      .from('queue')
      .update({
        status: 'processing',
        started_at: new Date().toISOString(),
        attempts: (row?.attempts ?? 0) + 1,
      })
      .eq('id', id);
  }

  async markDone(
    id: string,
    contentId: string,
    claimToken: string,
    templateId?: string,
  ): Promise<void> {
    const { data, error } = await this.supabase
      .getClient()
      .from('queue')
      .update({
        status: 'done',
        error: null,
        hybrid_state: null,
        content_id: contentId,
        ...(templateId && { template_id: templateId }),
        finished_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('status', 'processing')
      .eq('claim_token', claimToken)
      .select('id');
    if (error) throw new BadRequestException(`Falha ao concluir trabalho: ${error.message}`);
    if (!data?.length) throw new NotFoundException('Trabalho não encontrado ou atribuído a outro worker ao concluir.');
    void this.credits.refreshAfterQueueItem();
  }

  async markFailed(id: string, errorMsg: string, claimToken: string): Promise<void> {
    const { data, error } = await this.supabase
      .getClient()
      .from('queue')
      .update({
        status: 'failed',
        error: errorMsg,
        finished_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('status', 'processing')
      .eq('claim_token', claimToken)
      .select('id');
    if (error) throw new BadRequestException(error.message);
    if (data?.length) void this.credits.refreshAfterQueueItem();
  }

  async recoverStuckProcessing(): Promise<void> {
    const staleBefore = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    await this.supabase
      .getClient()
      .from('queue')
      .update({
        status: 'pending',
        started_at: null,
        heartbeat_at: null,
        claim_token: null,
      })
      .eq('status', 'processing')
      .lt('heartbeat_at', staleBefore);
  }

  async heartbeat(id: string, claimToken: string): Promise<boolean> {
    const { data, error } = (await this.supabase
      .getClient()
      .from('queue')
      .update({ heartbeat_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', 'processing')
      .eq('claim_token', claimToken)
      .select('id')
      .maybeSingle()) as DbResult<{ id: string }>;
    if (error) throw new BadRequestException(error.message);
    return Boolean(data);
  }

  async findByService(serviceId: string): Promise<QueueItem[]> {
    const { data, error } = (await this.supabase
      .getClient()
      .from('queue')
      .select(QUEUE_SUMMARY_COLUMNS)
      .eq('service_id', serviceId)
      .order('created_at', { ascending: true })) as DbResult<QueueItem[]>;

    if (error) throw new BadRequestException(error.message);
    return data as QueueItem[];
  }

  async findAll(
    filters: QueueFilters = {},
    pagination: { page?: number; limit?: number } = {},
  ): Promise<PaginatedQueueItems> {
    const resolvedFilters = await this.resolveSiteFilter(filters);
    const page = Math.max(1, pagination.page ?? 1);
    const requestedLimit = Number(pagination.limit);
    const limit = VALID_PAGE_LIMITS.includes(requestedLimit)
      ? requestedLimit
      : DEFAULT_PAGE_LIMIT;
    const fromIndex = (page - 1) * limit;
    const toIndex = fromIndex + limit - 1;

    let countQuery = this.supabase
      .getClient()
      .from('queue')
      .select('id', { count: 'exact', head: true });

    countQuery = this.applyFilters(countQuery, resolvedFilters);

    const { count, error: countError } =
      (await countQuery) as DbCountResult<null>;
    if (countError) throw new BadRequestException(countError.message);

    const total = count ?? 0;
    if (fromIndex >= total) {
      return { data: [], total, page, limit };
    }

    let query = this.supabase
      .getClient()
      .from('queue')
      .select(QUEUE_SUMMARY_COLUMNS)
      .range(fromIndex, toIndex);

    query = resolvedFilters.queue_order
      ? query
          // Active work must remain visible even when its original queue entry is old.
          .order('status', { ascending: false })
          .order('created_at', { ascending: false })
      : query
          .order('status', { ascending: false })
          .order('created_at', { ascending: false });

    query = this.applyFilters(query, resolvedFilters);

    const { data, error } = (await query) as DbResult<QueueItem[]>;
    if (error) throw new BadRequestException(error.message);

    return {
      data: await this.attachServices(data ?? []),
      total,
      page,
      limit,
    };
  }

  async getStats(filters: QueueFilters = {}): Promise<QueueStats> {
    const resolvedFilters = await this.resolveSiteFilter(filters);
    const statuses = ['pending', 'processing', 'done', 'failed'] as const;
    const requestedStatuses = resolvedFilters.status
      ? resolvedFilters.status.split(',').filter(Boolean)
      : [];
    const counts = await Promise.all(
      statuses.map(async (s) => {
        if (requestedStatuses.length > 0 && !requestedStatuses.includes(s)) {
          return [s, 0] as const;
        }

        let query = this.supabase
          .getClient()
          .from('queue')
          .select('id', { count: 'exact', head: true })
          .eq('status', s);

        const { status: _status, ...filterWithoutStatus } = resolvedFilters;
        query = this.applyFilters(query, filterWithoutStatus);

        const { count, error } = (await query) as DbCountResult<null>;
        if (error) throw new BadRequestException(error.message);
        return [s, count ?? 0] as const;
      }),
    );
    return Object.fromEntries(counts) as unknown as QueueStats;
  }

  async remove(id: string): Promise<void> {
    const { data, error } = (await this.supabase
      .getClient()
      .from('queue')
      .select('status')
      .eq('id', id)
      .single()) as DbResult<{ status: QueueItem['status'] }>;

    if (error || !data)
      throw new NotFoundException(`Queue item ${id} not found`);
    if (!['pending', 'failed'].includes(data.status)) {
      throw new BadRequestException(
        'So e possivel remover itens pendentes ou falhados. Aguarde o processamento terminar.',
      );
    }

    await this.supabase.getClient().from('queue').delete().eq('id', id);
  }

  async bulkRemove(
    ids: string[],
  ): Promise<{ deleted: number; skipped: number }> {
    let deleted = 0;

    for (let i = 0; i < ids.length; i += SUPABASE_IN_CHUNK_SIZE) {
      const chunk = ids.slice(i, i + SUPABASE_IN_CHUNK_SIZE);
      const { data, error } = (await this.supabase
        .getClient()
        .from('queue')
        .select('id, status')
        .in('id', chunk)) as DbResult<
        Array<{ id: string; status: QueueItem['status'] }>
      >;

      if (error) throw new BadRequestException(error.message);

      const deletableIds = (data ?? [])
        .filter((item) => ['pending', 'failed'].includes(item.status))
        .map((item) => item.id);

      if (deletableIds.length > 0) {
        const { error: deleteError } = await this.supabase
          .getClient()
          .from('queue')
          .delete()
          .in('id', deletableIds);

        if (deleteError) throw new BadRequestException(deleteError.message);
        deleted += deletableIds.length;
      }
    }

    return {
      deleted,
      skipped: ids.length - deleted,
    };
  }

  async bulkRetry(ids: string[]): Promise<QueueItem[]> {
    const retried: QueueItem[] = [];

    for (let i = 0; i < ids.length; i += SUPABASE_IN_CHUNK_SIZE) {
      const { data, error } = (await this.supabase
        .getClient()
        .from('queue')
        .update({
          status: 'pending',
          error: null,
          started_at: null,
          finished_at: null,
          heartbeat_at: null,
          claim_token: null,
          ai_call_count: 0,
        })
        .in('id', ids.slice(i, i + SUPABASE_IN_CHUNK_SIZE))
        .eq('status', 'failed')
        .select()) as DbResult<QueueItem[]>;

      if (error) throw new BadRequestException(error.message);
      retried.push(...(data ?? []));
    }

    return retried;
  }

  async retry(id: string): Promise<QueueItem> {
    const { data, error } = (await this.supabase
      .getClient()
      .from('queue')
      .update({
        status: 'pending',
        error: null,
        started_at: null,
        finished_at: null,
        heartbeat_at: null,
        claim_token: null,
        ai_call_count: 0,
      })
      .eq('id', id)
      .eq('status', 'failed')
      .select()
      .single()) as DbResult<QueueItem>;

    if (error || !data)
      throw new NotFoundException(`Queue item ${id} not found or not failed`);
    return data;
  }

  private applyFilters<T>(
    query: T,
    filters: QueueFilters,
  ): T {
    let next = query as any;
    const { queue_order: _queueOrder, ...filterValues } = filters;
    filters = filterValues;

    if (filters.status) {
      const statuses = filters.status.split(',').filter(Boolean);
      if (filters.status === 'pending') statuses.push('processing');
      next =
        statuses.length > 1
          ? next.in('status', statuses)
          : next.eq('status', filters.status);
    }
    if (filters.service_ids) {
      if (filters.service_ids.length === 0)
        next = next.eq('service_id', EMPTY_UUID);
      else next = next.in('service_id', filters.service_ids);
    }
    if (filters.service_id) next = next.eq('service_id', filters.service_id);
    if (filters.mode) {
      const modes = filters.mode.split(',').filter(Boolean);
      next =
        modes.length > 1
          ? next.in('mode', modes)
          : next.eq('mode', filters.mode);
    }
    if (filters.job_type) next = next.eq('job_type', filters.job_type);
    if (filters.cities) {
      const cities = filters.cities.split(',').filter(Boolean);
      if (cities.length > 0) next = next.in('city', cities);
    }
    if (filters.city) next = next.ilike('city', `%${filters.city}%`);
    const dateColumn = 'created_at';
    if (filters.from) next = next.gte(dateColumn, filters.from);
    if (filters.to) next = next.lte(dateColumn, filters.to);
    if (filters.has_error === true) next = next.not('error', 'is', null);
    if (filters.has_error === false) next = next.is('error', null);

    return next as T;
  }

  private async resolveSiteFilter(
    filters: QueueFilters,
  ): Promise<QueueFilters> {
    if (!filters.site_id) return filters;

    let serviceQuery = this.supabase
      .getClient()
      .from('services')
      .select('id')
      .eq('site_id', filters.site_id);

    if (filters.service_id)
      serviceQuery = serviceQuery.eq('id', filters.service_id);

    const { data, error } = (await serviceQuery) as DbResult<
      Array<{ id: string }>
    >;
    if (error) throw new BadRequestException(error.message);

    const { site_id: _siteId, service_id, ...rest } = filters;
    return {
      ...rest,
      service_id,
      service_ids: (data ?? []).map((service) => service.id),
    };
  }

  private async attachServices(
    items: QueueItem[],
  ): Promise<QueueItemWithService[]> {
    const serviceIds = Array.from(
      new Set(items.map((item) => item.service_id)),
    );
    if (serviceIds.length === 0) return [];

    const { data, error } = (await this.supabase
      .getClient()
      .from('services')
      .select('id,name,site_id')
      .in('id', serviceIds)) as DbResult<
      Array<{ id: string; name: string; site_id: string | null }>
    >;

    if (error) throw new BadRequestException(error.message);

    const services = new Map(
      (data ?? []).map((service) => [service.id, service]),
    );
    const contentIds = [...new Set(items.flatMap((item) => item.content_id ? [item.content_id] : []))];
    const contents = new Map<string, NonNullable<QueueItemWithService['content']>>();
    for (let i = 0; i < contentIds.length; i += SUPABASE_IN_CHUNK_SIZE) {
      const { data: rows, error: contentError } = await this.supabase.getClient()
        .from('contents').select('id,status,created_at')
        .in('id', contentIds.slice(i, i + SUPABASE_IN_CHUNK_SIZE));
      if (contentError) throw new BadRequestException(contentError.message);
      for (const row of rows ?? []) contents.set(row.id, row);
    }
    return items.map((item) => ({
      ...item,
      content: item.content_id ? contents.get(item.content_id) ?? null : null,
      service: services.get(item.service_id) ?? null,
    }));
  }
}
