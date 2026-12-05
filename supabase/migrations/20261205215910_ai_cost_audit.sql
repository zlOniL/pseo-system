-- Track the origin of each recorded charge and summarize the last AI run on a page.
-- Existing rows remain NULL: their cost origin cannot be inferred reliably.
alter table public.ai_usage_events
  add column if not exists cost_source text
    check (cost_source in ('openrouter', 'fallback'));

alter table public.contents
  add column if not exists ai_cost_source text
    check (ai_cost_source in ('openrouter', 'fallback', 'mixed')),
  add column if not exists ai_models text[];

comment on column public.ai_usage_events.cost_source is
  'openrouter when usage.cost was returned; fallback when local token pricing was used.';
comment on column public.contents.ai_cost_source is
  'Source of the last AI run cost; mixed when calls used both sources.';
comment on column public.contents.ai_models is
  'Distinct models used in the last AI run.';
