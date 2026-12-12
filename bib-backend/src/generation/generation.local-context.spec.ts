import { GenerationService } from './generation.service';

it('sends identical local-context prompts from full-page and single-section generation', async () => {
  const ai = {
    generateText: jest.fn(
      async () => `<h1>Janelas</h1><p>${'conteudo '.repeat(600)}</p>`,
    ),
  };
  const subject = new GenerationService(
    ai as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {
      resolve: () => ({
        guardrailPrompt: 'Regra geral',
        serviceExamplePrompt: 'Exemplo de janelas',
        servicePromptSlug: 'janelas',
      }),
    } as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const dto = {
    service: 'Janelas',
    city: 'Faro',
    main_keyword: 'Janelas em Faro',
    min_words: 800,
    tone: 'direto',
    service_notes: 'Notas técnicas',
  };
  const pipeline = subject as unknown as {
    generateHtmlRawBySections: (input: typeof dto) => Promise<string>;
  };
  await pipeline.generateHtmlRawBySections(dto);
  const calls = ai.generateText.mock.calls as unknown as Array<
    [string, string, { sectionKey: string }]
  >;
  const full = calls.find((call) => call[2].sectionKey === 'contexto_local')!;
  ai.generateText.mockClear();
  await subject.generateHtmlSection(dto, 'contexto_local');
  expect(ai.generateText).toHaveBeenCalledWith(...full);
  expect(full[0]).toContain('Exemplo de janelas');
  expect(full[1]).toContain('Notas técnicas');
});
