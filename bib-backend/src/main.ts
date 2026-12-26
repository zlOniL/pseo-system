import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { aiModelSelection } from './ai/ai-model-selection';
import type { Request, Response, NextFunction } from 'express';
import { deploymentPaused } from './common/deployment-control';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  if (!process.env.BACKEND_PROXY_TOKEN) throw new Error('BACKEND_PROXY_TOKEN obrigatorio.');
  let activeWrites = 0;
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/healthz') { res.json({ok:true, revision: process.env.APP_REVISION ?? 'local', activeWrites, deploymentPaused: deploymentPaused()}); return; }
    if (req.header('x-backend-token') !== process.env.BACKEND_PROXY_TOKEN) {
      res.status(401).json({message:'Autenticacao obrigatoria.'});return;
    }
    if (!['GET','HEAD','OPTIONS'].includes(req.method)) {
      if (deploymentPaused()) {
        res.status(503).json({message:'Atualizacao em curso. Tente novamente em instantes.'});return;
      }
      activeWrites++;
      let completed = false;
      const release = () => { if (!completed) { completed = true; activeWrites--; } };
      res.once('finish',release);
      res.once('close',release);
    }
    next();
  });
  app.enableShutdownHooks();
  app.use((req: Request, _res: Response, next: NextFunction) => {
    try {
      aiModelSelection.run(req.header('x-ai-model'), next);
    } catch (error) {
      next(error);
    }
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(process.env.PORT ?? 3001);
}
void bootstrap();
