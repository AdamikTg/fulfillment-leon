import express from 'express';
import worker from './dist/server/index.js';
import { databaseBinding, openDatabase } from './src/database.js';

const app=express();
app.disable('x-powered-by');
let database;

app.use(async (incoming,outgoing)=>{
  const protocol=process.env.VERCEL ? 'https' : 'http';
  const url=new URL(protocol+'://'+incoming.headers.host);
  const target=new URL(incoming.originalUrl,url);
  url.pathname=target.pathname;
  url.search=target.search;

  const headers=new Headers();
  for(const [name,value] of Object.entries(incoming.headers)) {
    if(value!==undefined) headers.set(name,Array.isArray(value)?value.join(', '):value);
  }
  headers.delete('cf-connecting-ip');
  const ip=process.env.VERCEL ? headers.get('x-vercel-forwarded-for') : incoming.socket.remoteAddress;
  if(ip) headers.set('cf-connecting-ip',ip);

  const request=new Request(url,{
    method:incoming.method,headers,
    ...(!['GET','HEAD'].includes(incoming.method)?{body:incoming,duplex:'half'}:{}),
  });

  if(url.pathname.startsWith('/api/')) {
    if(!database && process.env.TURSO_DATABASE_URL) database=databaseBinding(openDatabase());
    if(!database) return outgoing.status(503).json({error:'База данных ещё не подключена.'});
  }
  const response=await worker.fetch(request,{...process.env,DB:database});
  outgoing.writeHead(response.status,Object.fromEntries(response.headers));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
});

app.use((error,req,res,next)=>{
  if(res.headersSent) return next(error);
  console.error('Фулфилмент: ошибка обработки запроса');
  res.set('Cache-Control','no-store').status(500).json({error:'Не удалось обработать запрос.'});
});

export default app;
