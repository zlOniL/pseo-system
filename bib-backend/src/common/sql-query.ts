import type { Pool } from 'pg';
import { queuedContent } from '../contents/queued-content';
import { localUrls } from './local-urls';

export function quoteIdentifier(value: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(value)) throw new Error('Identificador SQL invalido.');
  return `"${value}"`;
}
const JSON_FIELDS = new Set('images related_services score_issues content_json hybrid_manifest tags payload hybrid_state boundary_config editable_fields hybrid_config generation_issues'.split(' '));

/** Internal parameterized SQL builder; no HTTP gateway or Supabase SDK. */
export class SqlQuery implements PromiseLike<any> {
  private fields = '*';
  private predicates: string[] = [];
  private values: unknown[] = [];
  private sorts: string[] = [];
  private take?: number;
  private skip = 0;
  private cardinality: 'many' | 'one' | 'optional' = 'many';
  private kind: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private rows: Record<string, unknown>[] = [];
  private conflict?: string;
  private ignoreDuplicates = false;
  private exactCount = false;
  private head = false;
  private selected = false;
  private signal?: AbortSignal;
  private execution?: Promise<any>;
  constructor(private pool: Pool, private table: string,
    private fn?: { name: string; args: Record<string, unknown> }) {}
  private param(value: unknown): string { this.values.push(value); return `$${this.values.length}`; }
  select(fields = '*', options?: { count?: string; head?: boolean }): this {
    this.selected = true;
    this.fields = fields === '*' ? '*' : fields.split(',').map(x => quoteIdentifier(x.trim())).join(',');
    this.exactCount = options?.count === 'exact'; this.head = options?.head ?? false; return this;
  }
  eq(key: string, value: unknown): this {
    const json = /^([a-z_][a-z0-9_]*)->>([a-z_][a-z0-9_]*)$/i.exec(key);
    const column = json && JSON_FIELDS.has(json[1])
      ? `${quoteIdentifier(json[1])}->>${this.param(json[2])}`
      : quoteIdentifier(key);
    this.predicates.push(`${column} = ${this.param(value)}`); return this;
  }
  gte(key: string, value: unknown): this { this.predicates.push(`${quoteIdentifier(key)} >= ${this.param(value)}`); return this; }
  lte(key: string, value: unknown): this { this.predicates.push(`${quoteIdentifier(key)} <= ${this.param(value)}`); return this; }
  like(key: string, value: string): this { this.predicates.push(`${quoteIdentifier(key)} LIKE ${this.param(value)}`); return this; }
  ilike(key: string, value: string): this { this.predicates.push(`${quoteIdentifier(key)} ILIKE ${this.param(value)}`); return this; }
  is(key: string, value: unknown): this {
    if (value !== null) throw new Error('Unsupported IS filter');
    this.predicates.push(`${quoteIdentifier(key)} IS NULL`); return this;
  }
  not(key: string, operator: string, value: unknown): this {
    if (operator !== 'is' || value !== null) throw new Error('Unsupported NOT filter');
    this.predicates.push(`${quoteIdentifier(key)} IS NOT NULL`); return this;
  }
  in(key: string, values: unknown[]): this {
    this.predicates.push(values.length ? `${quoteIdentifier(key)} IN (${values.map(v => this.param(v)).join(',')})` : 'false'); return this;
  }
  or(expression: string): this {
    const parts = expression.split(',').map(term => {
      const match = /^([a-z_]+)\.(eq|is|ilike)\.(.*)$/i.exec(term);
      if (!match) throw new Error('Unsupported OR filter');
      const [,key,op,value] = match;
      if (op === 'is' && value === 'null') return `${quoteIdentifier(key)} IS NULL`;
      if (op === 'is') throw new Error('Unsupported OR IS filter');
      return `${quoteIdentifier(key)} ${op === 'eq' ? '=' : 'ILIKE'} ${this.param(value)}`;
    });
    this.predicates.push(`(${parts.join(' OR ')})`); return this;
  }
  order(key: string, options?: { ascending?: boolean; nullsFirst?: boolean }): this {
    this.sorts.push(`${quoteIdentifier(key)} ${options?.ascending === false ? 'DESC' : 'ASC'} ${options?.nullsFirst === undefined ? '' : options.nullsFirst ? 'NULLS FIRST' : 'NULLS LAST'}`); return this;
  }
  limit(value: number): this { this.take = Math.max(0, Math.floor(value)); return this; }
  range(from: number, to: number): this { this.skip = Math.max(0, Math.floor(from)); return this.limit(to - from + 1); }
  single(): this { this.cardinality = 'one'; return this; }
  maybeSingle(): this { this.cardinality = 'optional'; return this; }
  abortSignal(signal: AbortSignal): this { this.signal = signal; return this; }
  insert(rows: Record<string, unknown> | Record<string, unknown>[]): this { this.kind = 'insert'; this.rows = Array.isArray(rows) ? rows : [rows]; return this; }
  upsert(rows: Record<string, unknown> | Record<string, unknown>[], options?: { onConflict?: string; ignoreDuplicates?: boolean }): this {
    this.conflict = options?.onConflict ?? 'id'; this.ignoreDuplicates = options?.ignoreDuplicates ?? false; return this.insert(rows);
  }
  update(row: Record<string, unknown>): this { this.kind = 'update'; this.rows = [row]; return this; }
  delete(): this { this.kind = 'delete'; return this; }
  private encoded(key: string, value: unknown): unknown {
    return value !== null && JSON_FIELDS.has(key) ? JSON.stringify(value) : value;
  }
  private async execute(): Promise<any> {
    try {
      this.signal?.throwIfAborted(); queuedContent.getStore()?.signal.throwIfAborted();
      let statement: string;
      const where = this.predicates.length ? ` WHERE ${this.predicates.join(' AND ')}` : '';
      let count: number | undefined;
      if (this.fn) {
        const params = Object.entries(this.fn.args).map(([key,value]) => `${quoteIdentifier(key)} => ${this.param(value && typeof value === 'object' ? JSON.stringify(value) : value)}`);
        statement = `SELECT * FROM pseo.${quoteIdentifier(this.fn.name)}(${params.join(',')})`;
      } else if (this.kind === 'select') {
        if (this.exactCount) {
          const result = await this.pool.query(`SELECT count(*)::integer AS count FROM ${this.table}${where}`, this.values);
          count = result.rows[0].count;
          if (this.head) return { data: null, error: null, count };
        }
        statement = `SELECT ${this.fields} FROM ${this.table}${where}`;
        if (this.sorts.length) statement += ` ORDER BY ${this.sorts.join(',')}`;
        if (this.take !== undefined) statement += ` LIMIT ${this.take}`;
        if (this.skip) statement += ` OFFSET ${this.skip}`;
      } else if (this.kind === 'delete') {
        if (!where) throw new Error('DELETE sem filtro bloqueado.');
        statement = `DELETE FROM ${this.table}${where}${this.selected ? ` RETURNING ${this.fields}` : ''}`;
      } else if (this.kind === 'update') {
        if (!where) throw new Error('UPDATE sem filtro bloqueado.');
        const assignments = Object.entries(this.rows[0]).filter(([,v]) => v !== undefined).map(([key,value]) => `${quoteIdentifier(key)}=${this.param(this.encoded(key,value))}`);
        statement = `UPDATE ${this.table} SET ${assignments.join(',')}${where}${this.selected ? ` RETURNING ${this.fields}` : ''}`;
      } else {
        if (!this.rows.length) return { data: [], error: null };
        const keys = [...new Set(this.rows.flatMap(row => Object.keys(row).filter(key => row[key] !== undefined)))];
        const values = this.rows.map(row => '(' + keys.map(key => row[key] === undefined ? 'DEFAULT' : this.param(this.encoded(key,row[key]))).join(',') + ')');
        statement = `INSERT INTO ${this.table} (${keys.map(quoteIdentifier).join(',')}) VALUES ${values.join(',')}`;
        if (this.conflict) {
          const conflicts = this.conflict.split(',').map(x => x.trim());
          const updates = keys.filter(key => !conflicts.includes(key));
          statement += ` ON CONFLICT (${conflicts.map(quoteIdentifier).join(',')}) `;
          statement += this.ignoreDuplicates || !updates.length ? 'DO NOTHING' : `DO UPDATE SET ${updates.map(key => `${quoteIdentifier(key)}=EXCLUDED.${quoteIdentifier(key)}`).join(',')}`;
        }
        if (this.selected) statement += ` RETURNING ${this.fields}`;
      }
      const result = await this.pool.query(statement, this.values);
      let data: any = result.rows;
      if (this.fn && ['reserve_queue_ai_call','renew_queue_claim'].includes(this.fn.name)) data = result.rows[0]?.[this.fn.name] ?? false;
      else if (this.cardinality !== 'many') {
        if (data.length > 1 || (!data.length && this.cardinality === 'one'))
          return { data: null, error: { code: 'PGRST116', message: 'Esperado um unico registro.' } };
        data = data[0] ?? null;
      }
      // Source hashes in imported hybrid manifests refer to the original library.
      // Rewrite URLs on final contents, not on the hashed source fragments.
      return { data: this.table === 'pseo."section_library"' ? data : localUrls(data), error: null, ...(count === undefined ? {} : { count }) };
    } catch (error) {
      return { data: null, error: { code: (error as any).code, message: (error as Error).message } };
    }
  }
  then<TResult1 = any, TResult2 = never>(onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null): Promise<TResult1 | TResult2> {
    this.execution ??= this.execute();
    return this.execution.then(onfulfilled, onrejected);
  }
}
