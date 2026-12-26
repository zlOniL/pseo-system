import {
  Content,
  ContentSection,
  ContentSummary,
  PaginatedContents,
  GenerateInput,
  RegenerateInput,
  Service,
  CreateServiceInput,
  GenerateTemplateInput,
  TemplateResult,
  ServiceTemplate,
  GenerateTemplateResult,
  SectionLibrarySummary,
  QueueItem,
  QueueStats,
  QueueFilters,
  PaginatedQueueItems,
  RegionWithCities,
  MediaResponse,
  MediaAsset,
  BulkPublishResult,
  WpCategory,
  Site,
  CreateSiteInput,
  FtpSiteConfig,
  FtpConnectionTestResult,
  FtpRemotePageCheckResult,
  FtpRemotePageImportResult,
  FtpRemotePageTemplateStatus,
  UpsertFtpSiteConfigInput,
} from './types';
import type { OpenRouterCredits } from './openrouter-credits';

const BASE_URL = typeof window === 'undefined'
  ? (process.env.INTERNAL_API_URL ?? 'http://pseo-backend:3001')
  : '/api/backend';
export const AI_MODEL_STORAGE_KEY = 'bib-selected-ai-model';

async function errorMessage(res: Response): Promise<string> {
  const body = await res.text();
  if (!body) return `Erro ${res.status}`;

  try {
    const parsed = JSON.parse(body) as {
      message?: string | string[];
      error?: string;
    };
    const message = parsed.message ?? parsed.error;
    if (Array.isArray(message)) return message.join('\n');
    if (message) return message;
  } catch {
    // Plain-text upstream error.
  }

  return body;
}

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers);
  if (typeof window === 'undefined' && process.env.BACKEND_PROXY_TOKEN)
    headers.set('X-Backend-Token', process.env.BACKEND_PROXY_TOKEN);
  headers.set('Content-Type', 'application/json');
  if (typeof window !== 'undefined' && path !== '/ai/models') {
    const selectedModel = window.localStorage.getItem(AI_MODEL_STORAGE_KEY);
    if (selectedModel) headers.set('X-AI-Model', selectedModel);
  }
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers,
  });
  if (!res.ok) {
    throw new ApiError(await errorMessage(res), res.status);
  }
  const body = await res.text();
  return (body ? JSON.parse(body) : null) as T;
}

