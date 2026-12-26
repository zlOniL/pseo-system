-- The rolling deploy may briefly leave the previous application running.
-- Only the transactional claimant below may start another job after this migration.
alter table public.queue
  add column batch_position integer,
  add column claim_deadline_at timestamptz,
  add column recovery_count smallint not null default 0;

create index queue_pending_fifo_idx on public.queue
  (created_at, batch_position, id) where status = 'pending';

create function public.guard_queue_claim() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status = 'processing' and
     (tg_op = 'INSERT' or old.status is distinct from 'processing') and
     current_setting('bib.queue_claim', true) is distinct from 'allowed' then
    return null;
  end if;
  return new;
end;
$$;

create trigger guard_queue_claim
before insert or update of status on public.queue
for each row execute function public.guard_queue_claim();

create function public.claim_next_queue_item() returns setof public.queue
language plpgsql set search_path = ''
as $$
declare
  claim_time timestamptz;
begin
  -- Serialize recovery and the selection of a single global job across deploys.
  perform pg_advisory_xact_lock(60321, 1);
  claim_time := clock_timestamp();

  update public.queue
  set status = case when content_id is not null then 'done'
                    when recovery_count < 2 then 'pending' else 'failed' end,
      recovery_count = recovery_count + 1,
      error = case when content_id is null and recovery_count >= 2
        then 'O trabalho excedeu o prazo em três tentativas.' end,
      finished_at = case when content_id is not null or recovery_count >= 2 then claim_time end,
      started_at = case when content_id is null and recovery_count < 2 then null else started_at end,
      hybrid_state = case when content_id is null then hybrid_state end,
      claim_token = null,
      heartbeat_at = null,
      claim_deadline_at = null
  where status = 'processing'
    and (
      (claim_deadline_at is not null and (
        claim_deadline_at <= claim_time or heartbeat_at <= claim_time - interval '2 minutes'
      ))
      or (claim_deadline_at is null and
          coalesce(heartbeat_at, started_at, created_at) <= claim_time - interval '20 minutes')
    );

  if exists (select 1 from public.queue where status = 'processing') then
    return;
  end if;

  perform set_config('bib.queue_claim', 'allowed', true);
  return query
    update public.queue q
    set status = 'processing',
        attempts = q.attempts + 1,
        started_at = claim_time,
        heartbeat_at = claim_time,
        claim_token = gen_random_uuid(),
        claim_deadline_at = claim_time + interval '45 minutes'
    where q.id = (
      select p.id from public.queue p
      where p.status = 'pending'
      order by p.created_at, p.batch_position nulls last, p.id
      limit 1 for update
    )
    returning q.*;
  perform set_config('bib.queue_claim', '', true);
end;
$$;

create function public.renew_queue_claim(p_job_id uuid, p_claim_token uuid) returns boolean
language plpgsql set search_path = ''
as $$
begin
  update public.queue
  set heartbeat_at = clock_timestamp()
  where id = p_job_id and status = 'processing' and claim_token = p_claim_token
    and claim_deadline_at > clock_timestamp()
    and heartbeat_at > clock_timestamp() - interval '2 minutes';
  return found;
end;
$$;

-- Keep the provider budget and renew activity only for an active claim.
create or replace function public.reserve_queue_ai_call(
  p_queue_id uuid, p_claim_token uuid, p_max_calls integer default 40
) returns boolean
language plpgsql set search_path = ''
as $$
begin
  update public.queue
  set ai_call_count = ai_call_count + 1, heartbeat_at = clock_timestamp()
  where id = p_queue_id and status = 'processing' and claim_token = p_claim_token
    and ai_call_count < p_max_calls
    and (claim_deadline_at is null or (
      claim_deadline_at > clock_timestamp()
      and heartbeat_at > clock_timestamp() - interval '2 minutes'
    ));
  return found;
end;
$$;

create function public.enqueue_locality_pages(p_rows jsonb) returns setof public.queue
language plpgsql set search_path = ''
as $$
declare
  request public.queue;
  enqueued_at timestamptz;
begin
  -- Keep batches contiguous and make simultaneous duplicate requests harmless.
  perform pg_advisory_xact_lock(60321, 1);
  enqueued_at := clock_timestamp();
  for request in
    select * from jsonb_populate_recordset(null::public.queue, p_rows)
    order by batch_position
  loop
    if not coalesce(request.payload->>'recreate' = 'true', false) and exists (
      select 1 from public.contents
      where service_id = request.service_id and city = request.city and not is_template
    ) then
      continue;
    end if;

    delete from public.queue
    where service_id = request.service_id and city = request.city
      and job_type = 'page' and status in ('done', 'failed');

    return query
      insert into public.queue (service_id, site_id, city, mode, template_id, payload,
                                batch_position, created_at)
      values (request.service_id, request.site_id, request.city, request.mode,
              request.template_id, request.payload, request.batch_position, enqueued_at)
      on conflict (service_id, city) where job_type = 'page' do nothing
      returning *;
  end loop;
end;
$$;

