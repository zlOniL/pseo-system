import { mkdir, writeFile, unlink, realpath } from 'node:fs/promises';
import { resolve, dirname, sep } from 'node:path';

export class LocalStorage {
  from(bucket: string) {
    const root = resolve(process.env.MEDIA_ROOT ?? '/srv/media');
    const safe = (key: string) => {
      if (bucket !== 'service-media' || key.includes('\\') || key.split('/').some(p => p === '..' || p.startsWith('.')))
        throw new Error('Caminho de storage invalido.');
      const target = resolve(root, bucket, key);
      if (!target.startsWith(root + sep)) throw new Error('Caminho fora do storage.');
      return target;
    };
    return {
      upload: async (key: string, data: Buffer, _options?: unknown) => {
        try {
          const path = safe(key);
          await mkdir(dirname(path), { recursive: true });
          const parent = await realpath(dirname(path));
          if (!parent.startsWith((await realpath(root)) + sep)) throw new Error('Storage symlink invalido.');
          await writeFile(path, data, { flag: 'wx' });
          return { error: null };
        } catch (error) { return { error: { message: (error as Error).message } }; }
      },
      getPublicUrl: (key: string) => {
        safe(key);
        const base = (process.env.MEDIA_PUBLIC_URL ?? 'http://pseo-media.localhost').replace(/\/$/, '');
        return { data: { publicUrl: `${base}/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}` } };
      },
      remove: async (keys: string[]) => {
        try {
          for (const key of keys) {
            const target = safe(key);
            const parent = await realpath(dirname(target));
            if (!parent.startsWith((await realpath(root)) + sep)) throw new Error('Storage symlink invalido.');
            await unlink(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
          }
          return { error: null };
        } catch (error) { return { error: { message: (error as Error).message } }; }
      },
    };
  }
}
