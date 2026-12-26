import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { Pool, types } from 'pg';
import { SqlQuery, quoteIdentifier } from './sql-query';
import { LocalStorage } from './local-storage';

types.setTypeParser(20, Number);
types.setTypeParser(1700, Number);

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private pool!: Pool;
  readonly storage = new LocalStorage();

  async onModuleInit(): Promise<void> {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL obrigatoria.');
    this.pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5,
      connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000,
      options: '-c search_path=pseo,pg_catalog -c statement_timeout=30000' });
    await this.pool.query('SELECT 1');
  }

  getClient(): this { return this; }
  from(table: string): SqlQuery { return new SqlQuery(this.pool, `pseo.${quoteIdentifier(table)}`); }
  rpc(name: string, args: Record<string, unknown> = {}): SqlQuery { return new SqlQuery(this.pool, '', {name,args}); }
  async onModuleDestroy(): Promise<void> { await this.pool?.end(); }
}
