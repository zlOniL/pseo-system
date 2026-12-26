import { HybridService } from './hybrid.service';
import { SECTION_KEYS, SectionLibraryRow } from './service-templates.types';
import { aiModelSelection } from '../ai/ai-model-selection';

describe('hybrid local context uses the full-page generator', () => {
  it('generates fresh local content under the selected model and resumes it without more calls', async () => {
    const hybrid = new HybridService({} as never);
    jest.spyOn(hybrid, 'rows').mockResolvedValue(
      SECTION_KEYS.map((section_key) => ({
        id: section_key,
        section_key,
        version: 1,
        base_city: 'Lisboa',
        output_format: 'html',
        html: '<p>Serviço em Lisboa</p>',
      })) as SectionLibraryRow[],
    );
    const generateLocal = jest.fn(async () => {
      await Promise.resolve();
      expect(aiModelSelection.selected()).toBe('z-ai/glm-5.3-flash');
      return {
        value:
          '<h4>Contexto Local em Faro</h4><p>Texto novo e específico de Faro.</p>',
      };
    });
    const input = {
      serviceId: 's',
      service: 'Janelas',
      city: 'Faro',
      format: 'html' as const,
      generateLocal,
    };
    const first = await aiModelSelection.run('z-ai/glm-5.3-flash', () =>
      hybrid.assemble(input),
    );
    expect(first.rows.get('contexto_local')?.html).toContain('Texto novo');
    expect(first.rows.get('intro')?.html).toBe('<p>Serviço em Faro</p>');
    await hybrid.assemble({ ...input, previous: first.manifest });
    expect(generateLocal).toHaveBeenCalledTimes(1);
  });
});
