import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { aiModelSelection } from './ai/ai-model-selection';
import type { Request, Response, NextFunction } from 'express';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  if (!process.env.BACKEND_PROXY_TOKEN) throw new Error('BACKEND_PROXY_TOKEN obrigatorio.');
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/healthz') { res.json({ok:true}); return; }
    if (req.header('x-backend-token') !== process.env.BACKEND_PROXY_TOKEN) {
      res.status(401).json({message:'Autenticacao obrigatoria.'});return;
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
