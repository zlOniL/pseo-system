import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QueueWorker } from './queue.worker';

describe('Deployment drain', () => {
  it('does not claim during a deployment pause and resumes afterward', async () => {
    const directory=mkdtempSync(join(tmpdir(),'pseo-deploy-'));
    const flag=join(directory,'pause');
    const previous=process.env.DEPLOY_PAUSE_FILE;
    const enabled=process.env.QUEUE_WORKER_ENABLED;
    process.env.DEPLOY_PAUSE_FILE=flag;process.env.QUEUE_WORKER_ENABLED='true';
    writeFileSync(flag,'pause');
    const queue={pickAndClaim:jest.fn().mockResolvedValue(null)};
    const worker=new QueueWorker(queue as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never);
    try {
      worker.onModuleInit();await worker.processQueue();
      expect(queue.pickAndClaim).not.toHaveBeenCalled();
      unlinkSync(flag);await worker.processQueue();
      expect(queue.pickAndClaim).toHaveBeenCalledTimes(1);
    } finally {
      worker.onModuleDestroy();
      if(previous===undefined)delete process.env.DEPLOY_PAUSE_FILE;else process.env.DEPLOY_PAUSE_FILE=previous;
      if(enabled===undefined)delete process.env.QUEUE_WORKER_ENABLED;else process.env.QUEUE_WORKER_ENABLED=enabled;
      if(existsSync(flag))unlinkSync(flag);rmdirSync(directory);
    }
  });
});
