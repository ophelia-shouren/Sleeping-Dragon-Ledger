// Standalone beta bridge. No cookies, model keys or private chat archives are stored.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const sidecar=fileURLToPath(new URL('./sidecar.mjs',import.meta.url));
const secret=process.env.NT_ROOM_BRIDGE_SECRET||'';
const ttl=180000;
let active=null;
const fail=(code,status=400)=>Object.assign(new Error(code),{status});
const valid=(v,re)=>typeof v==='string'&&re.test(v);
function authorized(header){
  const a=Buffer.from(header||''),b=Buffer.from('Bearer '+secret);
  return secret.length>=32&&a.length===b.length&&timingSafeEqual(a,b);
}
function cleanup(s,reason='TRANSPORT_CLOSED'){
  if(s.closing)return;s.closing=true;
  if(active===s)active=null;
  s.connected=false;
  for(const pending of s.waiters.values()){clearTimeout(pending.timer);pending.reject(fail(reason,503));}
  s.waiters.clear();
  // Let the SDK actually leave the chatroom before killing its isolated process.
  if(s.proc?.stdin.writable){try{s.proc.stdin.write(JSON.stringify({op:'disconnect',rid:randomUUID()})+'\n',()=>{});}catch{}}
  const kill=setTimeout(()=>{if(s.proc?.exitCode===null)s.proc.kill('SIGKILL');},1200);kill.unref();
  s.events.length=0;s.seen.clear();
}
function rawText(value){
  if(typeof value!=='string')return '';
  if(value.length>4000)return '';
  let text=value;
  if(/^\s*[{[]/.test(value)){try{const v=JSON.parse(value);text=typeof v==='string'?v:typeof v?.text==='string'?v.text:'';}catch{return '';}}
  return [...text.trim()].slice(0,500).join('');
}
function receive(s,msg){
  if(active!==s||!s.connected||Number(msg?.msg_type_)!==0)return;
  const sender=String(msg.from_id_??'');
  if(sender===s.account.id||sender===s.nimId)return;
  // Don't trust nicknames or client-supplied metadata as proof of identity.
  if(sender!==s.peer){s.unmatched++;return;}
  const id=String(msg.client_msg_id_||'');
  const time=Number(msg.timetag_);
  if(!id||id.length>100||s.seen.has(id)||!Number.isFinite(time)||time<s.started-2000||time>Date.now()+60000)return;
  const text=rawText(msg.msg_body_)||rawText(msg.msg_attach_);
  if(!text)return;
  if(s.events.length>=12){s.overflow=true;return;}
  s.seen.add(id);if(s.seen.size>512)s.seen.delete(s.seen.values().next().value);
  s.events.push({id,text,time});
}
function safeSdkError(ev){
  const message=String(ev?.message||'');
  // Only return whitelisted stages and numeric SDK codes, never raw credentials or text.
  for(const [pattern,prefix] of [
    [/^chatroom enter failed code=(\d{1,6})$/,'SDK_ENTER_'],
    [/^IM login failed code=(\d{1,6})$/,'SDK_LOGIN_'],
    [/^room ticket failed code=(\d{1,6})$/,'SDK_TICKET_'],
    [/^ticket process exited code=(\d{1,6})$/,'SDK_TICKET_EXIT_']
  ]){const m=message.match(pattern);if(m)return prefix+m[1];}
  const known={'chatroom enter timed out':'SDK_ENTER_TIMEOUT','room ticket timed out':'SDK_TICKET_TIMEOUT','chatroom enter rejected locally':'SDK_ENTER_LOCAL_REJECT','send rejected locally':'SDK_SEND_LOCAL_REJECT','NIM chatroom init failed':'SDK_ROOM_INIT_FAILED','IM client init failed':'SDK_IM_INIT_FAILED','not connected':'SDK_NOT_CONNECTED'};
  return known[message]||(ev?.op==='send'?'SDK_SEND_EXCEPTION':'SDK_CONNECT_EXCEPTION');
}
function command(s,op,args={},timeout=20000){
  if(active!==s||!s.proc||!s.proc.stdin.writable)return Promise.reject(fail('TRANSPORT_CLOSED',503));
  const rid=randomUUID();
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{s.waiters.delete(rid);reject(fail('TRANSPORT_TIMEOUT',504));},timeout);
    s.waiters.set(rid,{resolve,reject,timer});
    s.proc.stdin.write(JSON.stringify({op,rid,...args})+'\n',error=>{if(error){clearTimeout(timer);s.waiters.delete(rid);reject(fail('TRANSPORT_WRITE_FAILED',503));}});
  });
}
async function start(p){
  if(active)throw fail('ROOM_BETA_BUSY',409);
  if(!valid(p.owner,/^[a-f0-9]{64}$/)||!valid(p.room,/^[A-Za-z0-9_-]{1,100}$/)||!valid(p.chatRoom,/^[0-9]{1,16}$/)||!valid(p.peer,/^[0-9]{1,20}$/)||!valid(p.account?.id,/^[0-9]{1,20}$/)||p.peer===p.account.id||typeof p.nim?.id!=='string'||p.nim.id.length>200||typeof p.nim?.token!=='string'||p.nim.token.length>2000)throw fail('INVALID_SESSION');
  const s={owner:p.owner,room:p.room,peer:p.peer,account:p.account,nimId:p.nim.id,id:randomUUID(),started:Date.now(),last:Date.now(),events:[],seen:new Set(),waiters:new Map(),connected:false,unmatched:0,overflow:false,busy:false};
  active=s;
  try{
    // Child receives only IM-scoped data over stdin, never the gateway secret.
    const env={PATH:process.env.PATH||'/usr/local/bin:/usr/bin:/bin',HOME:'/tmp',TMPDIR:'/tmp',LANG:'C.UTF-8'};
    const proc=spawn(process.execPath,[sidecar],{stdio:['pipe','pipe','ignore'],env});s.proc=proc;
    const ready=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(fail('SDK_START_TIMEOUT',503)),10000);
      proc.once('error',()=>{clearTimeout(timer);reject(fail('SDK_START_FAILED',503));});
      proc.once('exit',()=>{clearTimeout(timer);reject(fail('SDK_EXIT',503));cleanup(s);});
      createInterface({input:proc.stdout}).on('line',line=>{
        let ev;try{ev=JSON.parse(line);}catch{return;}
        if(ev.ev==='ready'){clearTimeout(timer);resolve();return;}
        if(ev.ev==='fatal'){clearTimeout(timer);reject(fail('SDK_UNAVAILABLE',503));return;}
        if(ev.ev==='message'){receive(s,ev.msg);return;}
        if(ev.ev==='exit'||(ev.ev==='link'&&Number(ev.condition)===2)){const reason=ev.ev==='exit'&&Number.isInteger(ev.reason)&&ev.reason>=0&&ev.reason<1000000?'SDK_ROOM_EXIT_'+ev.reason:'SDK_LINK_LOST';cleanup(s,reason);return;}
        const pending=s.waiters.get(ev.rid);if(!pending)return;
        s.waiters.delete(ev.rid);clearTimeout(pending.timer);
        if(ev.ev==='error')pending.reject(fail(safeSdkError(ev),502));
        else pending.resolve(ev);
      });
    });
    await ready;
    const connected=await command(s,'connect',{chatRoomId:p.chatRoom,accId:p.nim.id,token:p.nim.token,profile:{nick:String(p.account.nickname||'').slice(0,100),avatar:typeof p.account.avatar==='string'?p.account.avatar.slice(0,2048):''}},35000);
    if(connected.ev!=='connected'||active!==s)throw fail('ROOM_NOT_CONNECTED',502);
    s.connected=true;s.started=Date.now();s.last=Date.now();
    return {session:s.id,connected:true,revision:'room-chat-diagnostics-v3'};
  }catch(e){cleanup(s);throw e;}
}
function lookup(p){
  const s=active;
  if(!s||p.owner!==s.owner||p.session!==s.id)throw fail('SESSION_EXPIRED',409);
  if(p.action!=='stop'&&p.room!==s.room){cleanup(s);throw fail('ROOM_CHANGED',409);}
  if(!s.connected||Date.now()-s.last>ttl){cleanup(s);throw fail('SESSION_EXPIRED',409);}
  s.last=Date.now();return s;
}
// The NetEase music app consumes serverExt to render the actual sender and bubble.
// The IM send callback by itself only acknowledges SDK acceptance.
function buildRoomText(s,text,id){
  const account=s.account,userId=Number(account.id);
  if(!Number.isSafeInteger(userId)||userId<=0||!account.nickname||!/^https?:\/\//i.test(account.avatar||''))throw fail('CHAR_PROFILE_INCOMPLETE',502);
  const serverExt={userId,nickname:String(account.nickname).slice(0,200),avatarUrl:String(account.avatar).slice(0,2048),msgId:parseInt(id.replace(/-/g,'').slice(0,12),16)%90000000000+10000000000};
  if(Number.isInteger(account.gender)&&account.gender>=0&&account.gender<=2)serverExt.gender=account.gender;
  const ext={serverExt,appName:'music',clientExt:{bizType:'listenTogether',ltType:'FRIEND',roomId:s.room,clientMsgId:id}};
  return {msg_type_:0,msg_attach_:text.trim(),msg_body_:'',client_msg_id_:id,sub_type_:0,msg_setting_:{ext_:JSON.stringify(ext),history_save_:true,route_enabled_:true}};
}
async function handle(p){
  if(p.action==='health')return {configured:true};
  if(p.action==='start')return start(p);
  if(!['poll','reply','stop'].includes(p.action))throw fail('INVALID_ACTION');
  const s=lookup(p);
  if(p.action==='stop'){cleanup(s);return {stopped:true};}
  if(p.action==='poll')return {event:s.events[0]||null,unmatched:s.unmatched,overflow:s.overflow};
  if(s.busy)throw fail('REPLY_BUSY',409);
  if(!s.events[0]||s.events[0].id!==p.event||typeof p.text!=='string'||!p.text.trim()||[...p.text].length>300)throw fail('INVALID_REPLY');
  s.busy=true;
  // Claim once before sending: ambiguous delivery is not automatically retried.
  s.events.shift();
  try{
    const id=randomUUID(),msg=buildRoomText(s,p.text,id);
    const result=await command(s,'send',{msg});
    if(result.ev!=='sent'||Number(result.code)!==200)throw fail(Number.isInteger(result.code)&&result.code>=0&&result.code<1000000?'SDK_SEND_'+result.code:'DELIVERY_UNCONFIRMED',502);
    return {accepted:true,clientMessageId:id,event:p.event};
  }catch(e){cleanup(s);throw e;}
  finally{s.busy=false;}
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
  const reply=(status,body)=>{res.writeHead(status);res.end(JSON.stringify(body));};
  if(req.method==='GET'&&req.url==='/health'&&authorized(req.headers.authorization))return reply(200,{ok:true});
  if(req.method!=='POST'||req.url!=='/room-chat')return reply(404,{ok:false,error:'NOT_FOUND'});
  if(!authorized(req.headers.authorization))return reply(403,{ok:false,error:'FORBIDDEN'});
  try{
    let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>16000)throw fail('BODY_TOO_LARGE',413);}
    let p;try{p=JSON.parse(raw);}catch{throw fail('INVALID_JSON');}
    const result=await handle(p);return reply(200,{ok:true,...result});
  }catch(e){return reply(e.status||500,{ok:false,error:e.status?e.message:'INTERNAL_ERROR'});}
});
setInterval(()=>{if(active&&Date.now()-active.last>ttl)cleanup(active);},15000).unref();
server.listen(Number(process.env.PORT||8080),'0.0.0.0');
