import { resolveFtpSeo } from './ftp-html-seo';

describe('resolveFtpSeo', () => {
  it.each([undefined, null, '', '   '])(
    'removes the base location for a main page with city %s',
    (city) => {
      expect(
        resolveFtpSeo(
          {
            seo_title: 'Estores em Lisboa | Tecnicos 24h',
            seo_description: 'Assistencia em LISBOA com garantia.',
          },
          'Estores',
          'Descricao gerada',
          city,
        ),
      ).toEqual({
        title: 'Estores | Tecnicos 24h',
        description: 'Assistencia com garantia.',
      });
    },
  );

  it.each([
    ['Estores em Lisboa', 'Estores'],
    ['Lisboa | Estores 24h', 'Estores 24h'],
    ['Estores | Lisboa', 'Estores'],
    ['Tecnicos de Lisboa, disponiveis 24h.', 'Tecnicos, disponiveis 24h.'],
    ['Estores | Tecnicos 24h', 'Estores | Tecnicos 24h'],
  ])(
    'cleans the base location and adjacent spacing in %s',
    (text, expected) => {
      expect(
        resolveFtpSeo(
          { seo_title: text, seo_description: text },
          'Estores',
          'Descricao gerada',
          '',
        ),
      ).toEqual({
        title: expected,
        description: expected,
      });
    },
  );

  it('keeps city-specific metadata on locality pages', () => {
    expect(
      resolveFtpSeo(
        {
          seo_title: 'Estores em Lisboa | Tecnicos 24h',
          seo_description: 'Assistencia em Lisboa com garantia.',
        },
        'Estores em Oeiras',
        'Descricao gerada',
        ' Oeiras ',
      ),
    ).toEqual({
      title: 'Estores em Oeiras | Tecnicos 24h',
      description: 'Assistencia em Oeiras com garantia.',
    });
  });

  it('uses content fallbacks when removing the base location leaves empty metadata', () => {
    expect(
      resolveFtpSeo(
        { seo_title: 'Lisboa', seo_description: 'em Lisboa' },
        'Estores',
        'Descricao gerada',
        '',
      ),
    ).toEqual({
      title: 'Estores',
      description: 'Descricao gerada',
    });
  });
});
