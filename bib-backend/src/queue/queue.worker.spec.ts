import { QueueWorker } from './queue.worker';
import { aiModelSelection } from '../ai/ai-model-selection';

describe('QueueWorker', () => {
  it.each(['ai', 'hybrid'])(
    'restores the saved GLM selection for a %s page job',
    async (mode) => {
      const generate = jest.fn(async () => {
        await Promise.resolve();
        expect(aiModelSelection.selected()).toBe('z-ai/glm-5.3-flash');
        return { id: 'new-content' };
      });
      const worker = new QueueWorker(
        {
          heartbeat: async () => true,
          markDone: jest.fn(),
          markFailed: jest.fn(),
        } as never,
        {
          findById: async () => ({
            id: 's',
            name: 'Janelas',
            images: [],
            related_services: [],
          }),
        } as never,
        { generate } as never,
        {} as never,
        { assemble: generate } as never,
        {} as never,
        { findByServiceAndCity: async () => [] } as never,
        {} as never,
        {} as never,
        {
          withQueueClaim: (_claim: unknown, work: () => Promise<unknown>) =>
            work(),
        } as never,
      );
      const process = worker as unknown as {
        processItem: (item: unknown) => Promise<void>;
      };
      await process.processItem({
        id: 'job',
        service_id: 's',
        city: 'Faro',
        mode,
        claim_token: 'claim',
        payload: { ai_model: 'z-ai/glm-5.3-flash' },
      });
      expect(generate).toHaveBeenCalledTimes(1);
      expect(aiModelSelection.selected()).toBeUndefined();
    },
  );

  const originalAiConcurrency = process.env.QUEUE_CONCURRENCY_AI;
  const originalTemplateConcurrency = process.env.QUEUE_CONCURRENCY_TEMPLATE;
  const originalLibraryConcurrency = process.env.QUEUE_CONCURRENCY_LIBRARY;
  const originalWorkerEnabled = process.env.QUEUE_WORKER_ENABLED;

  beforeEach(() => {
    process.env.QUEUE_WORKER_ENABLED = 'true';
  });

  afterEach(() => {
    jest.useRealTimers();
    if (originalWorkerEnabled === undefined) delete process.env.QUEUE_WORKER_ENABLED;
    else process.env.QUEUE_WORKER_ENABLED = originalWorkerEnabled;
  });

  it('processes a queued main page and marks the job done', async () => {
    const mainPageJob = {
      id: 'main-job',
      service_id: 'service-1',
      job_type: 'template',
      payload: { is_main_page: true },
      claim_token: 'claim-1',
    };
    const queue = {
      pickAndClaim: jest.fn().mockResolvedValueOnce(mainPageJob).mockResolvedValue(null),
      markDone: jest.fn().mockResolvedValue(undefined),
    };
    const templateGeneration = {
      generateQueued: jest.fn().mockResolvedValue({
        content: { id: 'content-1' },
        template: { id: 'template-1' },
      }),
    };
    const worker = new QueueWorker(
      queue as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      templateGeneration as never,
      {} as never,
    );

    await worker.processQueue();

    expect(templateGeneration.generateQueued).toHaveBeenCalledWith(
      'service-1',
      { is_main_page: true },
      undefined,
      { jobId: 'main-job', claimToken: 'claim-1' },
    );
    expect(queue.markDone).toHaveBeenCalledWith(
      'main-job',
      'content-1',
      'claim-1',
      'template-1',
    );
  });

  it('processes mixed jobs serially and keeps polling after an empty claim', async () => {
    jest.useFakeTimers();
    const first = { id: 'first', job_type: 'page', mode: 'library', claim_token: 'claim-1' };
    const second = { id: 'second', job_type: 'page', mode: 'ai', claim_token: 'claim-2' };
    const queue = {
      pickAndClaim: jest.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValue(null),
    };
    const worker = new QueueWorker(
      queue as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    let releaseFirst!: () => void;
    const firstFinished = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const processItem = jest.spyOn(worker as any, 'processItem')
      .mockReturnValueOnce(firstFinished)
      .mockResolvedValue(undefined);

    worker.onModuleInit();
    try {
      await jest.advanceTimersByTimeAsync(0);
      await worker.processQueue();
      expect(queue.pickAndClaim).toHaveBeenCalledTimes(1);
      expect(processItem).toHaveBeenCalledWith(first);
      releaseFirst();
      await jest.advanceTimersByTimeAsync(0);
      expect(processItem.mock.calls).toEqual([[first], [second]]);
      const claimsAfterDrain = queue.pickAndClaim.mock.calls.length;
      await jest.advanceTimersByTimeAsync(15_000);
      expect(queue.pickAndClaim.mock.calls.length).toBeGreaterThan(claimsAfterDrain);
    } finally {
      await (worker as any).onModuleDestroy?.();
    }
  });
});
