import { SqlQuery } from './sql-query';

describe('PostgreSQL query adapter', () => {
  const make = () => {
    const pool = { query: jest.fn() };
    pool.query.mockResolvedValue({rows:[{id:'one'}]});
    return { pool, query: new SqlQuery(pool as any, 'pseo."contents"') };
  };
  it('binds malicious filter values as parameters', async () => {
    const {pool,query}=make();
    const value="x' OR true; --";
    await query.select('id').eq('city',value).range(10,19);
    expect(pool.query).toHaveBeenCalledWith('SELECT "id" FROM pseo."contents" WHERE "city" = $1 LIMIT 10 OFFSET 10',[value]);
  });
  it('supports the main-page JSON queue filter with bound key and value', async () => {
    const {pool,query}=make();
    await query.select('id').eq('payload->>is_main_page','true');
    expect(pool.query).toHaveBeenCalledWith('SELECT "id" FROM pseo."contents" WHERE "payload"->>$1 = $2',['is_main_page','true']);
  });
  it('rejects SQL expressions disguised as JSON filter keys', () => {
    const {pool,query}=make();
    expect(()=>query.eq("payload->>x' OR true--",'true')).toThrow('Identificador');
    expect(pool.query).not.toHaveBeenCalled();
  });
  it('keeps update filters and JSON values in their correct parameter positions',async()=>{
    const {pool,query}=make();
    await query.update({images:['a.webp']}).eq('id','one').select('id').single();
    expect(pool.query).toHaveBeenCalledWith('UPDATE pseo."contents" SET "images"=$2 WHERE "id" = $1 RETURNING "id"',['one','["a.webp"]']);
  });
  it('does not mutate a table without a filter',async()=>{
    const {pool,query}=make();
    const result=await query.delete();
    expect(result.error).toBeTruthy();expect(pool.query).not.toHaveBeenCalled();
  });
  it('counts before pagination and supports zero matches',async()=>{
    const {pool,query}=make();pool.query.mockResolvedValueOnce({rows:[{count:0}]});
    const result=await query.select('id',{count:'exact',head:true}).eq('status','draft');
    expect(result.count).toBe(0);expect(result.data).toBeNull();
  });
  it('handles empty IN without invalid SQL',async()=>{
    const {pool,query}=make();await query.in('id',[]);
    expect(pool.query.mock.calls[0][0]).toContain('WHERE false');
  });
  it('returns scalar RPC values and supports named arguments',async()=>{
    const {pool}=make();pool.query.mockResolvedValueOnce({rows:[{renew_queue_claim:true}]});
    const result=await new SqlQuery(pool as any,'',{name:'renew_queue_claim',args:{p_job_id:'one',p_claim_token:'token'}});
    expect(result.data).toBe(true);
    expect(pool.query.mock.calls[0][0]).toContain('"p_job_id" => $1');
  });
  it('honors an already aborted request before SQL',async()=>{
    const {pool,query}=make();const controller=new AbortController();controller.abort();
    const result=await query.abortSignal(controller.signal);
    expect(result.error).toBeTruthy();expect(pool.query).not.toHaveBeenCalled();
  });
});