create function public.save_queued_content(p_job_id uuid, p_claim_token uuid, p_content jsonb)
returns setof public.contents
language plpgsql set search_path = ''
as $$
declare
  job public.queue;
  content public.contents;
  previous_ids uuid[];
begin
  select * into job from public.queue
  where id = p_job_id and status = 'processing' and claim_token = p_claim_token
    and claim_deadline_at > clock_timestamp()
    and heartbeat_at > clock_timestamp() - interval '2 minutes'
  for update;
  if not found then
    raise exception 'A atribuição do trabalho expirou.';
  end if;

  if job.content_id is not null then
    return query select * from public.contents where id = job.content_id;
    return;
  end if;

  content := jsonb_populate_record(null::public.contents, p_content);
  if content.service_id is distinct from job.service_id
      or (job.job_type = 'page' and content.city is distinct from job.city) then
    raise exception 'A página não corresponde ao trabalho da fila.';
  end if;

  if job.job_type = 'page' then
    select array_agg(id) into previous_ids from (
      select id from public.contents
      where service_id = job.service_id and city = job.city and not is_template
      for update
    ) previous;

    -- Protect a page published between enqueue and the final save.
    if not coalesce(job.payload->>'recreate' = 'true', false) then
      select * into content from public.contents
      where id = any(previous_ids) and status = 'published'
      order by created_at desc, id limit 1;
      if found then
        update public.queue set content_id = content.id where id = job.id;
        return next content;
        return;
      end if;
      content := jsonb_populate_record(null::public.contents, p_content);
    end if;
  end if;

  insert into public.contents (
    main_keyword, site_id, service, city, neighborhood, html, score, score_issues,
    video_url, images, related_services, meta_description, service_id, generation_mode,
    wordpress_category, output_format, content_json, external_page_type, external_slug,
    hybrid_manifest, ftp_remote_page_id, render_mode, deployment_status, external_page_url,
    is_template
  ) values (
    content.main_keyword, content.site_id, content.service, content.city,
    content.neighborhood, content.html, content.score, content.score_issues,
    content.video_url, content.images, content.related_services, content.meta_description,
    content.service_id, content.generation_mode, content.wordpress_category, content.output_format,
    content.content_json, content.external_page_type, content.external_slug,
    content.hybrid_manifest, content.ftp_remote_page_id, coalesce(content.render_mode, 'fragment'),
    coalesce(content.deployment_status, 'not_deployed'), content.external_page_url,
    coalesce(content.is_template, false)
  ) returning * into content;

  if previous_ids is not null then
    -- Keep the existing replacement behavior, with insertion and cleanup in one transaction.
    delete from public.queue where content_id = any(previous_ids) and id <> job.id;
    delete from public.contents where id = any(previous_ids);
  end if;
  update public.queue set content_id = content.id where id = job.id;
  return next content;
end;
$$;

create function public.save_queued_template(p_job_id uuid, p_claim_token uuid, p_template jsonb)
returns setof public.service_templates
language plpgsql set search_path = ''
as $$
declare
  job public.queue;
  template public.service_templates;
begin
  select * into job from public.queue
  where id = p_job_id and job_type = 'template'
    and status = 'processing' and claim_token = p_claim_token
    and claim_deadline_at > clock_timestamp()
    and heartbeat_at > clock_timestamp() - interval '2 minutes'
  for update;
  if not found then
    raise exception 'A atribuição do trabalho expirou.';
  end if;
  if job.template_id is not null then
    return query select * from public.service_templates where id = job.template_id;
    return;
  end if;

  template := jsonb_populate_record(null::public.service_templates, p_template);
  if template.service_id is distinct from job.service_id then
    raise exception 'O template não corresponde ao trabalho da fila.';
  end if;
  insert into public.service_templates (
    service_id, site_id, version, html, content_json, output_format, base_city,
    images, video_url, is_main_page, label, generation_issues
  ) values (
    template.service_id, template.site_id, template.version, template.html,
    template.content_json, template.output_format, template.base_city, template.images,
    template.video_url, template.is_main_page, template.label, template.generation_issues
  ) returning * into template;

  update public.queue set template_id = template.id where id = job.id;
  return next template;
end;
$$;

revoke execute on function public.guard_queue_claim() from public, anon, authenticated;
revoke execute on function public.claim_next_queue_item() from public, anon, authenticated;
revoke execute on function public.renew_queue_claim(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.reserve_queue_ai_call(uuid, uuid, integer) from public, anon, authenticated;
revoke execute on function public.enqueue_locality_pages(jsonb) from public, anon, authenticated;
revoke execute on function public.save_queued_content(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.claim_next_queue_item() to service_role;
grant execute on function public.renew_queue_claim(uuid, uuid) to service_role;
grant execute on function public.reserve_queue_ai_call(uuid, uuid, integer) to service_role;
grant execute on function public.enqueue_locality_pages(jsonb) to service_role;
grant execute on function public.save_queued_content(uuid, uuid, jsonb) to service_role;
revoke execute on function public.save_queued_template(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_queued_template(uuid, uuid, jsonb) to service_role;
