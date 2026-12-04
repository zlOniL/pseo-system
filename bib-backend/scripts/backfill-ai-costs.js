#!/usr/bin/env node
'use strict';

const { createClient } = require('@supabase/supabase-js');

const OPENROUTER_GENERATION_URL = 'https://openrouter.ai/api/v1/generation';
const PAGE_SIZE = 500;
const MAX_LOOKUP_ATTEMPTS = 4;

class FatalLookupError extends Error {}

function parseArgs(argv) {
  const options = {
    apply: false,
    concurrency: 4,
    pageConcurrency: 4,
    contentId: null,
    limit: null,
    help: false,
  };

  for (const argument of argv) {
    if (argument === '--apply') options.apply = true;
    else if (argument === '--dry-run') options.apply = false;
    else if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument.startsWith('--concurrency=')) {
      options.concurrency = positiveInteger(argument.split('=')[1], 'concurrency');
    } else if (argument.startsWith('--page-concurrency=')) {
      options.pageConcurrency = positiveInteger(
        argument.split('=')[1],
        'page-concurrency',
      );
    } else if (argument.startsWith('--content-id=')) {
      options.contentId = argument.slice('--content-id='.length).trim() || null;
      if (!options.contentId) throw new Error('--content-id requer um UUID.');
    } else if (argument.startsWith('--limit=')) {
      options.limit = positiveInteger(argument.split('=')[1], 'limit');
    } else {
      throw new Error(`Argumento desconhecido: ${argument}`);
    }
  }

  return options;
}

function positiveInteger(value, name) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`--${name} deve ser um inteiro maior que zero.`);
  }
  return parsed;
}

function usage() {
  return `Uso:
  npm run backfill:ai-costs -- --dry-run
  npm run backfill:ai-costs -- --apply

Opções:
  --content-id=<uuid>  Processa apenas uma página
  --limit=<n>          Limita a quantidade de páginas
  --concurrency=<n>    Consultas simultâneas ao OpenRouter (padrão: 4)
  --page-concurrency=<n> Páginas processadas simultaneamente (padrão: 4)
  --apply              Atualiza Supabase; sem esta opção nada é alterado
  --dry-run            Apenas relata o que seria atualizado (padrão)`;
}

function generationCost(body) {
  const value = body?.data?.total_cost ?? body?.data?.usage;
  const cost = Number(value);
  if (!Number.isFinite(cost) || cost < 0) {
    throw new Error('Resposta sem total_cost válido.');
  }
  return cost;
}

function roundedUsdSum(costs) {
  return Number(costs.reduce((sum, cost) => sum + cost, 0).toFixed(8));
}

async function mapLimit(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index], index);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

async function lookupGenerationCost(requestId, apiKey, fetchImpl = fetch) {
  const url = new URL(OPENROUTER_GENERATION_URL);
  url.searchParams.set('id', requestId);

  for (let attempt = 1; attempt <= MAX_LOOKUP_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(30_000),
      });
      const text = await response.text();
      const body = text ? JSON.parse(text) : {};

      if (response.ok) {
        return { ok: true, cost: generationCost(body) };
      }
      if (response.status === 401 || response.status === 403) {
        throw new FatalLookupError(
          `OpenRouter ${response.status}: verifique OPENROUTER_KEY e o workspace da geração.`,
        );
      }
      if (response.status === 404) {
        return { ok: false, reason: 'não encontrado no OpenRouter' };
      }
      if (response.status !== 429 && response.status < 500) {
        return {
          ok: false,
          reason: `OpenRouter ${response.status}: ${compact(text)}`,
        };
      }

      if (attempt === MAX_LOOKUP_ATTEMPTS) {
        return { ok: false, reason: `OpenRouter ${response.status} após ${attempt} tentativas` };
      }
      const retryAfter = Number(response.headers.get('retry-after'));
      await sleep(Number.isFinite(retryAfter) ? retryAfter * 1000 : 500 * 2 ** (attempt - 1));
    } catch (error) {
      if (error instanceof FatalLookupError) throw error;
      if (attempt === MAX_LOOKUP_ATTEMPTS) {
        return { ok: false, reason: compact(error.message || String(error)) };
      }
      await sleep(500 * 2 ** (attempt - 1));
    }
  }

  return { ok: false, reason: 'consulta não concluída' };
}

async function listAiContents(supabase, options) {
  const contents = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    let query = supabase
      .from('contents')
      .select('id, main_keyword, ai_last_run_id, ai_cost_usd, generation_mode, created_at')
      .eq('generation_mode', 'ai')
      .not('ai_last_run_id', 'is', null)
      .order('created_at', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (options.contentId) query = query.eq('id', options.contentId);

    const { data, error } = await query;
    if (error) throw new Error(`Falha ao buscar contents: ${error.message}`);
    contents.push(...(data ?? []));

    if (!data || data.length < PAGE_SIZE || options.contentId) break;
  }
  return options.limit ? contents.slice(0, options.limit) : contents;
}

async function listRunEvents(supabase, runId) {
  const { data, error } = await supabase
    .from('ai_usage_events')
    .select('id, request_id, estimated_cost_usd, created_at')
    .eq('run_id', runId)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`Falha ao buscar eventos do run ${runId}: ${error.message}`);
  return data ?? [];
}

