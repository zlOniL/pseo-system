export interface Content {
  hybrid_manifest?: { city: string; warnings?: string[]; sections: Array<{ section_key: string; row_id: string; version: number; strategy: 'generic' | 'local' }> } | null;
  id: string;
  created_at: string;
  site_id: string | null;
  main_keyword: string;
  service: string;
  city: string;
  neighborhood: string | null;
  html: string | null;
  score: number | null;
  score_issues: string[] | null;
  status: 'draft' | 'approved' | 'published';
  wp_post_id: number | null;
  wp_post_url: string | null;
  video_url: string | null;
  images: string[] | null;
  related_services: RelatedService[] | null;
  meta_description: string | null;
  service_id: string | null;
  generation_mode: 'ai' | 'template' | 'library' | 'hybrid';
  wordpress_category: string | null;
  output_format: 'html' | 'whitelabel_json';
  render_mode: 'fragment' | 'full_document';
  ftp_remote_page_id: string | null;
  deployment_status:
    | 'not_deployed'
    | 'pending'
    | 'published'
    | 'conflict'
    | 'failed'
    | 'rolled_back';
  last_publish_run_id: string | null;
  content_json: WhitelabelContentJson | null;
  external_page_type: 'service' | 'service_location' | 'page' | null;
  external_slug: string | null;
  external_page_id: number | null;
  external_page_url: string | null;
  ai_last_run_id?: string | null;
  ai_cost_usd?: number | null;
  ai_cost_source?: 'openrouter' | 'fallback' | 'mixed' | null;
  ai_models?: string[] | null;
  ai_cache_savings_usd?: number | null;
  ai_cache_hit_rate?: number | null;
  ai_call_count?: number | null;
}

export type ContentSummary = Omit<Content, 'html'>;

export interface ContentSection {
  id: string;
  content_id: string;
  section_key: string;
  sort_order: number;
  output_format: 'html' | 'whitelabel_json';
  html: string | null;
  content_json: unknown;
  word_count: number;
  generation_status: 'pending' | 'generating' | 'done' | 'failed';
  created_at: string;
  updated_at: string;
}

export interface PaginatedContents {
  data: ContentSummary[];
  total: number;
  page: number;
  limit: number;
}

export interface RelatedService {
  name: string;
  url: string;
}

export interface GenerateInput {
  main_keyword: string;
  service: string;
  city?: string;
  neighborhood?: string;
  tone?: string;
  min_words?: number;
  related_services?: RelatedService[];
  images?: string[];
  video_url?: string;
  locality_notes?: string;
  service_notes?: string;
  skip_backlinks?: boolean;
  wordpress_category?: string;
  site_id?: string;
}

export interface RegenerateInput extends GenerateInput {
  content_id: string;
  feedback?: string;
}

// ── Services ─────────────────────────────────────────────────────────────────

export interface Service {
  id: string;
  created_at: string;
  site_id: string | null;
  name: string;
  slug: string;
  video_url: string | null;
  images: string[];
  related_services: RelatedService[];
  service_notes: string | null;
  tone: string;
  min_words: number;
  status: 'active' | 'archived';
  wordpress_category: string | null;
  featured_image_asset_id: string | null;
  featured_image_alt: string | null;
  featured_image_url?: string | null;
  template_html: string | null;
  template_base_city: string | null;
  seo_title: string | null;
  seo_description: string | null;
}

export type CreateServiceInput = Omit<
  Service,
  | 'id'
  | 'created_at'
  | 'slug'
  | 'status'
  | 'template_html'
  | 'template_base_city'
  | 'featured_image_url'
>;

export interface GenerateTemplateInput {
  base_city?: string;
  service_notes?: string;
  feedback?: string;
  related_services?: RelatedService[];
  is_main_page?: boolean;
  label?: string;
}

export interface TemplateResult {
  content: Content;
  service: Service;
}

// ── Service Templates ─────────────────────────────────────────────────────────

export interface ServiceTemplate {
  id: string;
  created_at: string;
  service_id: string;
  site_id: string | null;
  version: number;
  html: string | null;
  content_json: WhitelabelContentJson | null;
  output_format: 'html' | 'whitelabel_json';
  base_city: string | null;
  images: string[];
  video_url: string | null;
  is_main_page: boolean;
  label: string | null;
  generation_issues: WhitelabelGenerationIssue[];
}

export interface GenerateTemplateResult {
  template: ServiceTemplate;
  content: Content;
  sections_saved: number;
  generation_issues: WhitelabelGenerationIssue[];
}

export interface WhitelabelGenerationIssue {
  section_key: string;
  severity: 'warning' | 'error';
  code:
    | 'rate_limit'
    | 'invalid_json'
    | 'invalid_blocks'
    | 'structure'
    | 'external_links'
    | 'word_count'
    | 'generation_error'
    | 'final_word_count';
  message: string;
  attempts: number;
}

export interface SectionLibrarySummary {
  section_key: string;
  version_count: number;
}

// ── Queue ─────────────────────────────────────────────────────────────────────

