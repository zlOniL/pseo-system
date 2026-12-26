import { existsSync } from 'node:fs';

export function deploymentPaused(): boolean {
  return existsSync(process.env.DEPLOY_PAUSE_FILE ?? '/run/pseo-deploy/pause');
}