async function applyCosts(supabase, content, eventCosts, totalCost, concurrency) {
  const eventUpdates = await mapLimit(eventCosts, concurrency, async ({ event, cost }) => {
    const { error } = await supabase
      .from('ai_usage_events')
      .update({ estimated_cost_usd: cost })
      .eq('id', event.id);
    return error ? error.message : null;
  });
  const eventError = eventUpdates.find(Boolean);
  if (eventError) throw new Error(`Falha ao atualizar evento: ${eventError}`);

  const { data, error } = await supabase
    .from('contents')
    .update({ ai_cost_usd: totalCost, ai_call_count: eventCosts.length })
    .eq('id', content.id)
    .eq('ai_last_run_id', content.ai_last_run_id)
    .select('id')
    .maybeSingle();
  if (error) throw new Error(`Falha ao atualizar conteúdo: ${error.message}`);
  if (!data) throw new Error('A página recebeu uma nova geração durante o backfill; tente novamente.');
}

async function backfillContent(supabase, content, options, apiKey) {
  const events = await listRunEvents(supabase, content.ai_last_run_id);
  if (!events.length) return { status: 'skipped', reason: 'run sem eventos', requests: 0 };

  const missingIds = events.filter((event) => !event.request_id);
  if (missingIds.length) {
    return {
      status: 'skipped',
      reason: `${missingIds.length}/${events.length} eventos sem request_id`,
      requests: 0,
    };
  }

  const uniqueIds = new Set(events.map((event) => event.request_id));
  if (uniqueIds.size !== events.length) {
    return { status: 'skipped', reason: 'request_id duplicado no run', requests: 0 };
  }

  const lookups = await mapLimit(events, options.concurrency, async (event) => ({
    event,
    result: await lookupGenerationCost(event.request_id, apiKey),
  }));
  const failed = lookups.filter(({ result }) => !result.ok);
  if (failed.length) {
    return {
      status: 'skipped',
      reason: `${failed.length}/${events.length} consultas falharam (${failed[0].result.reason})`,
      requests: events.length,
    };
  }

  const eventCosts = lookups.map(({ event, result }) => ({ event, cost: result.cost }));
  const totalCost = roundedUsdSum(eventCosts.map(({ cost }) => cost));
  if (options.apply) {
    await applyCosts(supabase, content, eventCosts, totalCost, options.concurrency);
  }

  return {
    status: options.apply ? 'updated' : 'recoverable',
    requests: events.length,
    oldCost: Number(content.ai_cost_usd ?? 0),
    totalCost,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const openRouterKey = process.env.OPENROUTER_KEY;
  if (!supabaseUrl || !serviceRoleKey || !openRouterKey) {
    throw new Error(
      'Configure SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY e OPENROUTER_KEY.',
    );
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const contents = await listAiContents(supabase, options);
  const stats = {
    scanned: contents.length,
    recoverable: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    requests: 0,
    oldCost: 0,
    newCost: 0,
  };

  console.log(
    `${options.apply ? '[APPLY]' : '[DRY-RUN]'} ${contents.length} página(s) IA com telemetria encontrada(s).`,
  );

  for (let offset = 0; offset < contents.length; offset += options.pageConcurrency) {
    const batch = contents.slice(offset, offset + options.pageConcurrency);
    const results = await Promise.all(
      batch.map(async (content) => {
        try {
          return {
            content,
            result: await backfillContent(supabase, content, options, openRouterKey),
          };
        } catch (error) {
          if (error instanceof FatalLookupError) throw error;
          return { content, error };
        }
      }),
    );

    for (const item of results) {
      if (item.error) {
        stats.failed += 1;
        console.error(
          `[ERROR] ${label(item.content)} — ${compact(item.error.message || String(item.error))}`,
        );
        continue;
      }
      const { content, result } = item;
      stats.requests += result.requests;
      if (result.status === 'skipped') {
        stats.skipped += 1;
        console.log(`[SKIP] ${label(content)} — ${result.reason}`);
        continue;
      }

      stats[result.status] += 1;
      stats.oldCost += result.oldCost;
      stats.newCost += result.totalCost;
      console.log(
        `[${result.status === 'updated' ? 'OK' : 'READY'}] ${label(content)} — ` +
          `${result.requests} chamada(s), ${usd(result.oldCost)} -> ${usd(result.totalCost)}`,
      );
    }
  }

  console.log('\nResumo');
  console.log(`  Páginas analisadas: ${stats.scanned}`);
  console.log(`  Recuperáveis: ${stats.recoverable}`);
  console.log(`  Atualizadas: ${stats.updated}`);
  console.log(`  Ignoradas por dados incompletos: ${stats.skipped}`);
  console.log(`  Falhas: ${stats.failed}`);
  console.log(`  Consultas ao OpenRouter: ${stats.requests}`);
  console.log(`  Custo anterior das recuperadas: ${usd(stats.oldCost)}`);
  console.log(`  Custo real das recuperadas: ${usd(stats.newCost)}`);

  if (!options.apply && stats.recoverable) {
    console.log('\nNada foi alterado. Execute novamente com --apply para gravar os valores.');
  }
  if (stats.failed) process.exitCode = 2;
}

function label(content) {
  return `${content.main_keyword || 'Sem palavra-chave'} (${content.id})`;
}

function usd(value) {
  return `US$ ${Number(value).toFixed(8)}`;
}

function compact(value) {
  return String(value).replace(/\s+/g, ' ').trim().slice(0, 300);
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

module.exports = {
  generationCost,
  lookupGenerationCost,
  mapLimit,
  parseArgs,
  roundedUsdSum,
};

if (require.main === module) {
  main().catch((error) => {
    console.error(`Backfill interrompido: ${compact(error.message || String(error))}`);
    process.exitCode = 1;
  });
}
