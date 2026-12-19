const iterations = 100000;
const encoder = new TextEncoder();
const sessionAge = 14 * 24 * 60 * 60;
const hashPattern = /^[a-f0-9]{32}\.[a-f0-9]{64}$/;
export const roleLoginEnabled = env => Boolean(env.STAFF_PASSWORD_HASH || env.MANAGEMENT_PASSWORD_HASH);
const rolesReady = env => [env.STAFF_PASSWORD_HASH,env.MANAGEMENT_PASSWORD_HASH].every(hash=>hashPattern.test(hash || ''));
const hex = bytes => Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2,'0')).join('');
const random = size => hex(crypto.getRandomValues(new Uint8Array(size)));
export const digest = async data => hex(await crypto.subtle.digest('SHA-256',typeof data==='string'?encoder.encode(data):data));

export async function makeHash(password, salt=random(16)) {
  const key = await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
  const bytes = Uint8Array.from(salt.match(/../g),byte=>parseInt(byte,16));
  const result = await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',iterations,salt:bytes},key,256);
  return salt+'.'+hex(result);
}
function equal(first,second) {
  if (first.length !== second.length) return false;
  let diff=0;
  for(let i=0;i<first.length;i++) diff|=first.charCodeAt(i)^second.charCodeAt(i);
  return diff===0;
}
async function verify(password,hash) {
  return typeof password==='string' && password.length<=128 && hashPattern.test(hash || '') &&
    equal(await makeHash(password,hash.split('.')[0]),hash);
}
export const now = () => Math.floor(Date.now()/1000);
export const setting = (db,key) => db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first('value');
export function json(data, status=200, headers={}) {
  return Response.json(data,{status,headers:{'Cache-Control':'no-store',...headers}});
}
export const fail = (error,status=400,details={}) => json({error,...details},status);
function sessionCookie(request, token, age) {
  const secure = new URL(request.url).protocol==='https:' ? '; Secure' : '';
  return 'reestr_session='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+secure;
}
function rawToken(request) {
  return /(?:^|;\s*)reestr_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.get('Cookie') || '')?.[1];
}
export const hasSessionCookie=request=>Boolean(rawToken(request));
export const sessionKey=request=>rawToken(request)?digest(rawToken(request)):null;
async function passwordState(env) {
  const current = await setting(env.DB,'password');
  const hash = current || env.INITIAL_PASSWORD_HASH;
  return {current,hash,version: hash ? await digest(hash) : '',first:!current && env.ALLOW_INITIAL_PASSWORD!=='1'};
}
export async function authenticate(request,env) {
  const token=rawToken(request);
  if(!token) return null;
  const found=await env.DB.prepare('SELECT auth_version, role FROM sessions WHERE token = ? AND expires > ?')
    .bind(await digest(token),now()).first();
  if(!found) return null;
  if(roleLoginEnabled(env)) {
    if(!rolesReady(env)) return null;
    const hash=found.role==='management' ? env.MANAGEMENT_PASSWORD_HASH : env.STAFF_PASSWORD_HASH;
    return hashPattern.test(hash || '') && equal(found.auth_version,await digest('role:'+found.role+':'+hash)) ?
      {role:found.role,first:false} : null;
  }
  const state=await passwordState(env);
  return equal(found.auth_version,state.version) ? {...state,role:'staff'} : null;
}
async function issueSession(request,env,version,first,role='staff') {
  const token=random(32);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires <= ?').bind(now()),
    env.DB.prepare('INSERT INTO sessions (token, auth_version, expires, role) VALUES (?, ?, ?, ?)').bind(await digest(token),version,now()+sessionAge,role),
  ]);
  return json({signedIn:true,first,role},200,{'Set-Cookie':sessionCookie(request,token,sessionAge)});
}
async function ipKey(request,scope) {
  const ip=request.headers.get('CF-Connecting-IP') || 'local';
  return scope+':'+await digest(ip);
}
export async function countAttempt(db,key,seconds) {
  return db.prepare(`INSERT INTO attempts VALUES (?, 1, ?)
    ON CONFLICT(key) DO UPDATE SET
    count = CASE WHEN attempts.expires <= ? THEN 1 ELSE attempts.count + 1 END,
    expires = CASE WHEN attempts.expires <= ? THEN excluded.expires ELSE attempts.expires END
    RETURNING count`).bind(key,now()+seconds,now(),now()).first('count');
}
async function limit(db,key) {
  const item=await db.prepare('SELECT count FROM attempts WHERE key = ? AND expires > ?').bind(key,now()).first('count');
  return item || 0;
}
const changeError = password => typeof password !== 'string' || password.length < 12 || password.length > 128 ||
  !/\S/.test(password) ? 'Введите пароль от 12 до 128 символов.' : '';
