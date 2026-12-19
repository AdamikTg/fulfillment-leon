import { once } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mountTelegram } from '../src/telegram.js';
import { OWNER } from './command.mjs';

test('legacy API keeps an unapproved group inactive but no longer tells old bots to leave',async t=>{
  const previous=process.env.TELEGRAM_INTAKE_SECRET;
  const secret='test-join-without-approval-no-production-data';
  process.env.TELEGRAM_INTAKE_SECRET=secret;
  t.after(()=>previous===undefined?delete process.env.TELEGRAM_INTAKE_SECRET:process.env.TELEGRAM_INTAKE_SECRET=previous);
  const known=new Map();
  let primary=null;
  const held=[];
  async function query(sql,args=[]){
    const q=sql.replace(/\s+/gu,' ').trim();
    if(/^(?:BEGIN|COMMIT|ROLLBACK)$/.test(q))return {rows:[]};
    if(q.startsWith('SELECT chat_id,reset_at FROM telegram_group'))return {rows:[{chat_id:primary,reset_at:0}]};
    if(q.startsWith('SELECT active,event_at FROM telegram_connected_groups'))return {rows:known.has(args[0])?[known.get(args[0])]:[]};
    if(q.startsWith('INSERT INTO telegram_connected_groups')){held.push(q);known.set(args[0],{active:true,event_at:args[2]});return {rows:[]};}
    if(q.startsWith('UPDATE telegram_group SET chat_id=')){held.push(q);primary=args[0];return {rows:[]};}
    if(q.startsWith('SELECT active FROM telegram_connected_groups'))return {rows:known.has(args[0])?[known.get(args[0])]:[]};
    throw Error('Unexpected mocked query '+q);
  }
  const db={query,connect:async()=>({query,release:()=>{}})};
  const app=express();mountTelegram(app,async()=>db);
  const srv=app.listen(0,'127.0.0.1');await once(srv,'listening');t.after(()=>srv.close());
  const root='http://127.0.0.1:'+srv.address().port+'/api/telegram/';
  const post=async(path,data)=>{const response=await fetch(root+path,{method:'POST',
    headers:{authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify(data)});
    return response.json();
  };
  const chatId='-77001';
  assert.deepEqual(await post('group',{chatId,title:'Тестовая группа',senderId:'123',date:10}),{allowed:true,primary:false,pending:true});
  assert.deepEqual(await post('group-state',{chatId}),{active:false});
  assert.equal(held.length,0);
  assert.deepEqual(await post('group',{chatId,title:'Тестовая группа',senderId:OWNER,date:11}),{allowed:true,primary:false,isPrimary:true});
  assert.deepEqual(await post('group-state',{chatId}),{active:true});
  assert.equal(held.length,2);
});
