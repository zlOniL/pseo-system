import { FtpHtmlContentService } from './ftp-html-content.service';
import { FtpHtmlDocumentRenderer } from './ftp-html-document-renderer.service';
import { Service } from '../../services/services.service';
import { parse } from 'node-html-parser';

const service: Service = {
  id: 'service-1',
  created_at: '2026-09-25T00:00:00.000Z',
  site_id: 'site-1',
  name: 'Reparacao de Estores',
  slug: 'reparacao-de-estores',
  video_url: null,
  images: [],
  related_services: [],
  service_notes: null,
  tone: 'profissional',
  min_words: 5000,
  status: 'active',
  wordpress_category: null,
  featured_image_asset_id: null,
  featured_image_alt: null,
  template_html: null,
  template_base_city: null,
  seo_title: null,
  seo_description: null,
};

function createSubject() {
  const remotePage = {
    id: 'remote-page-main',
    site_id: 'site-1',
    service_id: 'service-1',
    remote_path: 'reparacao-de-estores.html',
    public_url: 'https://urgentreparacoes.pt/reparacao-de-estores.html',
    active_template_version_id: 'template-1',
  };
  const template = {
    id: 'template-1',
    document_prefix:
      '<!DOCTYPE html><html><head><title>Old</title><meta name="description" content="Old"><link rel="canonical" href="https://old.example/"></head><body><main><h1>Reparacao de Estores</h1></main>',
    document_suffix: '<footer>Footer</footer></body></html>',
  };
  const remoteUpsert = jest.fn();
  const remoteSelectEq = jest.fn().mockReturnThis();
  const remoteSelect = {
    eq: remoteSelectEq,
    maybeSingle: jest.fn().mockResolvedValue({
      data: remotePage,
      error: null,
    }),
  };
  const client = {
    from: jest.fn((table: string) => {
      if (table === 'ftp_remote_pages') {
        return {
          select: jest.fn().mockReturnValue(remoteSelect),
          upsert: remoteUpsert.mockImplementation((row) => ({
            select: jest.fn().mockReturnValue({
              single: jest.fn().mockResolvedValue({
                data: {
                  id: 'remote-page-locality',
                  ...row,
                },
                error: null,
              }),
            }),
          })),
        };
      }
      return {
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            single: jest
              .fn()
              .mockResolvedValue({ data: template, error: null }),
          }),
        }),
      };
    }),
  };
  const ftpConfigs = {
    findRawBySiteId: jest.fn().mockResolvedValue({
      public_base_url: 'https://urgentreparacoes.pt',
    }),
  };

  return {
    service: new FtpHtmlContentService(
      { getClient: () => client } as never,
      ftpConfigs as never,
      new FtpHtmlDocumentRenderer(),
    ),
    remoteUpsert,
    remoteSelectEq,
    template,
    remotePage,
    ftpConfigs,
    client,
  };
}

