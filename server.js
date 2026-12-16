import express from 'express';
import worker from './dist/server/index.js';
import { hasSessionCookie, roleLoginEnabled } from './src/auth.js';
import { databaseBinding, migrateDatabase, openDatabase } from './src/database.js';
import { mountPickupSite } from './src/pickup.js';
import { mountTelegram } from './src/telegram.js';

const app=express();
app.disable('x-powered-by');
let databaseReady;

function getDatabase() {
  if(!databaseReady) {
    const pool=openDatabase();
    databaseReady=migrateDatabase(pool).then(()=>pool).catch(async error=>{
      await pool.end();
      databaseReady=undefined;
      throw error;
    });
  }
  return databaseReady;
}

mountTelegram(app,getDatabase);
mountPickupSite(app,getDatabase);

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

  let database;
  if(url.pathname==='/api/session' && request.method==='GET' && !hasSessionCookie(request)) {
    return outgoing.set('Cache-Control','no-store').json({signedIn:false,first:false,role:null,roleLogin:roleLoginEnabled(process.env)});
  }
  if(url.pathname.startsWith('/api/')) {
    if(!process.env.DATABASE_URL && !process.env.POSTGRES_URL) {
      return outgoing.status(503).json({error:'База данных ещё не подключена.'});
    }
    database=databaseBinding(await getDatabase());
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
