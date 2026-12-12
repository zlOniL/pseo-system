import { HybridService } from './hybrid.service';
import {
  SECTION_KEYS,
  WHITELABEL_SECTION_KEYS,
  SectionLibraryRow,
} from './service-templates.types';

describe('Hybrid generation', () => {
  function setup(format: 'html' | 'whitelabel_json' = 'html') {
    const service = new HybridService({} as never);
    const keys = format === 'html' ? SECTION_KEYS : WHITELABEL_SECTION_KEYS;
    const rows = keys.map((section_key) => ({
      id: section_key,
      section_key,
      version: 1,
      base_city: 'Lisboa',
      output_format: format,
      html: '<p>Reparação em Lisboa</p>',
      content_json: [{ type: 'paragraph', text: 'Reparação em Lisboa' }],
    })) as SectionLibraryRow[];
    jest.spyOn(service, 'rows').mockResolvedValue(rows);
    const value =
      format === 'html'
        ? '<h4>Contexto Local em Faro</h4><p>Faro.</p>'
        : [{ type: 'paragraph', text: 'Faro.' }];
    const generateLocal = jest.fn().mockResolvedValue({ value });
    const input = {
      serviceId: 's',
      service: 'Janelas',
      city: 'Faro',
      format,
      generateLocal,
    };
    return { service, rows, input, generateLocal, value };
  }

  it.each(['html', 'whitelabel_json'] as const)(
    'keeps generic sections and provenance while generating fresh %s context',
    async (format) => {
      const { service, input, value, generateLocal } = setup(format);
      const checkpoint = jest.fn(async () => {});
      const result = await service.assemble({ ...input, checkpoint });
      const localKey =
        format === 'html' ? 'contexto_local' : 'modulo_12_zonas_contexto_local';
      const local = result.rows.get(localKey)!;
      expect(format === 'html' ? local.html : local.content_json).toEqual(
        value,
      );
      expect(JSON.stringify(result.rows.get('intro'))).toContain('em Faro');
      expect(
        result.manifest.sections.find((s) => s.section_key === localKey)
          ?.strategy,
      ).toBe('local');
      expect(generateLocal).toHaveBeenCalledTimes(1);
      expect(checkpoint).toHaveBeenCalledTimes(
        result.manifest.sections.length + 1,
      );
    },
  );

  it('cleans legacy full-document HTML from generic intro sections', async () => {
    const { service, rows, input } = setup();
    rows[0].html =
      '<!doctype html><html><head><title>Lisboa</title></head><body><nav>Menu</nav><h1>Reparação em Lisboa</h1></body></html>';
    const result = await service.assemble(input);
    expect(result.rows.get('intro')?.html).toContain(
      '<h1>Reparação em Faro</h1>',
    );
    expect(result.rows.get('intro')?.html).not.toMatch(
      /doctype|<html|<head|<title|<nav/i,
    );
  });

  it('blocks resume when the selected source changes', async () => {
    const { service, rows, input } = setup();
    const first = await service.assemble(input);
    rows[0].html = '<p>Alterado</p>';
    await expect(
      service.assemble({ ...input, previous: first.manifest }),
    ).rejects.toThrow('mudou');
  });

  it('preserves generation warnings and propagates failures without saving local content', async () => {
    const { service, input, generateLocal, value } = setup();
    generateLocal.mockResolvedValueOnce({
      value,
      warnings: ['Pesquisa indisponível'],
    });
    expect((await service.assemble(input)).manifest.warnings).toEqual([
      'Pesquisa indisponível',
    ]);
    generateLocal.mockRejectedValueOnce(new Error('Falha da IA'));
    await expect(service.assemble(input)).rejects.toThrow('Falha da IA');
  });
});
