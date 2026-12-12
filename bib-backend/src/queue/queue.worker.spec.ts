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
    process.env.QUEUE_CONCURRENCY_AI = '1';
    process.env.QUEUE_CONCURRENCY_TEMPLATE = '1';
    process.env.QUEUE_CONCURRENCY_LIBRARY = '1';
    process.env.QUEUE_WORKER_ENABLED = 'true';
  });

  afterEach(() => {
    restoreEnv('QUEUE_CONCURRENCY_AI', originalAiConcurrency);
    restoreEnv('QUEUE_CONCURRENCY_TEMPLATE', originalTemplateConcurrency);
    restoreEnv('QUEUE_CONCURRENCY_LIBRARY', originalLibraryConcurrency);
    restoreEnv('QUEUE_WORKER_ENABLED', originalWorkerEnabled);
  });

  it('processes a queued main page and marks the job done', async () => {
    const mainPageJob = {
      id: 'main-job',
      service_id: 'service-1',
      payload: { is_main_page: true },
      claim_token: 'claim-1',
    };
    let claimedMainPage = false;
    const queue = {
      pickAndClaim: jest.fn(async (_mode: string, jobType: string) => {
        if (jobType === 'template' && !claimedMainPage) {
          claimedMainPage = true;
          return mainPageJob;
        }
        return null;
      }),
      hasPending: jest.fn().mockResolvedValue(false),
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

  it('runs every mode again when new work arrives while another mode is active', async () => {
    const worker = new QueueWorker(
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
    let releaseTemplate!: () => void;
    const templateStarted = new Promise<void>((resolve) => {
      releaseTemplate = resolve;
    });
    let notifyTemplateStarted!: () => void;
    const templateEntered = new Promise<void>((resolve) => {
      notifyTemplateStarted = resolve;
    });
    const calls: string[] = [];

    jest
      .spyOn(worker as never, 'runWorkerLoop' as never)
      .mockImplementation(async (mode: 'ai' | 'template' | 'library') => {
        calls.push(mode);
        if (
          mode === 'template' &&
          calls.filter((item) => item === mode).length === 1
        ) {
          notifyTemplateStarted();
          await templateStarted;
        }
      });

    jest
      .spyOn(worker as never, 'runTemplateGenerationLoop' as never)
      .mockImplementation(async () => {
        calls.push('template-generation');
      });

    const processing = worker.processQueue();
    await templateEntered;
    await worker.processQueue();
    releaseTemplate();
    await processing;

    expect(calls.filter((mode) => mode === 'ai')).toHaveLength(2);
    expect(calls.filter((mode) => mode === 'template')).toHaveLength(2);
    expect(calls.filter((mode) => mode === 'library')).toHaveLength(2);
    expect(calls.filter((mode) => mode === 'hybrid')).toHaveLength(2);
    expect(calls.filter((mode) => mode === 'template-generation')).toHaveLength(
      2,
    );
  });
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