export const api = {
  listAiModels: () => request<{ defaultModel: string; models: string[] }>('/ai/models'),
  getOpenRouterCredits: () =>
    request<OpenRouterCredits>('/ai/credits', { cache: 'no-store' }),
  openOpenRouterCreditsStream: () => new EventSource(`${BASE_URL}/ai/credits/events`),
  generate: (input: GenerateInput) =>
    request<Content>('/generate', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  listSites: () => request<Site[]>('/sites'),

  getSite: (id: string) => request<Site>(`/sites/${id}`),

  createSite: (input: CreateSiteInput) =>
    request<Site>('/sites', { method: 'POST', body: JSON.stringify(input) }),

  updateSite: (id: string, input: Partial<CreateSiteInput>) =>
    request<Site>(`/sites/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  getFtpSiteConfig: (siteId: string) =>
    request<FtpSiteConfig | null>(`/sites/${siteId}/ftp-config`),

  upsertFtpSiteConfig: (siteId: string, input: UpsertFtpSiteConfigInput) =>
    request<FtpSiteConfig>(`/sites/${siteId}/ftp-config`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  testFtpSiteConfig: (siteId: string) =>
    request<FtpConnectionTestResult>(`/sites/${siteId}/ftp-config/test`, {
      method: 'POST',
    }),

  refreshWhitelabelBlueprints: (siteId: string) =>
    request<{ ok: boolean; blueprints: string[] }>(
      `/sites/${siteId}/whitelabel/blueprints/refresh`,
      { method: 'POST' },
    ),

  testWhitelabelApi: (siteId: string) =>
    request<{ ok: boolean }>(`/sites/${siteId}/whitelabel/test`, {
      method: 'POST',
    }),

  syncWhitelabelServiceImage: (siteId: string, serviceId: string) =>
    request<{ data: unknown }>(
      `/sites/${siteId}/whitelabel/services/${serviceId}/image/sync`,
      {
        method: 'POST',
      },
    ),

  regenerate: (input: RegenerateInput) =>
    request<Content>('/regenerate', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  listContents: (params?: {
    status?: string;
    service?: string;
    service_id?: string;
    city?: string;
    cities?: string[];
    page?: number;
    limit?: number;
    site_id?: string;
    from?: string;
    to?: string;
    exclude_templates?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.service) qs.set('service', params.service);
    if (params?.service_id) qs.set('service_id', params.service_id);
    if (params?.city) qs.set('city', params.city);
    if (params?.cities?.length) qs.set('cities', params.cities.join(','));
    if (params?.site_id) qs.set('site_id', params.site_id);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.exclude_templates) qs.set('exclude_templates', 'true');
    if (params?.page && params.page > 1) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return request<PaginatedContents>(`/contents${q ? `?${q}` : ''}`);
  },

  getContent: (id: string) => request<Content>(`/contents/${id}`),

  previewLocalityLinks: (id: string) =>
    request<{ content: Content; changed: boolean; link_count: number }>(
      `/contents/${id}/locality-links/preview`,
    ),

  refreshLocalityLinks: (id: string) =>
    request<Content>(`/contents/${id}/locality-links`, { method: 'POST' }),

  getContentSections: (id: string) =>
    request<ContentSection[]>(`/contents/${id}/sections`),

  updateContentSection: (
    id: string,
    sectionKey: string,
    input: { html?: string; content_json?: unknown },
  ) =>
    request<{ content: Content; section: ContentSection }>(
      `/contents/${id}/sections/${sectionKey}`,
      { method: 'PATCH', body: JSON.stringify(input) },
    ),

  regenerateContentSection: (
    id: string,
    sectionKey: string,
    input?: { feedback?: string },
  ) =>
    request<{ content: Content; section: ContentSection }>(
      `/contents/${id}/sections/${sectionKey}/regenerate`,
      { method: 'POST', body: JSON.stringify(input ?? {}) },
    ),

  approveContent: (id: string) =>
    request<Content>(`/contents/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'approved' }),
    }),

  publishContent: (id: string, input?: { forceRemoteConflict?: boolean }) =>
    request<Content>(`/contents/${id}/publish`, {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    }),

  deleteContent: async (id: string): Promise<void> => {
    const res = await fetch(`${BASE_URL}/contents/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      throw new ApiError(await errorMessage(res), res.status);
    }
  },

  bulkApprove: (ids: string[]) =>
    request<Content[]>('/contents/bulk-approve', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  bulkDelete: (ids: string[]) =>
    request<{ deleted: number; skipped: number }>('/contents/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  bulkPublish: (ids: string[]) =>
    request<BulkPublishResult[]>('/contents/bulk-publish', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  // ── Services ────────────────────────────────────────────────────────────────

  listServices: (siteId?: string) =>
    request<Service[]>(`/services${siteId ? `?site_id=${siteId}` : ''}`),

  getService: (id: string) => request<Service>(`/services/${id}`),

  createService: (input: CreateServiceInput) =>
    request<Service>('/services', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateService: (id: string, input: Partial<CreateServiceInput>) =>
    request<Service>(`/services/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  checkFtpRemotePage: (serviceId: string, input?: { remote_path?: string }) =>
    request<FtpRemotePageCheckResult>(
      `/services/${serviceId}/ftp-html/check-remote-page`,
      { method: 'POST', body: JSON.stringify(input ?? {}) },
    ),

  getFtpTemplateStatus: (serviceId: string, remotePath?: string) => {
    const qs = remotePath ? `?remote_path=${encodeURIComponent(remotePath)}` : '';
    return request<FtpRemotePageTemplateStatus>(
      `/services/${serviceId}/ftp-html/template-status${qs}`,
    );
  },

  importFtpRemotePage: (serviceId: string, input?: { remote_path?: string }) =>
    request<FtpRemotePageImportResult>(
      `/services/${serviceId}/ftp-html/import-remote-page`,
      { method: 'POST', body: JSON.stringify(input ?? {}) },
    ),

  deleteService: async (id: string): Promise<void> => {
    const res = await fetch(`${BASE_URL}/services/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      throw new ApiError(await errorMessage(res), res.status);
    }
  },

  // Legacy single-template endpoint (kept for backwards compat)
  generateTemplate: (serviceId: string, input: GenerateTemplateInput) =>
    request<TemplateResult>(`/services/${serviceId}/generate-template`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getServiceTemplate: (serviceId: string) =>
    request<{
      template_html: string | null;
      template_base_city: string | null;
    }>(`/services/${serviceId}/template`),

  // ── Service Templates (multi-template) ──────────────────────────────────────

  listTemplates: (serviceId: string) =>
    request<ServiceTemplate[]>(`/services/${serviceId}/templates`),

  createTemplate: (serviceId: string, input: GenerateTemplateInput) =>
    request<GenerateTemplateResult>(`/services/${serviceId}/templates`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  regenerateTemplate: (
    serviceId: string,
    templateId: string,
    input: GenerateTemplateInput,
  ) =>
    request<GenerateTemplateResult>(
      `/services/${serviceId}/templates/${templateId}`,
      {
        method: 'PUT',
        body: JSON.stringify(input),
      },
    ),

  deleteTemplate: async (
    serviceId: string,
    templateId: string,
  ): Promise<void> => {
    const res = await fetch(
      `${BASE_URL}/services/${serviceId}/templates/${templateId}`,
      { method: 'DELETE' },
    );
    if (!res.ok) {
      throw new ApiError(await errorMessage(res), res.status);
    }
  },

  renameTemplate: (serviceId: string, templateId: string, label: string) =>
    request<import('./types').ServiceTemplate>(
      `/services/${serviceId}/templates/${templateId}/label`,
      {
        method: 'PATCH',
        body: JSON.stringify({ label }),
      },
    ),

  reextractAllSections: (serviceId: string) =>
    request<{
      templates_processed: number;
      results: Array<{
        templateId: string;
        version: number;
        sections_saved: number;
      }>;
    }>(`/services/${serviceId}/templates/reextract-all`, { method: 'POST' }),

  getLibrarySummary: (serviceId: string) =>
    request<SectionLibrarySummary[]>(
      `/services/${serviceId}/templates/library-summary`,
    ),

  regenerateHybridLocal: (serviceId: string, contentId: string) => request<Content>(`/services/${serviceId}/templates/hybrid/regenerate/${contentId}`, { method: 'POST' }),

  getMainTemplateContent: (serviceId: string) =>
    request<Content | null>(`/services/${serviceId}/templates/main-content`),

  getMainTemplateContentSummary: (serviceId: string) =>
    request<{ exists: boolean; status: ContentSummary['status'] | null }>(
      `/services/${serviceId}/templates/main-content/summary`,
    ),

  enqueueTemplates: (
    serviceId: string,
    templates: Array<GenerateTemplateInput & { template_id?: string }>,
  ) =>
    request<QueueItem[]>('/queue/enqueue-templates', {
      method: 'POST',
      body: JSON.stringify({ service_id: serviceId, templates }),
    }),

  // ── Cities ───────────────────────────────────────────────────────────────────

  getCities: () => request<RegionWithCities[]>('/cities'),

  // ── Queue ─────────────────────────────────────────────────────────────────────

  enqueue: (input: {
    service_id: string;
    cities: string[];
    mode?: 'ai' | 'template' | 'library' | 'hybrid';
    template_id?: string;
    existing?: 'skip' | 'recreate';
  }) =>
    request<QueueItem[]>('/queue/enqueue', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getQueueConflicts: (serviceId: string, cities: string[]) =>
    request<Array<Pick<Content, 'id' | 'city' | 'status'>>>('/queue/conflicts', {
      method: 'POST',
      body: JSON.stringify({ service_id: serviceId, cities }),
    }),

  listQueue: (params?: QueueFilters) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.site_id) qs.set('site_id', params.site_id);
    if (params?.service_id) qs.set('service_id', params.service_id);
    if (params?.mode) qs.set('mode', params.mode);
    if (params?.job_type) qs.set('job_type', params.job_type);
    if (params?.city) qs.set('city', params.city);
    if (params?.cities?.length) qs.set('cities', params.cities.join(','));
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.has_error !== undefined)
      qs.set('has_error', String(params.has_error));
    if (params?.page && params.page > 1) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.queue_order) qs.set('queue_order', 'true');
    const q = qs.toString();
    return request<PaginatedQueueItems>(`/queue${q ? `?${q}` : ''}`);
  },

  getQueueForService: (serviceId: string) =>
    request<QueueItem[]>(`/queue/service/${serviceId}`),

  getQueueStats: (params?: Omit<QueueFilters, 'page' | 'limit'>) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.site_id) qs.set('site_id', params.site_id);
    if (params?.service_id) qs.set('service_id', params.service_id);
    if (params?.mode) qs.set('mode', params.mode);
    if (params?.job_type) qs.set('job_type', params.job_type);
    if (params?.city) qs.set('city', params.city);
    if (params?.cities?.length) qs.set('cities', params.cities.join(','));
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.has_error !== undefined)
      qs.set('has_error', String(params.has_error));
    const q = qs.toString();
    return request<QueueStats>(`/queue/stats${q ? `?${q}` : ''}`);
  },

  retryQueueItem: (id: string) =>
    request<QueueItem>(`/queue/${id}/retry`, { method: 'POST' }),

  deleteQueueItem: async (id: string): Promise<void> => {
    const res = await fetch(`${BASE_URL}/queue/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      throw new ApiError(await errorMessage(res), res.status);
    }
  },

  bulkDeleteQueue: (ids: string[]) =>
    request<{ deleted: number; skipped: number }>('/queue/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  bulkRetryQueue: (ids: string[]) =>
    request<QueueItem[]>('/queue/bulk-retry', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  // ── WordPress Media ─────────────────────────────────────────────────────────

  listMedia: (
    type: 'image' | 'video',
    page: number,
    search: string,
    siteId?: string,
  ) =>
    request<MediaResponse>(
      `/wordpress/media?type=${type}&page=${page}&search=${encodeURIComponent(search)}${siteId ? `&site_id=${siteId}` : ''}`,
    ),

  listSupabaseMedia: (
    type: 'image' | 'video',
    page: number,
    search: string,
    siteId?: string,
  ) => {
    const qs = new URLSearchParams({ type, page: String(page), search });
    if (siteId) qs.set('site_id', siteId);
    return request<MediaResponse>(`/media?${qs.toString()}`);
  },

  uploadSupabaseMedia: async (input: {
    files: Array<{ file: File; title?: string; alt?: string }>;
    site_id?: string;
    tags?: string[];
  }) => {
    const form = new FormData();
    input.files.forEach((item) => {
      form.append('files', item.file);
      form.append('titles', item.title ?? '');
      form.append('alts', item.alt ?? '');
    });
    if (input.site_id) form.set('site_id', input.site_id);
    if (input.tags?.length) form.set('tags', input.tags.join(','));

    const res = await fetch(`${BASE_URL}/media/upload`, {
      method: 'POST',
      body: form,
    });
    if (!res.ok) {
      throw new ApiError(await errorMessage(res), res.status);
    }
    return res.json() as Promise<MediaAsset[]>;
  },

  updateSupabaseMedia: (
    id: string,
    input: { title?: string; alt?: string; tags?: string[] },
  ) =>
    request<MediaAsset>(`/media/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  deleteSupabaseMedia: async (id: string): Promise<void> => {
    const res = await fetch(`${BASE_URL}/media/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      throw new ApiError(await errorMessage(res), res.status);
    }
  },

  // ── WordPress Categories ────────────────────────────────────────────────────

  getWpCategories: (siteId?: string) =>
    request<WpCategory[]>(
      `/wordpress/categories${siteId ? `?site_id=${siteId}` : ''}`,
    ),
};