describe('FtpHtmlContentService', () => {
  it.each([
    {
      seo_title: '  ',
      seo_description: 'Descricao configurada',
      title: 'Reparacao de Estores',
      description: 'Descricao configurada',
    },
    {
      seo_title: 'Titulo configurado',
      seo_description: null,
      title: 'Titulo configurado',
      description: 'Descricao gerada',
    },
  ])(
    'falls back independently for missing service SEO fields: $title',
    async (seo) => {
      const subject = createSubject();
      const result = await subject.service.compose({
        service: {
          ...service,
          seo_title: seo.seo_title,
          seo_description: seo.seo_description,
        },
        mainKeyword: service.name,
        metaDescription: 'Descricao gerada',
        fragmentHtml: '<h1>Conteudo PSEO</h1>',
      });
      const head = parse(result.html).querySelector('head')!;
      expect(head.querySelector('title')?.text).toBe(seo.title);
      expect(
        head.querySelector('meta[name="description"]')?.getAttribute('content'),
      ).toBe(seo.description);
    },
  );

  it.each(['', 'Oeiras'])(
    'uses service SEO metadata in the generated head for city "%s"',
    async (city) => {
      const subject = createSubject();
      const result = await subject.service.compose({
        service: {
          ...service,
          seo_title: 'Estores em Lisboa | Tecnicos 24h',
          seo_description: 'Assistencia em Lisboa com garantia.',
        },
        city,
        mainKeyword: city ? `Reparacao de Estores em ${city}` : service.name,
        metaDescription: 'Descricao gerada pela IA',
        fragmentHtml: '<h1>Conteudo PSEO</h1>',
      });
      const head = parse(result.html).querySelector('head')!;
      expect(head.querySelector('title')?.text).toBe(
        city ? 'Estores em Oeiras | Tecnicos 24h' : 'Estores | Tecnicos 24h',
      );
      expect(
        head.querySelector('meta[name="description"]')?.getAttribute('content'),
      ).toBe(
        city
          ? 'Assistencia em Oeiras com garantia.'
          : 'Assistencia com garantia.',
      );
      expect(parse(result.html).querySelector('h1')?.text).toBe(
        'Conteudo PSEO',
      );
    },
  );

  it.each([
    'urgentereparacoes.pt',
    'www.urgentereparacoes.pt',
    'urgentreparacoes.pt',
  ])(
    'keeps one content H1 and demotes banner headings for %s',
    async (hostname) => {
      const subject = createSubject();
      subject.remotePage.public_url = `https://${hostname}/reparacao-de-estores.html`;
      subject.template.document_prefix =
        subject.template.document_prefix.replace(
          '</main>',
          '<h2 class="banner-subtitle">Assistencia 24h</h2></main>',
        );

      const result = await subject.service.compose({
        service,
        fragmentHtml:
          '<h1>Conteudo PSEO</h1><h2>Secao principal</h2><h3>Subsecao</h3>',
        mainKeyword: service.name,
      });
      const document = parse(result.html);

      expect(
        document.querySelectorAll('h1').map((heading) => heading.text),
      ).toEqual(['Conteudo PSEO']);
      expect(document.querySelectorAll('h2')).toHaveLength(1);
      expect(document.querySelector('main h1, main h2')).toBeNull();
      expect(document.querySelector('main .banner-subtitle')?.text).toBe(
        'Assistencia 24h',
      );
    },
  );

  it('rejects a saved template with unknown placeholders during preparation', async () => {
    const subject = createSubject();
    subject.template.document_suffix =
      '<footer>{{UNKNOWN}}</footer></body></html>';
    await expect(
      subject.service.prepare({ service, mainKeyword: service.name }),
    ).rejects.toThrow('placeholder pendente: {{UNKNOWN}}');
  });

  it('rejects missing configuration and inactive template references before generation', async () => {
    const subject = createSubject();
    subject.ftpConfigs.findRawBySiteId.mockResolvedValueOnce(null);
    await expect(
      subject.service.prepare({ service, mainKeyword: service.name }),
    ).rejects.toThrow('Configuracao FTP nao encontrada');
    subject.remotePage.active_template_version_id = '';
    await expect(
      subject.service.prepare({ service, mainKeyword: service.name }),
    ).rejects.toThrow('Template FTP ativo nao encontrado');
  });

  it('renders the prepared template without additional database reads', async () => {
    const subject = createSubject();
    const compose = await subject.service.prepare({
      service,
      mainKeyword: service.name,
    });
    subject.client.from.mockClear();
    expect(
      compose(
        '<h1>Generated content</h1><h2>Main section</h2><h3>Subsection</h3>',
        'Description',
      ).html,
    ).toContain('Generated content');
    expect(subject.client.from).not.toHaveBeenCalled();
  });

  it('renders the main FTP page as a full document using the imported template', async () => {
    const subject = createSubject();

    const result = await subject.service.compose({
      service,
      fragmentHtml:
        '<h1>Conteudo PSEO</h1><h2>Secao principal</h2><h3>Subsecao</h3>',
      mainKeyword: 'Reparacao de Estores',
      metaDescription: 'Descricao nova',
    });

    expect(result.remotePage.id).toBe('remote-page-main');
    expect(result.html).toContain('<title>Reparacao de Estores</title>');
    expect(result.html).toContain('content="Descricao nova"');
    expect(result.html).toContain('<h1>Conteudo PSEO</h1>');
    expect(subject.remoteUpsert).not.toHaveBeenCalled();
    expect(subject.remoteSelectEq).toHaveBeenCalledWith(
      'remote_path',
      'reparacao-de-estores.html',
    );
  });

  it('creates a locality remote page using the service template', async () => {
    const subject = createSubject();

    const result = await subject.service.compose({
      service,
      fragmentHtml:
        '<h1>Conteudo Lisboa</h1><h2>Secao principal</h2><h3>Subsecao</h3>',
      mainKeyword: 'Reparacao de Estores em Lisboa',
      metaDescription: 'Descricao Lisboa',
      city: 'Lisboa',
    });

    expect(subject.remoteUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        remote_path: 'reparacao-de-estores-em-lisboa.html',
        public_url:
          'https://urgentreparacoes.pt/reparacao-de-estores-em-lisboa.html',
        active_template_version_id: 'template-1',
      }),
      { onConflict: 'site_id,remote_path' },
    );
    const document = parse(result.html);
    expect(document.querySelector('main')?.text).toBe(
      'Reparacao de Estores em Lisboa',
    );
    expect(document.querySelector('main h1')).toBeNull();
  });
});
