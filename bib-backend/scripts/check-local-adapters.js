/* Real PostgreSQL and disk checks. All probe SQL is rolled back. */
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {SqlQuery}=require('../dist/common/sql-query');
const {LocalStorage}=require('../dist/common/local-storage');

(async()=>{
 const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1});
 const client=await pool.connect();
 try {
  await client.query('BEGIN');
  await client.query('CREATE TABLE pseo._adapter_probe (id text PRIMARY KEY,city text,images jsonb,status text)');
  const q=()=>new SqlQuery(client,'pseo."_adapter_probe"');
  let r=await q().insert({id:'probe',city:"Porto' --",images:['a'],status:'draft'}).select().single();
  assert.equal(r.error,null);assert.deepEqual(r.data.images,['a']);
  r=await q().select('id',{count:'exact'}).eq('city',"Porto' --").range(0,9);
  assert.equal(r.error,null);assert.equal(r.count,1);assert.equal(r.data.length,1);
  r=await q().update({images:['b'],status:'approved'}).eq('id','probe').select().single();
  assert.equal(r.error,null);assert.deepEqual(r.data.images,['b']);
  r=await q().upsert({id:'probe',city:'Lisboa',status:'draft'}).select().single();
  assert.equal(r.error,null);assert.equal(r.data.city,'Lisboa');
  r=await q().delete().eq('id','probe');assert.equal(r.error,null);
  r=await q().select('id',{count:'exact',head:true});assert.equal(r.count,0);
  console.log('PostgreSQL adapter: insert/filter/count/update/upsert/delete OK');
  const service=(await client.query("SELECT id,site_id,name FROM pseo.services WHERE site_id='a11965dc-1ea0-4c67-9e13-43e85c470e82' LIMIT 1")).rows[0];
  const city='Ensaio transacional '+Date.now();
  const queued=(await client.query("INSERT INTO pseo.queue(service_id,site_id,city,mode,job_type) VALUES ($1,$2,$3,'library','page') RETURNING id",[service.id,service.site_id,city])).rows[0];
  const job=(await client.query('SELECT * FROM pseo.claim_next_queue_item()')).rows[0];
  assert.equal(job.id,queued.id);assert.ok(job.claim_token);
  assert.equal((await client.query('SELECT pseo.renew_queue_claim($1,$2) AS ok',[job.id,job.claim_token])).rows[0].ok,true);
  assert.equal((await client.query('SELECT pseo.reserve_queue_ai_call($1,$2,40) AS ok',[job.id,job.claim_token])).rows[0].ok,true);
  assert.equal((await client.query('SELECT count(*)::integer AS n FROM pseo.claim_next_queue_item()')).rows[0].n,0);
  const payload={service_id:service.id,site_id:service.site_id,service:service.name,city,main_keyword:service.name+' '+city,html:'<h1>Ensaio</h1>',score:90,score_issues:[],generation_mode:'library',output_format:'html'};
  const saved=(await client.query('SELECT * FROM pseo.save_queued_content($1,$2,$3)',[job.id,job.claim_token,JSON.stringify(payload)])).rows[0];
  assert.ok(saved.id);assert.equal(saved.city,city);
  console.log('Queue SQL: claim/heartbeat/budget/single-active-job/atomic-save OK (rolled back)');
 } finally {await client.query('ROLLBACK');client.release();await pool.end();}
 const storage=new LocalStorage().from('service-media');
 const key='global/migration-probe-'+Date.now()+'.txt';
 const r=await storage.upload(key,Buffer.from('local-storage-probe'));
 assert.equal(r.error,null);assert.ok(storage.getPublicUrl(key).data.publicUrl.startsWith(process.env.MEDIA_PUBLIC_URL));
 assert.equal((await storage.remove([key])).error,null);
 assert.throws(()=>storage.getPublicUrl('../escape'));
 console.log('Local storage: upload/remove/path containment OK');
})().catch(error=>{console.error(error.message);process.exit(1)});
