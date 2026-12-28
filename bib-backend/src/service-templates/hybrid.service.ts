import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../common/database.service';
import {
  SectionKey,
  SectionLibraryRow,
  SECTION_KEYS,
  WHITELABEL_SECTION_KEYS,
} from './service-templates.types';
import { slotDocument, sourceHash, validateSlotValues } from './hybrid-slots';
import { stripHtmlDocumentShell } from './html-section-parser';
import { formatLocationPhrase } from '../common/location-preposition';
import { HybridGeographyService } from './hybrid-geography.service';

type PreparedRow = SectionLibraryRow;
export interface HybridSelection {
  section_key: SectionKey;
  row_id: string;
  version: number;
  strategy: 'generic' | 'local';
  source_hash: string;
  value?: unknown;
}
export interface HybridManifest {
  geography_revision?: number;
  city: string;
  sections: HybridSelection[];
  warnings?: string[];
}

const LOCAL_SECTIONS = new Set<SectionKey>([
  'contexto_local',
  'modulo_12_zonas_contexto_local',
]);

function isLocalSection(sectionKey: SectionKey) {
  return LOCAL_SECTIONS.has(sectionKey);
}

@Injectable()
export class HybridService {
  constructor(
    private readonly db: DatabaseService,
    private readonly geography?: HybridGeographyService,
  ) {}

  private source(row: PreparedRow) {
    return row.output_format === 'html' ? row.html : row.content_json;
  }

  private fragment(row: PreparedRow) {
    const source = this.source(row);
    return row.output_format === 'html'
      ? stripHtmlDocumentShell(typeof source === 'string' ? source : '')
      : source;
  }

  async rows(
    serviceId: string,
    format: 'html' | 'whitelabel_json',
  ): Promise<PreparedRow[]> {
    const rows: PreparedRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await this.db
        .getClient()
        .from('section_library')
        .select('*')
        .eq('service_id', serviceId)
        .eq('output_format', format)
        .order('id')
        .range(offset, offset + 499);
      if (error) throw new BadRequestException(error.message);
      rows.push(...((data ?? []) as PreparedRow[]));
      if (!data || data.length < 500) return rows;
    }
  }

  private config(row: PreparedRow) {
    const strategy: HybridSelection['strategy'] = isLocalSection(
      row.section_key,
    )
      ? 'local'
      : 'generic';
    const doc = slotDocument(this.fragment(row), row.output_format);
    return {
      strategy,
      source_hash: sourceHash(this.source(row)),
      values: Object.fromEntries(
        doc.slots.map((slot) => [
          slot.id,
          slot.kind === 'link'
            ? slot.value
            : this.neutralizeCity(slot.value, row.base_city),
        ]),
      ),
    };
  }

  private neutralizeCity(value: string, city: string) {
    const escaped = city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!escaped) return value;
    return value
      .replace(
        new RegExp(`\\b(?:em|na|no)\\s+${escaped}\\b`, 'gi'),
        '{{LOCATION}}',
      )
      .replace(new RegExp(escaped, 'gi'), '{{CITY}}');
  }

  async assemble(input: {
    serviceId: string;
    service: string;
    city: string;
    format: 'html' | 'whitelabel_json';
    previous?: HybridManifest;
    checkpoint?: (manifest: HybridManifest) => Promise<void>;
    generateLocal: () => Promise<{ value: unknown; warnings?: string[] }>;
  }) {
    const all = await this.rows(input.serviceId, input.format);
    const keys =
      input.format === 'html' ? SECTION_KEYS : WHITELABEL_SECTION_KEYS;
    const manifest: HybridManifest =
      input.previous?.city === input.city
        ? structuredClone(input.previous)
        : { city: input.city, sections: [] };
    const selected = new Map<SectionKey, PreparedRow>();
    // Old checkpoints may already contain unadapted source neighbourhoods.
    if (manifest.geography_revision !== 1) {
      for (const section of manifest.sections) {
        if (section.strategy === 'generic') delete section.value;
      }
    }
    manifest.geography_revision = 1;
    for (const key of keys) {
      const saved = manifest.sections.find((s) => s.section_key === key);
      const candidates = all.filter((row) => row.section_key === key);
      const row = saved
        ? candidates.find((r) => r.id === saved.row_id)
        : candidates[Math.floor(Math.random() * candidates.length)];
      if (!row)
        throw new BadRequestException(
          `Biblioteca Híbrida: secção ${key} sem versão compatível.`,
        );
      const config = this.config(row);
      if (saved && saved.source_hash !== config.source_hash)
        throw new BadRequestException(
          `A versão de ${key} mudou. Inicie uma nova geração.`,
        );
      selected.set(key, row);
      if (!saved)
        manifest.sections.push({
          section_key: key as SectionKey,
          row_id: row.id,
          version: row.version,
          strategy: config.strategy,
          source_hash: config.source_hash,
        });
    }
    await input.checkpoint?.(manifest);
    for (const [key, row] of selected) {
      if (
        manifest.sections.some(
          (s) => s.section_key === key && s.value !== undefined,
        )
      )
        continue;
      const config = this.config(row);
      if (config.strategy === 'local') {
        const generated = await input.generateLocal();
        const section = manifest.sections.find((s) => s.section_key === key)!;
        manifest.sections = manifest.sections.filter(
          (s) => s.section_key !== key,
        );
        manifest.sections.push({ ...section, value: generated.value });
        if (generated.warnings?.length)
          manifest.warnings = [
            ...new Set([...(manifest.warnings ?? []), ...generated.warnings]),
          ];
        await input.checkpoint?.(manifest);
        continue;
      }
      const doc = slotDocument(this.fragment(row), input.format);
      let values = Object.fromEntries(
        Object.entries(config.values).map(([id, value]) => [
          id,
          value
            .replace(/\{\{LOCATION\}\}/g, formatLocationPhrase(input.city))
            .replace(/\{\{CITY\}\}/g, input.city),
        ]),
      );
      if (this.geography)
        values = await this.geography.localize(doc.slots, values, input.city);
      try {
        validateSlotValues(
          doc.slots,
          values,
          new Set(
            config.strategy === 'generic'
              ? doc.slots
                  .filter(
                    (slot) =>
                      slot.kind === 'text' &&
                      /<\/?[a-z][^>]*>/i.test(slot.value),
                  )
                  .map((slot) => slot.id)
              : [],
          ),
        );
      } catch (error) {
        throw new BadRequestException(
          `${key} (${config.strategy}, linha ${row.id}): ${(error as Error).message}`,
        );
      }
      manifest.sections = manifest.sections.filter(
        (s) => s.section_key !== key,
      );
      manifest.sections.push({
        section_key: key,
        row_id: row.id,
        version: row.version,
        strategy: config.strategy,
        source_hash: config.source_hash,
        value: doc.render(values),
      });
      await input.checkpoint?.(manifest);
    }
    const rows = new Map<SectionKey, SectionLibraryRow>();
    for (const key of keys) {
      const row = selected.get(key)!;
      const section = manifest.sections.find((s) => s.section_key === key)!;
      if (input.format === 'html')
        section.value = stripHtmlDocumentShell(String(section.value ?? ''));
      rows.set(key, {
        ...row,
        base_city: '',
        html: input.format === 'html' ? String(section.value) : null,
        content_json: input.format === 'whitelabel_json' ? section.value : null,
      });
    }
    return { rows, manifest };
  }
}