async function replacePassword(db,current,hash) {
  if(current) {
    const result=await db.prepare("UPDATE settings SET value = ? WHERE key = 'password' AND value = ?").bind(hash,current).run();
    return result.meta.changes===1;
  }
  const result=await db.prepare("INSERT INTO settings VALUES ('password', ?) ON CONFLICT(key) DO NOTHING").bind(hash).run();
  return result.meta.changes===1;
}
export async function verifyTelegramStaff(password,env,telegramId) {
  if (!rolesReady(env)) return {status:503};
  const key='telegram-staff:'+await digest(telegramId);
  if (await countAttempt(env.DB,key,900)>5) return {status:429};
  if (await countAttempt(env.DB,'telegram-staff:total',900)>40) return {status:429};
  if (!await verify(password,env.STAFF_PASSWORD_HASH) || await verify(password,env.MANAGEMENT_PASSWORD_HASH)) return {status:401};
  await env.DB.prepare('DELETE FROM attempts WHERE key = ?').bind(key).run();
  return {version:await telegramStaffVersion(env)};
}
export const telegramStaffVersion = env => rolesReady(env) ? digest('role:staff:'+env.STAFF_PASSWORD_HASH) : null;

const waitMessage='Слишком много попыток. Попробуйте через 15 минут.';

