import { HybridGeographyService } from './hybrid-geography.service';
import { HybridService } from './hybrid.service';
import {
  SECTION_KEYS,
  WHITELABEL_SECTION_KEYS,
  SectionLibraryRow,
} from './service-templates.types';

describe('hybrid template geography', () => {
  const regions = [
    {
      region: 'Lisboa',
      cities: [
        'Lisboa',
        'Benfica',
        'Lumiar',
        'Belém',
        'Parque das Nações',
        'Ajuda',
        'Socorro',
        'Pena',
      ],
    },
    {
      region: 'Oeiras',
      cities: ['Oeiras', 'Algés', 'Carnaxide', 'Porto Salvo'],
    },
    { region: 'Porto', cities: ['Porto', 'Real', 'Guia'] },
  ];
  function setup() {
    const ai = {
      generateText: jest
        .fn()
        .mockResolvedValue(
          JSON.stringify({
            s0: 'Atendemos em Oeiras conforme disponibilidade técnica.',
          }),
        ),
    };
    const geo = new HybridGeographyService(
      { getAllRegions: () => regions } as never,
      ai as never,
    );
    return { ai, geo };
  }
  it('rewrites source neighbourhoods and demonyms without touching URLs or media', async () => {
    const { geo, ai } = setup();
    const values = {
      s0: 'Em Oeiras: Benfica, Lumiar, Belém; preferida dos lisboetas.',
      s1: 'https://example.com/lisboa',
    };
    const slots = [
      { id: 's0', kind: 'text' as const, value: values.s0 },
      { id: 's1', kind: 'link' as const, value: values.s1 },
    ];
    const result = await geo.localize(slots, values, 'Oeiras');
    expect(result.s0).toContain('Oeiras');
    expect(result.s0).not.toMatch(/Benfica|Lumiar|Belém|lisboetas/i);
    expect(result.s1).toBe(values.s1);
    expect(ai.generateText).toHaveBeenCalledTimes(1);
  });
  it('allows actual neighbourhoods of the target city and ordinary words', async () => {
    const { geo, ai } = setup();
    await geo.localize(
      [{ id: 's0', kind: 'text', value: '' }],
      { s0: 'Ajuda em Algés e Carnaxide, Oeiras.' },
      'Oeiras',
    );
    expect(ai.generateText).not.toHaveBeenCalled();
    expect(geo.foreignNames('Benfica e Belém', 'Lisboa')).toEqual([]);
    expect(geo.foreignNames('Porto Salvo', 'Oeiras')).toEqual([]);
    expect(geo.foreignNames('A causa real. A equipa irá guiá-lo.', 'Oeiras')).toEqual([]);
  });
  it('rejects foreign names returned by AI and unknown fields', async () => {
    const { geo, ai } = setup();
    const slots = [{ id: 's0', kind: 'text' as const, value: 'Benfica' }];
    ai.generateText.mockResolvedValueOnce('{"s0":"Benfica em Oeiras"}');
    await expect(
      geo.localize(slots, { s0: 'Benfica' }, 'Oeiras'),
    ).rejects.toThrow('geográficas');
    ai.generateText.mockResolvedValueOnce('{"s0":"Oeiras","extra":"x"}');
    await expect(
      geo.localize(slots, { s0: 'Benfica' }, 'Oeiras'),
    ).rejects.toThrow('campos');
  });
  it('does not spend AI calls on pronto-socorro or vale a pena', async () => {
    const { geo, ai } = setup();
    for (const text of [
      'Uma equipa de pronto-socorro. Quando vale a pena reparar?',
      'Pronto‑socorro 24 horas: vale a pena reparar.',
      'Pronto–socorro e pronto socorro. Vale a pena.',
    ]) {
      expect(geo.foreignNames(text, 'Porto')).toEqual([]);
      expect(await geo.localize([{ id: 's0', kind: 'text', value: text }], { s0: text }, 'Porto')).toEqual({ s0: text });
    }
    expect(ai.generateText).not.toHaveBeenCalled();
    expect(geo.foreignNames('Atendimento em Socorro e na Pena.', 'Porto')).toEqual(['Socorro', 'Pena']);
  });
  it('still detects wrong locations beside these expressions and accepts retained ordinary phrases', async () => {
    const { geo, ai } = setup();
    const text = 'Pronto-socorro em Benfica. Vale a pena reparar.';
    expect(geo.foreignNames(text, 'Porto')).toEqual(['Benfica']);
    ai.generateText.mockResolvedValueOnce('{"s0":"Pronto-socorro no Porto. Vale a pena reparar."}');
    const result = await geo.localize([{ id: 's0', kind: 'text', value: text }], { s0: text }, 'Porto');
    expect(result.s0).toContain('no Porto');
    expect(ai.generateText).toHaveBeenCalledTimes(1);
  });
  it('accepts the destination demonym without accepting source-city demonyms', async () => {
    const { geo, ai } = setup();
    expect(geo.foreignDemonyms('Clientes portuenses e lisboetas.', 'Porto')).toEqual(['lisboetas']);
    expect(geo.foreignDemonyms('Clientes lisboetas e portuenses.', 'Lisboa')).toEqual(['portuenses']);
    const text = 'Preferida pelos lisboetas.';
    ai.generateText.mockResolvedValueOnce('{"s0":"Preferida pelos portuenses."}');
    await expect(geo.localize([{ id: 's0', kind: 'text', value: text }], { s0: text }, 'Porto')).resolves.toEqual({ s0: 'Preferida pelos portuenses.' });
    ai.generateText.mockClear();
    await geo.localize([{ id: 's0', kind: 'text', value: 'Clientes portuenses.' }], { s0: 'Clientes portuenses.' }, 'Porto');
    expect(ai.generateText).not.toHaveBeenCalled();
  });
  it('unwraps exact fields envelopes and rejects renamed, missing or extra IDs', async () => {
    const { geo, ai } = setup();
    const slots = [{ id: 's7', kind: 'text' as const, value: 'Benfica' }];
    for (const response of [
      { fields: { s7: 'Atendimento no Porto.' } },
      { locality: 'Porto', fields: { s7: 'Atendimento no Porto.' } },
    ]) {
      ai.generateText.mockResolvedValueOnce(JSON.stringify(response));
      await expect(geo.localize(slots, { s7: 'Benfica' }, 'Porto')).resolves.toEqual({ s7: 'Atendimento no Porto.' });
    }
    for (const response of [
      { fields: { s0: 'Porto' } },
      { fields: { s7: 'Porto', extra: 'Porto' } },
      { locality: 'Lisboa', fields: { s7: 'Porto' } },
      { fields: { s7: '' } },
    ]) {
      ai.generateText.mockResolvedValueOnce(JSON.stringify(response));
      await expect(geo.localize(slots, { s7: 'Benfica' }, 'Porto')).rejects.toThrow('IDs esperados: s7');
    }
    expect(ai.generateText.mock.calls[0][0]).toContain('sem renumerar');
    expect(JSON.parse(ai.generateText.mock.calls[0][1]).output_example).toEqual({ s7: 'Texto adaptado' });
  });
  it.each(['html', 'whitelabel_json'] as const)(
    'adapts %s and reuses safe checkpoints',
    async (format) => {
      const { geo, ai } = setup();
      const hybrid = new HybridService({} as never, geo);
      const keys = format === 'html' ? SECTION_KEYS : WHITELABEL_SECTION_KEYS;
      const rows = keys.map((section_key) => ({
        id: section_key,
        section_key,
        base_city: 'Lisboa',
        version: 1,
        output_format: format,
        html:
          section_key === 'intro'
            ? '<p>Benfica e lisboetas</p><img src="https://example.com/lisboa.jpg">'
            : '<p>Serviço em Lisboa</p>',
        content_json: {
          text:
            section_key === 'intro'
              ? 'Benfica e lisboetas'
              : 'Serviço em Lisboa',
          image_url: 'https://example.com/lisboa.jpg',
        },
      })) as SectionLibraryRow[];
      jest.spyOn(hybrid, 'rows').mockResolvedValue(rows);
      const input = {
        serviceId: 's',
        service: 'Reparação',
        city: 'Oeiras',
        format,
        generateLocal: async () => ({
          value: format === 'html' ? '<p>Oeiras</p>' : { text: 'Oeiras' },
        }),
      };
      const first = await hybrid.assemble(input);
      const intro = first.rows.get('intro')!;
      expect(
        JSON.stringify(format === 'html' ? intro.html : intro.content_json),
      ).not.toMatch(/Benfica|lisboetas/);
      expect(JSON.stringify(intro)).toContain('https://example.com/lisboa.jpg');
      await hybrid.assemble({ ...input, previous: first.manifest });
      expect(ai.generateText).toHaveBeenCalledTimes(1);
      delete first.manifest.geography_revision;
      await hybrid.assemble({ ...input, previous: first.manifest });
      expect(ai.generateText).toHaveBeenCalledTimes(2);
    },
  );
});
