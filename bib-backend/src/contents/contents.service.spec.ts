import { ContentsService, type Content } from './contents.service';

function queryBuilder(result: unknown) {
  return {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    is: jest.fn().mockReturnThis(),
    in: jest.fn().mockReturnThis(),
    ilike: jest.fn().mockReturnThis(),
    range: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    delete: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue(result),
    then: jest.fn(
      (
        resolve: (value: unknown) => unknown,
        reject: (reason: unknown) => unknown,
      ) => Promise.resolve(result).then(resolve, reject),
    ),
  };
}

describe('ContentsService main page lookup', () => {
  it('excludes template records when requested', async () => {
    const countQuery = queryBuilder({ count: 1, error: null });
    const listQuery = queryBuilder({ data: [{ id: 'page-1' }], error: null });
    const client = {
      from: jest
        .fn()
        .mockReturnValueOnce(countQuery)
        .mockReturnValueOnce(listQuery),
    };
    const service = new ContentsService({
      getClient: jest.fn().mockReturnValue(client),
    } as never);

    await service.findAll({ exclude_templates: true });

    expect(countQuery.eq).toHaveBeenCalledWith('is_template', false);
    expect(listQuery.eq).toHaveBeenCalledWith('is_template', false);
  });

  it('splits large ID lookups into URL-safe batches', async () => {
    const ids = Array.from({ length: 26 }, (_, index) => `content-${index}`);
    const firstQuery = queryBuilder({ data: [{ id: ids[0] }], error: null });
    const secondQuery = queryBuilder({ data: [{ id: ids[25] }], error: null });
    const client = {
      from: jest
        .fn()
        .mockReturnValueOnce(firstQuery)
        .mockReturnValueOnce(secondQuery),
    };
    const service = new ContentsService({
      getClient: jest.fn().mockReturnValue(client),
    } as never);

    const result = await service.findByIds(ids);

    expect(result).toEqual([{ id: ids[0] }, { id: ids[25] }]);
    expect(firstQuery.in).toHaveBeenCalledWith('id', ids.slice(0, 25));
    expect(secondQuery.in).toHaveBeenCalledWith('id', ids.slice(25));
  });

  it('keeps published content out of a bulk delete', async () => {
    const ids = Array.from({ length: 26 }, (_, index) => `content-${index}`);
    const selected = queryBuilder({
      data: ids.slice(0, 25).map((id) => ({ id, status: 'draft' })),
      error: null,
    });
    const queueDelete = queryBuilder({ data: null, error: null });
    const contentsDelete = queryBuilder({ data: null, error: null });
    const published = queryBuilder({
      data: [{ id: ids[25], status: 'published' }],
      error: null,
    });
    const client = {
      from: jest
        .fn()
        .mockReturnValueOnce(selected)
        .mockReturnValueOnce(queueDelete)
        .mockReturnValueOnce(contentsDelete)
        .mockReturnValueOnce(published),
    };
    const service = new ContentsService({
      getClient: jest.fn().mockReturnValue(client),
    } as never);

    await expect(service.bulkDelete(ids)).resolves.toEqual({
      deleted: 25,
      skipped: 1,
    });
    expect(selected.in).toHaveBeenCalledWith('id', ids.slice(0, 25));
    expect(published.in).toHaveBeenCalledWith('id', ids.slice(25));
    expect(contentsDelete.in).toHaveBeenCalledWith('id', ids.slice(0, 25));
  });

  it('finds a published production page without a service_id', async () => {
    const typedQuery = queryBuilder({ data: null, error: null });
    const linkedQuery = queryBuilder({ data: null, error: null });
    const serviceQuery = queryBuilder({
      data: { name: 'Reparação de Estores', site_id: 'site-1' },
      error: null,
    });
    const productionPage = {
      id: 'content-1',
      status: 'published',
      service: 'reparação de estores',
      service_id: null,
      site_id: 'site-1',
      city: '',
    } as Content;
    const unlinkedQuery = queryBuilder({
      data: productionPage,
      error: null,
    });
    const client = {
      from: jest
        .fn()
        .mockReturnValueOnce(typedQuery)
        .mockReturnValueOnce(linkedQuery)
        .mockReturnValueOnce(serviceQuery)
        .mockReturnValueOnce(unlinkedQuery),
    };
    const service = new ContentsService({
      getClient: jest.fn().mockReturnValue(client),
    } as never);

    const result = await service.findLatestMainPageByService(
      'service-1',
      'published',
    );

    expect(result).toBe(productionPage);
    expect(unlinkedQuery.is).toHaveBeenCalledWith('service_id', null);
    expect(unlinkedQuery.ilike).toHaveBeenCalledWith(
      'service',
      'Reparação de Estores',
    );
    expect(unlinkedQuery.eq).toHaveBeenCalledWith('city', '');
    expect(unlinkedQuery.eq).toHaveBeenCalledWith('site_id', 'site-1');
    expect(unlinkedQuery.eq).toHaveBeenCalledWith('status', 'published');
  });

  it('accepts a published main page from the same site and WordPress category', async () => {
    const typedQuery = queryBuilder({ data: null, error: null });
    const linkedQuery = queryBuilder({ data: null, error: null });
    const serviceQuery = queryBuilder({
      data: {
        name: 'Reparação de Estores',
        site_id: 'site-1',
        wordpress_category: 'Estores',
      },
      error: null,
    });
    const unlinkedQuery = queryBuilder({ data: null, error: null });
    const relatedServicesQuery = queryBuilder({
      data: [{ id: 'related-service-1' }],
      error: null,
    });
    const productionPage = {
      id: 'content-1',
      status: 'published',
      service: 'Reparamos Estores',
      service_id: 'related-service-1',
      site_id: 'site-1',
      city: '',
      external_page_type: 'service',
    } as Content;
    const categoryPageQuery = queryBuilder({
      data: productionPage,
      error: null,
    });
    const client = {
      from: jest
        .fn()
        .mockReturnValueOnce(typedQuery)
        .mockReturnValueOnce(linkedQuery)
        .mockReturnValueOnce(serviceQuery)
        .mockReturnValueOnce(unlinkedQuery)
        .mockReturnValueOnce(relatedServicesQuery)
        .mockReturnValueOnce(categoryPageQuery),
    };
    const service = new ContentsService({
      getClient: jest.fn().mockReturnValue(client),
    } as never);

    const result = await service.findLatestMainPageByService(
      'service-1',
      'published',
    );

    expect(result).toBe(productionPage);
    expect(relatedServicesQuery.eq).toHaveBeenCalledWith(
      'wordpress_category',
      'Estores',
    );
    expect(relatedServicesQuery.eq).toHaveBeenCalledWith('site_id', 'site-1');
    expect(categoryPageQuery.in).toHaveBeenCalledWith('service_id', [
      'related-service-1',
    ]);
    expect(categoryPageQuery.eq).toHaveBeenCalledWith(
      'external_page_type',
      'service',
    );
    expect(categoryPageQuery.eq).toHaveBeenCalledWith('status', 'published');
  });
});
