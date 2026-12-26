import { NextRequest } from 'next/server';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function proxy(request: NextRequest, context: {params: Promise<{path: string[]}>}) {
  if (!(await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value ?? '')))
    return Response.json({message:'Sessao obrigatoria.'},{status:401});
  const {path} = await context.params;
  const base = process.env.INTERNAL_API_URL ?? 'http://pseo-backend:3001';
  const target = `${base}/${path.map(encodeURIComponent).join('/')}${request.nextUrl.search}`;
  const headers=new Headers();
  for(const name of ['content-type','x-ai-model','accept']) {
    const value=request.headers.get(name);if(value) headers.set(name,value);
  }
  headers.set('X-Backend-Token',process.env.BACKEND_PROXY_TOKEN!);
  const body=['GET','HEAD'].includes(request.method)?undefined:request.body;
  const response=await fetch(target,{
    method:request.method,headers,body,cache:'no-store',signal:request.signal,
    ...(body?{duplex:'half'}:{}),
  } as RequestInit);
  const outgoing=new Headers();
  for(const name of ['content-type','cache-control']) {
    const value=response.headers.get(name);if(value) outgoing.set(name,value);
  }
  return new Response(response.body,{status:response.status,headers:outgoing});
}
export {proxy as GET,proxy as POST,proxy as PUT,proxy as PATCH,proxy as DELETE};