export async function handleAuth(path,request,env,body) {
  const {DB}=env;
  if(path==='/api/login') {
    const dual=roleLoginEnabled(env);
    const state=dual ? null : await passwordState(env);
    if(dual ? !rolesReady(env) : !state.hash) {
      return fail('Владелец ещё не настроил пароль.',503);
    }
    const key=await ipKey(request,'login');
    const attempts=await countAttempt(DB,key,900);
    if(attempts>8) return fail(waitMessage,429);
    if(dual) {
      const [staff, management]=await Promise.all([
        verify(body.password,env.STAFF_PASSWORD_HASH), verify(body.password,env.MANAGEMENT_PASSWORD_HASH),
      ]);
      if(!staff && !management) return fail('Неверный пароль',401);
      if(staff && management) return fail('Владелец должен задать разные пароли.',503);
      const role=management ? 'management' : 'staff';
      const hash=management ? env.MANAGEMENT_PASSWORD_HASH : env.STAFF_PASSWORD_HASH;
      await DB.prepare('DELETE FROM attempts WHERE key = ?').bind(key).run();
      return issueSession(request,env,await digest('role:'+role+':'+hash),false,role);
    }
    if(!await verify(body.password,state.hash)) return fail('Неверный пароль.',401);
    await DB.prepare('DELETE FROM attempts WHERE key = ?').bind(key).run();
    return issueSession(request,env,state.version,state.first);
  }
  if(path==='/api/logout') {
    const token=rawToken(request);
    if(token) await DB.prepare('DELETE FROM sessions WHERE token = ?').bind(await digest(token)).run();
    return json({ok:true},200,{'Set-Cookie':sessionCookie(request,'',0)});
  }
  if(roleLoginEnabled(env) && ['/api/password','/api/reset-request','/api/reset-password'].includes(path)) {
    return fail('Пароли хранятся в настройках сервера.',404);
  }
  if(path==='/api/password') {
    const state=await authenticate(request,env);
    if(!state) return fail('Войдите снова.',401);
    const error=changeError(body.password);
    if(error) return fail(error);
    const key=await ipKey(request,'password');
    if(await countAttempt(DB,key,900)>8) return fail(waitMessage,429);
    if(!await verify(body.current,state.hash)) return fail('Текущий пароль введён неверно.');
    if(body.current===body.password) return fail('Введите новый пароль, который отличается от текущего.');
    const hash=await makeHash(body.password);
    if(!await replacePassword(DB,state.current,hash)) return fail('Пароль уже изменился. Войдите снова.',409);
    await DB.prepare('DELETE FROM attempts WHERE key = ?').bind(key).run();
    return issueSession(request,env,await digest(hash),false);
  }
  if(path==='/api/reset-request') {
    const key=await ipKey(request,'reset-invalid');
    if(await limit(DB,key)>=5) return fail(waitMessage,429);
    const to=String(body.email || '').trim().toLowerCase();
    if(!env.RESET_EMAIL || !equal(to,String(env.RESET_EMAIL).toLowerCase())) {
      const attempts=await countAttempt(DB,key,900);
      return attempts>=5 ? fail(waitMessage,429) : fail('Запрос отклонён. Проверьте адрес восстановления.');
    }
    if(!env.MAIL_KEY || !env.MAIL_FROM || !env.SITE_ORIGIN) return fail('Отправка писем ещё не настроена владельцем.',503);
    const mailLimit=await countAttempt(DB,'reset-mail',900);
    if(mailLimit>3) return fail(waitMessage,429);
    const state=await passwordState(env);
    const token=random(32);
    const tokenHash=await digest(token);
    const link=new URL('/?reset='+token,env.SITE_ORIGIN).href;
    await DB.batch([
      DB.prepare('DELETE FROM resets WHERE expires <= ?').bind(now()),
      DB.prepare('INSERT INTO resets VALUES (?, ?, ?)').bind(tokenHash,now()+1800,state.version),
    ]);
    let sent;
    try {
      sent=await fetch('https://api.resend.com/emails',{
        method:'POST',headers:{Authorization:'Bearer '+env.MAIL_KEY,'Content-Type':'application/json'},
        body:JSON.stringify({from:env.MAIL_FROM,to:[to],subject:'Сброс пароля в Фулфилменте',text:'Откройте ссылку для смены пароля. Она действует 30 минут.\n\n'+link}),
      });
    } catch { /* The same response covers a network failure and a rejected delivery. */ }
    if(!sent?.ok) {
      await DB.prepare('DELETE FROM resets WHERE token = ?').bind(tokenHash).run();
      return fail('Письмо не отправилось. Проверьте настройки отправки или попробуйте позже.',502);
    }
    return json({ok:true});
  }
  if(path==='/api/reset-password') {
    const error=changeError(body.password);
    if(error) return fail(error);
    if(!/^[a-f0-9]{64}$/.test(body.token || '')) return fail('Запросите новую ссылку на сброс.');
    const state=await passwordState(env);
    const hash=await makeHash(body.password);
    const tokenHash=await digest(body.token);
    // Compare and update in one statement, so parallel links cannot race a password change.
    const result=await DB.batch([
      DB.prepare(`INSERT INTO settings (key, value)
        SELECT 'password', ? WHERE EXISTS
          (SELECT 1 FROM resets WHERE token = ? AND expires > ? AND auth_version = ?)
        AND ((CAST(? AS TEXT) IS NULL AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'password'))
          OR (SELECT value FROM settings WHERE key = 'password') = ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value = ?`)
        .bind(hash,tokenHash,now(),state.version,state.current,state.current,state.current),
      DB.prepare('DELETE FROM resets WHERE token = ?').bind(tokenHash),
    ]);
    if(result[0].meta.changes!==1) return fail('Ссылка устарела. Запросите новую.');
    return issueSession(request,env,await digest(hash),false);
  }
  return null;
}