export interface QueueItem {
  content?: { id: string; status: 'draft' | 'approved' | 'published'; created_at: string } | null;
  id: string;
  created_at: string;
  site_id: string | null;
  service_id: string;
  city: string | null;
  status: 'pending' | 'processing' | 'done' | 'failed';
  job_type: 'page' | 'template';
  mode: 'ai' | 'template' | 'library' | 'hybrid';
  template_id: string | null;
  payload: GenerateTemplateInput | null;
  content_id: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  attempts: number;
  service?: {
    id: string;
    name: string;
    site_id: string | null;
  } | null;
}

export interface WpCategory {
  id: number;
  name: string;
  slug: string;
  parent: number;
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
  job_type?: 'page' | 'template';
  city?: string;
  cities?: string[];
  from?: string;
  to?: string;
  has_error?: boolean;
  queue_order?: boolean;
  page?: number;
  limit?: number;
}

export interface PaginatedQueueItems {
  data: QueueItem[];
  total: number;
  page: number;
  limit: number;
}

// ── Cities ────────────────────────────────────────────────────────────────────

export interface RegionWithCities {
  region: string;
  cities: string[];
}

// ── WordPress Media ───────────────────────────────────────────────────────────

export interface MediaItem {
  id: number | string;
  title: string;
  url: string;
  mime_type: string;
  date: string;
  thumbnail: string | null;
  alt?: string | null;
}

export interface MediaResponse {
  items: MediaItem[];
  total: number;
  total_pages: number;
  page: number;
}

export interface MediaAsset {
  id: string;
  created_at: string;
  updated_at: string;
  site_id: string | null;
  bucket: string;
  storage_path: string;
  public_url: string;
  title: string;
  alt: string | null;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  tags: string[];
  source: string;
}

// ── Bulk Operations ───────────────────────────────────────────────────────────

export interface BulkPublishResult {
  id: string;
  success: boolean;
  data?: Content;
  error?: string;
}

export interface Site {
  id: string;
  created_at: string;
  updated_at: string;
  name: string;
  domain: string;
  integration_type: 'wordpress' | 'whitelabel_api' | 'ftp_html';
  wordpress_base_url: string | null;
  status: 'active' | 'archived';
  has_api_token: boolean;
  has_wordpress_secret: boolean;
}

export interface CreateSiteInput {
  name: string;
  domain: string;
  integration_type: 'wordpress' | 'whitelabel_api' | 'ftp_html';
  api_token?: string;
  wordpress_base_url?: string;
  wordpress_secret?: string;
}

export interface FtpSiteConfig {
  site_id: string;
  host: string;
  port: number;
  security_mode: 'plain' | 'explicit_tls';
  username: string;
  remote_root: string;
  backup_root: string;
  public_base_url: string;
  passive_mode: boolean;
  default_template_remote_path: string | null;
  connection_status: 'untested' | 'ok' | 'failed';
  has_ftp_password: boolean;
  created_at: string;
  updated_at: string;
}

export interface FtpConnectionTestResult {
  ok: boolean;
  code?: 'auth' | 'dns' | 'timeout' | 'not_found' | 'unknown';
  message?: string;
}

export interface FtpRemotePageCheckResult {
  status: 'found' | 'not_found' | 'unavailable';
  remote_path: string;
  attempted_ftp_path?: string;
  attempted_ftp_directory?: string;
  public_url?: string;
  size?: number;
  modified_at?: string | null;
  cookie_banner?: FtpCookieBannerCheck;
  error?: string;
}

export interface FtpCookieBannerCheck {
  status:
    | 'valid'
    | 'missing_reference'
    | 'missing_target'
    | 'content_missing'
    | 'different';
  repaired: boolean;
  message: string;
}

export interface FtpRemotePageImportResult {
  status: 'imported' | 'manual_boundary_required';
  remote_page: {
    id: string;
    site_id: string;
    service_id: string | null;
    remote_path: string;
    public_url: string | null;
    last_seen_hash: string | null;
    last_seen_size: number | null;
    last_seen_modified_at: string | null;
    import_status: 'pending' | 'imported' | 'manual_boundary_required' | 'failed';
    active_template_version_id: string | null;
  };
  template_version: {
    id: string;
    remote_page_id: string;
    version: number;
    source_hash: string;
    source_encoding: string;
    status: 'active' | 'archived' | 'invalid';
  } | null;
  cookie_banner?: FtpCookieBannerCheck;
  boundary_issue?: string;
  managed_content_preview?: string;
}

export interface FtpRemotePageTemplateStatus {
  remote_page: FtpRemotePageImportResult['remote_page'] | null;
  template_version: FtpRemotePageImportResult['template_version'];
}

export interface UpsertFtpSiteConfigInput {
  host: string;
  port?: number;
  security_mode: 'plain' | 'explicit_tls';
  username: string;
  password?: string;
  remote_root: string;
  backup_root: string;
  public_base_url: string;
  passive_mode?: boolean;
  default_template_remote_path?: string;
}

export interface WhitelabelContentJson {
  topbar?: { left?: string[] };
  hero?: Record<string, unknown>;
  form?: Record<string, unknown>;
  article?:
    | { blocks?: Array<Record<string, unknown>> }
    | Array<Record<string, unknown>>;
  faqs?: Array<{ question: string; answer: string }>;
}
