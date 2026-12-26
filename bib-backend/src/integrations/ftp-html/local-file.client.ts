import { mkdir, readFile, writeFile, rename, unlink, stat, realpath } from 'node:fs/promises';
import { resolve, dirname, sep } from 'node:path';
import { RemoteFileClient, RemoteFileStat } from './remote-file-client';
import { FtpSiteConfigRow } from './ftp-site-configs.service';
import { resolveFtpPath } from './ftp-path';

/** Same publication/backup workflow, operating on the local site's volume. */
export class LocalFileClient implements RemoteFileClient {
  private root = resolve(process.env.HTML_SITE_ROOT ?? '/srv/sites/urgentereparacoes');
  constructor(private config: FtpSiteConfigRow) {
    if (config.host !== 'local-filesystem') throw new Error('Destino HTML local invalido.');
  }
  private async path(key: string): Promise<string> {
    if (key.includes('\\') || key.split('/').includes('..') || key.startsWith('/')) throw new Error('Caminho local invalido.');
    const target = resolve(this.root,key);
    if (!target.startsWith(this.root+sep)) throw new Error('Caminho fora do site.');
    // Check the nearest existing ancestor before writes or recursive mkdir.
    let ancestor = target;
    for (;;) {
      try {
        const actual=await realpath(ancestor);
        if (actual !== this.root && !actual.startsWith(this.root+sep)) throw new Error('Symlink fora do site.');
        break;
      } catch(error) {
        if ((error as any).code !== 'ENOENT') throw error;
        ancestor=dirname(ancestor);
      }
    }
    return target;
  }
  private siteKey(key: string) { return resolveFtpPath(this.config.remote_root,key); }
  resolveAttempt(key: string) { const path=this.siteKey(key); return {path,directory:dirname(path)}; }
  async testConnection() { try { await stat(await this.path(this.config.remote_root)); return {ok:true}; } catch {return {ok:false};} }
  async stat(key: string) { return this.statAccountPath(this.siteKey(key)); }
  async statAccountPath(key: string): Promise<RemoteFileStat|null> {
    try { const info=await stat(await this.path(key));return {path:key,size:info.size,modifiedAt:info.mtime}; }
    catch(error) { if ((error as any).code==='ENOENT') return null;throw error; }
  }
  async download(key: string) { return readFile(await this.path(this.siteKey(key))); }
  async ensureDirectory(key: string) { await mkdir(await this.path(this.siteKey(key)),{recursive:true}); }
  async upload(key: string,data: Buffer) { await this.uploadAccountPath(this.siteKey(key),data); }
  async uploadAccountPath(key: string,data: Buffer) { const target=await this.path(key);await mkdir(dirname(target),{recursive:true});await writeFile(target,data); }
  async rename(from: string,to: string) { await rename(await this.path(this.siteKey(from)),await this.path(this.siteKey(to))); }
  async remove(key: string) { await unlink(await this.path(this.siteKey(key))); }
}
