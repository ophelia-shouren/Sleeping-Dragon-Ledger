const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const to64=bytes=>btoa(String.fromCharCode(...bytes));
const from64=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
const allowedOrigins=new Set(['https://ophelia-shouren.github.io','https://appassets.androidplatform.net']);

// NetEase Listen Together beta. No audio URLs, downloads, or account credentials are stored.
// Protocol interoperability based on Vael-KY/netease-music-mcp (MIT); fixed upstream routes only.
const ntEnc=new TextEncoder();
const ntHex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const ntTools=[
  {name:'netease_account',description:'查看已授权的 Char 网易云账号（昵称和用户 ID）。',inputSchema:{type:'object',properties:{}}},
  {name:'search_song',description:'搜歌并返回歌曲 ID、名称、歌手、专辑与时长；不请求音频。',inputSchema:{type:'object',properties:{query:{type:'string'},limit:{type:'integer',minimum:1,maximum:15}},required:['query']}},
  {name:'together_accept',description:'接受用户指定的新鲜一起听邀请。邀请方是用户的网易云数字 ID；可选明确房间 ID。',inputSchema:{type:'object',properties:{inviter_id:{type:'string'},room_id:{type:'string'}},required:['inviter_id']}},
  {name:'together_status',description:'查看当前一起听房间、播放曲目、进度和歌单 ID。',inputSchema:{type:'object',properties:{}}},
  {name:'together_control',description:'暂停、继续、下一首，或切换到房间歌单内的歌曲。confirmed 表示读回确认。',inputSchema:{type:'object',properties:{action:{type:'string',enum:['pause','resume','next','goto']},song_id:{type:'string'}},required:['action']}},
  {name:'together_queue_next',description:'把指定歌曲插到当前播放曲目之后；保留其余共享歌单。',inputSchema:{type:'object',properties:{song_id:{type:'string'}},required:['song_id']}},
  {name:'together_leave',description:'离开当前一起听房间。',inputSchema:{type:'object',properties:{}}}
];
function ntCredential(req){
  const encoded=req.headers.get('X-Ledger-Netease-Credential')||'';
  if(!encoded||encoded.length>6500||!/^[A-Za-z0-9+/=]+$/.test(encoded))throw fail('请在内测中填写 Char 的网易云账号授权。',401);
  let data;try{data=JSON.parse(new TextDecoder().decode(from64(encoded)));}catch{throw fail('网易云授权格式不正确。',400);}
  const music=String(data?.music||''),csrf=String(data?.csrf||''),device=String(data?.device||'');
  if(!/^[A-Za-z0-9%_+./=-]{16,3000}$/.test(music)||!/^[A-Za-z0-9_-]{8,128}$/.test(csrf)||!/^[a-f0-9]{32,64}$/i.test(device))throw fail('网易云账号授权格式不正确。');
  return {music,csrf,device};
}
const ntText=(value,max=200)=>String(value??'').slice(0,max);
function ntId(value,label='数字 ID'){
  const id=String(value??'');
  if(!/^[0-9]{1,20}$/.test(id))throw fail('请填写有效的'+label+'。');
  return id;
}
function ntRoomId(value){
  const id=String(value??'');if(!/^[A-Za-z0-9_-]{1,100}$/.test(id))throw fail('房间 ID 无效。');return id;
}
async function ntCbc(input,key,iv){
  const imported=await crypto.subtle.importKey('raw',ntEnc.encode(key),'AES-CBC',false,['encrypt']);
  return new Uint8Array(await crypto.subtle.encrypt({name:'AES-CBC',iv},imported,input));
}
async function ntWeapi(payload){
  const alphabet='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const secret=Array.from(crypto.getRandomValues(new Uint8Array(16)),i=>alphabet[i%alphabet.length]).join('');
  const iv=ntEnc.encode('0102030405060708'),first=to64(await ntCbc(ntEnc.encode(JSON.stringify(payload)),'0CoJUm6Qyw8W8jud',iv));
  const params=to64(await ntCbc(ntEnc.encode(first),secret,iv));
  const modulus=BigInt('0x00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7');
  let e=65537n,b=BigInt('0x'+ntHex(ntEnc.encode(secret).reverse())),n=1n;
  while(e){if(e&1n)n=n*b%modulus;b=b*b%modulus;e>>=1n;}
  return {params,encSecKey:n.toString(16).padStart(256,'0')};
}
async function ntEapi(path,payload){
  const text=JSON.stringify(payload),digest=ntHex(await crypto.subtle.digest('MD5',ntEnc.encode('nobody'+path+'use'+text+'md5forencrypt')));
  const raw=ntEnc.encode(path+'-36cd479b6b5-'+text+'-36cd479b6b5-'+digest),pad=16-raw.length%16;
  const data=new Uint8Array(raw.length+pad);data.set(raw);data.fill(pad,raw.length);
  const key=await crypto.subtle.importKey('raw',ntEnc.encode('e82ckenh8dichen8'),'AES-CBC',false,['encrypt']);
  const blocks=await Promise.all(Array.from({length:data.length/16},(_,i)=>crypto.subtle.encrypt({name:'AES-CBC',iv:new Uint8Array(16)},key,data.slice(i*16,i*16+16))));
  return {params:blocks.map(b=>ntHex(b.slice(0,16))).join('').toUpperCase()};
}
async function ntFetch(credential,mode,path,payload={}){
  // Only the fixed call sites below choose paths; never accept a URL from user or model.
  let url,body,headers;
  const cookie='MUSIC_U='+credential.music+'; __csrf='+credential.csrf;
  if(mode==='weapi'){
    url='https://music.163.com/weapi'+path+'?csrf_token='+encodeURIComponent(credential.csrf);
    body=await ntWeapi({...payload,csrf_token:credential.csrf});
    headers={'Cookie':cookie,'Referer':'https://music.163.com/','Origin':'https://music.163.com','User-Agent':'Mozilla/5.0','Content-Type':'application/x-www-form-urlencoded'};
  }else if(mode==='eapi'){
    const now=Date.now(),header={osver:'16.2',deviceId:credential.device.toUpperCase(),os:'ios',appver:'9.0.90',versioncode:'140',mobilename:'',buildver:String(now).slice(0,10),resolution:'1920x1080',__csrf:credential.csrf,channel:'netease',requestId:now+'_'+String(crypto.getRandomValues(new Uint16Array(1))[0]%1000).padStart(4,'0'),MUSIC_U:credential.music};
    url='https://interface.music.163.com/eapi/'+path.slice('/api/'.length);
    body=await ntEapi(path,{...payload,header,e_r:false});
    headers={Cookie:Object.entries(header).map(([k,v])=>k+'='+encodeURIComponent(v)).join('; '),'User-Agent':'NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)','Content-Type':'application/x-www-form-urlencoded'};
  }else{
    url='https://music.163.com'+path+'?'+new URLSearchParams(payload).toString();
    headers={Cookie:cookie,Referer:'https://music.163.com/','User-Agent':'Mozilla/5.0'};
  }
  let response;
  try{response=await fetch(url,{method:body?'POST':'GET',headers,body:body?new URLSearchParams(body):undefined,redirect:'error',signal:AbortSignal.timeout(12000)});}catch{throw fail('网易云连接失败或超时。',502);}
  if(response.status===401)throw Object.assign(fail('网易云账号授权已失效，请重新登录。',401),{kind:'netease_auth_expired'});
  if(!response.ok)throw fail('网易云返回 HTTP '+response.status+'。',502);
  const data=await response.json().catch(()=>null);
  if([301,401].includes(Number(data?.code)))throw Object.assign(fail('网易云账号授权已失效，请重新登录。',401),{kind:'netease_auth_expired'});
  if(!data||Number(data.code)!==200)throw fail('网易云拒绝操作（代码 '+ntText(data?.code||'未知',12)+'），请核对登录、房间状态或接口兼容性。',502);
  return data;
}
async function ntAccount(c,roomProfile=false){
  const r=await ntFetch(c,'weapi','/nuser/account/get'),id=r.account?.id??r.profile?.userId;
  if(!id)throw Object.assign(fail('Char 的网易云授权已失效，请重新填写。',401),{kind:'netease_auth_expired'});
  const account={id:ntId(id),nickname:ntText(r.profile?.nickname)};
  if(roomProfile){
    const avatar=ntText(r.profile?.avatarUrl,2048),gender=r.profile?.gender;
    if(/^https?:\/\//i.test(avatar))account.avatar=avatar;
    if(Number.isInteger(gender)&&gender>=0&&gender<=2)account.gender=gender;
  }
  return account;
}
async function ntRoom(c){
  const r=await ntFetch(c,'weapi','/listen/together/status/get'),d=r.data||{},info=d.roomInfo||r.roomInfo||{};
  if(d.inRoom!==true&&r.inRoom!==true)return null;
  return ntRoomId(info.roomId||d.roomId);
}
async function ntSync(c,room){
  const r=await ntFetch(c,'eapi','/api/listen/together/sync/playlist/get',{roomId:room}),d=r.data||{},cmd=d.playCommand||{},p=d.playlist||{};
  const ids=v=>Array.isArray(v)?v.filter(i=>/^[0-9]{1,20}$/.test(String(i))).map(String):[];
  return {song_id:/^[0-9]{1,20}$/.test(String(cmd.targetSongId))?String(cmd.targetSongId):null,status:['PLAY','PAUSE'].includes(String(cmd.playStatus).toUpperCase())?String(cmd.playStatus).toUpperCase():'UNKNOWN',progress_ms:Math.max(0,Math.min(86400000,Number(cmd.progress)||0)),display:ids(p.displayList?.result),random:ids(p.randomList?.result),versions:Array.isArray(p.version)?p.version:[],serverSeq:cmd.serverSeq};
}
const ntSong=s=>({id:String(s.id),name:ntText(s.name),artist:(s.ar||s.artists||[]).map(a=>ntText(a.name,80)).join(' / ').slice(0,300),album:ntText((s.al||s.album)?.name),duration_ms:Number(s.dt||s.duration)||0});
async function ntSongDetail(c,id){
  if(!id)return null;
  const r=await ntFetch(c,'plain','/api/v3/song/detail',{c:JSON.stringify([{id:ntId(id)}])});
  return r.songs?.[0]?ntSong(r.songs[0]):{id};
}
async function ntStatus(c,heartbeat=false){
  const room=await ntRoom(c);if(!room)return {in_room:false};
  const s=await ntSync(c,room);
  if(heartbeat&&s.song_id&&s.status!=='UNKNOWN')await ntFetch(c,'eapi','/api/listen/together/heartbeat',{roomId:room,songId:s.song_id,playStatus:s.status==='PLAY',progress:s.progress_ms});
  return {in_room:true,room_id:room,song:heartbeat?(s.song_id?{id:s.song_id}:null):await ntSongDetail(c,s.song_id).catch(()=>({id:s.song_id})),play_status:s.status,progress_ms:s.progress_ms,queue:s.display.slice(0,100),queue_count:s.display.length,heartbeat:!!heartbeat};
}
function ntFindInvite(result,inviter){
  const now=Date.now(),messages=[];
  function visit(node,depth=0){if(depth>6||!node||typeof node!=='object')return;if(Array.isArray(node)){for(const value of node.slice(0,100))visit(value,depth+1);return;}if(Object.hasOwn(node,'msg')&&Object.hasOwn(node,'time'))messages.push(node);for(const key of ['data','msgs','messages'])if(node[key])visit(node[key],depth+1);}
  visit(result);messages.sort((a,b)=>Number(b.time)-Number(a.time));
  function native(node,depth=0){if(depth>6||!node||typeof node!=='object')return '';for(const [k,v] of Object.entries(node)){if(k.toLowerCase()==='nativeurl'&&typeof v==='string')return v;const found=native(v,depth+1);if(found)return found;}return '';}
  for(const m of messages){
    if(m.type!=null&&String(m.type)!=='23')continue;
    let time=Number(m.time);if(time<1e10)time*=1000;
    if(!Number.isFinite(time)||time<now-300000||time>now+30000)continue;
    let url;try{url=native(typeof m.msg==='string'?JSON.parse(m.msg):m.msg);for(let i=0;i<3;i++){const decoded=decodeURIComponent(url);if(decoded===url)break;url=decoded;}}catch{continue;}
    if(!/listenTogether/i.test(url))continue;
    const room=/[?&]roomId=([^&#]+)/i.exec(url)?.[1],from=/[?&]inviterId=([^&#]+)/i.exec(url)?.[1];
    if(room&&(!from||from===inviter))return ntRoomId(room);
  }
  throw fail('未找到指定账号近五分钟内的一起听邀请，请重新在网易云 App 邀请 Char 账号。',404);
}
async function ntCall(c,name,a){
  if(name==='netease_account')return ntAccount(c);
  if(name==='search_song'){
    const query=typeof a.query==='string'?a.query.trim():'';
    if(!query||query.length>100)throw fail('请输入 1 至 100 字的歌曲关键词。');
    const limit=Math.max(1,Math.min(15,Math.trunc(Number(a.limit)||8)));
    const r=await ntFetch(c,'plain','/api/search/get',{s:query,type:'1',limit:String(limit),offset:'0'});
    return {songs:(r.result?.songs||[]).slice(0,limit).map(ntSong)};
  }
  if(name==='together_status')return ntStatus(c);
  if(name==='together_accept'){
    const inviter=ntId(a.inviter_id,'网易云邀请方 ID'),account=await ntAccount(c);
    if(account.id===inviter)throw fail('一起听必须使用不同的网易云账号。');
    if(await ntRoom(c))throw fail('Char 已在房间中，请先检查房间状态。');
    const room=a.room_id?ntRoomId(a.room_id):ntFindInvite(await ntFetch(c,'weapi','/msg/private/history',{userId:inviter,limit:8,time:0,total:'true'}),inviter);
    await ntFetch(c,'eapi','/api/listen/together/play/invitation/accept',{refer:'inbox_invite',roomId:room,inviterId:inviter});
    const actual=await ntRoom(c);
    return {accepted:true,confirmed:actual===room,room_id:actual||room};
  }
  const room=await ntRoom(c);
  if(!room)throw fail('Char 尚未进入一起听房间。');
  if(name==='together_leave'){
    await ntFetch(c,'eapi','/api/listen/together/end/v2',{roomId:room});
    return {accepted:true,confirmed:(await ntRoom(c))!==room};
  }
  const s=await ntSync(c,room);
  if(!s.song_id||s.status==='UNKNOWN')throw fail('当前房间播放状态尚未就绪。');
  if(name==='together_control'){
    const action=String(a.action||'');let target=s.song_id,command,status,progress=s.progress_ms;
    if(action==='pause'||action==='resume'){command=action==='pause'?'PAUSE':'PLAY';status=command;}
    else if(action==='next'||action==='goto'){
      const index=s.display.indexOf(s.song_id);
      if(index<0||!s.display.length)throw fail('当前曲目不在共享歌单中。');
      target=action==='next'?s.display[(index+1)%s.display.length]:ntId(a.song_id,'歌曲 ID');
      if(!s.display.includes(target))throw fail('该曲目不在房间共享歌单中。');
      command='GOTO';status='PLAY';progress=0;
    }else throw fail('不支持此播放操作。');
    const commandInfo=JSON.stringify({commandType:command,progress,playStatus:status,formerSongId:s.song_id,targetSongId:target,clientSeq:Date.now()%2000000000});
    await ntFetch(c,'eapi','/api/listen/together/play/command/report',{roomId:room,commandInfo});
    const verified=await ntSync(c,room).catch(()=>null);
    return {accepted:true,confirmed:!!verified&&verified.song_id===target&&verified.status===status,song_id:target,command};
  }
  if(name==='together_queue_next'){
    const target=ntId(a.song_id,'歌曲 ID'),account=await ntAccount(c);
    if(target===s.song_id||!s.display.includes(s.song_id)||s.display.length>300||s.random.length>300)throw fail('无法安全修改该歌单。');
    const display=s.display.filter(id=>id!==target);display.splice(display.indexOf(s.song_id)+1,0,target);
    const latest=s.versions.find(v=>String(v.userId)===account.id),version=Math.max(0,Number(latest?.version)||0)+1;
    const playlistParam=JSON.stringify({commandType:'REPLACE',version:[{userId:account.id,version}],anchorSongId:'',anchorPosition:-1,randomList:s.random.includes(target)?s.random:[...s.random,target],displayList:display});
    await ntFetch(c,'eapi','/api/listen/together/sync/list/command/report',{roomId:room,playlistParam});
    const verified=await ntSync(c,room).catch(()=>null);
    return {accepted:true,confirmed:!!verified&&verified.display.indexOf(s.song_id)>=0&&verified.display[verified.display.indexOf(s.song_id)+1]===target,song_id:target};
  }
  throw fail('未知网易云工具。',404);
}

// Encode the official login link locally in a version 8-L QR symbol (ISO/IEC 18004).
// No QR image provider receives the login key. Byte mode, fixed mask 0, 2 RS blocks.
function ntQrMatrix(value){
  const bytes=ntEnc.encode(value),n=49;
  if(bytes.length>192)throw fail('网易云返回的扫码链接过长。',502);
  const bits=[],put=(num,count)=>{for(let i=count-1;i>=0;i--)bits.push((num>>i)&1);};
  put(4,4);put(bytes.length,8);for(const b of bytes)put(b,8);
  put(0,Math.min(4,1552-bits.length));while(bits.length%8)bits.push(0);
  const data=[];for(let i=0;i<bits.length;i+=8)data.push(bits.slice(i,i+8).reduce((v,b)=>(v<<1)|b,0));
  for(let i=0;data.length<194;i++)data.push(i%2?17:236);
  const mul=(a,b)=>{let r=0;while(b){if(b&1)r^=a;a=(a<<1)^((a&128)?285:0);b>>=1;}return r;};
  let poly=[1],root=1;for(let i=0;i<24;i++){const p=new Array(poly.length+1).fill(0);for(let j=0;j<poly.length;j++){p[j]^=poly[j];p[j+1]^=mul(poly[j],root);}poly=p;root=mul(root,2);}
  const blocks=[data.slice(0,97),data.slice(97)],ecc=blocks.map(block=>{const work=[...block,...new Array(24).fill(0)];for(let i=0;i<97;i++){const a=work[i];for(let j=0;j<poly.length;j++)work[i+j]^=mul(a,poly[j]);}return work.slice(97);});
  const code=[];for(let i=0;i<97;i++)for(const b of blocks)code.push(b[i]);for(let i=0;i<24;i++)for(const b of ecc)code.push(b[i]);
  const modules=Array.from({length:n},()=>Array(n).fill(null));
  const set=(x,y,v)=>{if(x>=0&&y>=0&&x<n&&y<n)modules[y][x]=v?1:0;};
  for(const [cx,cy] of [[3,3],[n-4,3],[3,n-4]])for(let dy=-4;dy<=4;dy++)for(let dx=-4;dx<=4;dx++){const d=Math.max(Math.abs(dx),Math.abs(dy));set(cx+dx,cy+dy,d!==2&&d!==4);}
  for(let i=8;i<n-8;i++){set(i,6,i%2===0);set(6,i,i%2===0);}
  for(const x of [6,24,42])for(const y of [6,24,42]){if((x===6&&y===6)||(x===42&&y===6)||(x===6&&y===42))continue;for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)set(x+dx,y+dy,Math.max(Math.abs(dx),Math.abs(dy))!==1);}
  let version=8;for(let i=0;i<12;i++)version=(version<<1)^((version>>11)*0x1f25);version|=8<<12;
  for(let i=0;i<18;i++){const a=n-11+i%3,b=Math.floor(i/3),v=(version>>i)&1;set(a,b,v);set(b,a,v);}
  const fmt=0x77c4;
  for(let i=0;i<6;i++)set(8,i,(fmt>>i)&1);set(8,7,(fmt>>6)&1);set(8,8,(fmt>>7)&1);set(7,8,(fmt>>8)&1);for(let i=9;i<15;i++)set(14-i,8,(fmt>>i)&1);
  for(let i=0;i<8;i++)set(n-1-i,8,(fmt>>i)&1);for(let i=8;i<15;i++)set(8,n-15+i,(fmt>>i)&1);set(8,n-8,1);
  let p=0,up=true;for(let right=n-1;right>=1;right-=2){if(right===6)right--;for(let i=0;i<n;i++){const y=up?n-1-i:i;for(let j=0;j<2;j++){const x=right-j;if(modules[y][x]!==null)continue;const bit=p<code.length*8?(code[p>>3]>>(7-(p&7)))&1:0;set(x,y,bit^((x+y)%2===0?1:0));p++;}}up=!up;}
  if(p!==1936)throw fail('二维码编码异常。',500);
  return modules.map(row=>row.join(''));
}
const ntQrCookieNames=new Set(['MUSIC_U','__csrf','MUSIC_A','NMTID','_ntes_nuid','_ntes_nnid']);
function ntQrCookies(response,data,previous={}){
  const result={...previous};let values=[];
  try{values=response.headers.getSetCookie?.()||response.headers.getAll?.('Set-Cookie')||[];}catch{}
  if(!values.length){const v=response.headers.get('Set-Cookie');if(v)values=[v];}
  if(typeof data?.cookie==='string')values.push(data.cookie);
  if(typeof data?.data?.cookie==='string')values.push(data.data.cookie);
  for(const item of values)for(const m of String(item).matchAll(/(?:^|[;,]\s*)(MUSIC_U|__csrf|MUSIC_A|NMTID|_ntes_nuid|_ntes_nnid)=([^;,\s]*)/g)){
    if(ntQrCookieNames.has(m[1])&&/^[A-Za-z0-9%_+./=-]{1,3000}$/.test(m[2]))result[m[1]]=m[2];
  }
  return result;
}
async function ntQrUpstream(action,payload,cookies){
  const path=action==='start'?'/weapi/login/qrcode/unikey':'/weapi/login/qrcode/client/login';
  const csrf=cookies.__csrf||'',body=await ntWeapi({...payload,csrf_token:csrf});
  const cookie=Object.entries(cookies).filter(([k,v])=>ntQrCookieNames.has(k)&&/^[A-Za-z0-9%_+./=-]{1,3000}$/.test(v)).map(([k,v])=>k+'='+v).join('; ');
  let r;try{r=await fetch('https://music.163.com'+path+'?csrf_token='+encodeURIComponent(csrf),{method:'POST',body:new URLSearchParams(body),headers:{Cookie:cookie,Referer:'https://music.163.com/',Origin:'https://music.163.com','User-Agent':'Mozilla/5.0','Content-Type':'application/x-www-form-urlencoded'},redirect:'error',signal:AbortSignal.timeout(12000)});}catch{throw fail('网易云扫码接口连接失败或超时。',502);}
  if(!r.ok)throw fail('网易云扫码接口返回 HTTP '+r.status+'。',502);
  const data=await r.json().catch(()=>null);
  if(!data)throw fail('网易云扫码接口返回格式异常。',502);
  return {data,cookies:ntQrCookies(r,data,cookies)};
}
async function ntQrSign(part,token){
  const key=await crypto.subtle.importKey('raw',ntEnc.encode(token),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return ntHex(await crypto.subtle.sign('HMAC',key,ntEnc.encode('netease-qr-v1:'+part)));
}
async function ntQrTicket(data,token){
  const part=to64(ntEnc.encode(JSON.stringify(data)));
  return part+'.'+await ntQrSign(part,token);
}
async function ntQrOpen(ticket,token){
  if(typeof ticket!=='string'||ticket.length>14000||!/^[A-Za-z0-9+/=]+\.[a-f0-9]{64}$/.test(ticket))throw fail('扫码会话无效，请重新生成二维码。');
  const [part,signature]=ticket.split('.'),expected=await ntQrSign(part,token);
  let mismatch=0;for(let i=0;i<64;i++)mismatch|=expected.charCodeAt(i)^signature.charCodeAt(i);
  if(mismatch)throw fail('扫码会话无效，请重新生成二维码。',403);
  let obj;try{obj=JSON.parse(new TextDecoder().decode(from64(part)));}catch{throw fail('扫码会话无效。');}
  if(!obj||!/^[A-Za-z0-9_-]{8,150}$/.test(obj.key)||!/^[a-f0-9]{32}$/.test(obj.device)||!Number.isFinite(obj.expires)||obj.expires>Date.now()+180000||!obj.cookies||typeof obj.cookies!=='object')throw fail('扫码会话不兼容。');
  if(Date.now()>=obj.expires)return null;
  return obj;
}

// Surface only an explicit verification URL issued by NetEase itself.
// Do not open redirects server-side, solve challenges, or retry them automatically.
const ntOfficialAuthHosts=new Set(['qa-yyy.igame.163.com','music.163.com','reg.163.com','passport.163.com','id.163.com']);
function ntQrVerificationUrl(data){
  const raw=data?.redirectUrl??data?.data?.redirectUrl??data?.redirect_url??data?.data?.redirect_url;
  if(typeof raw!=='string'||raw.length>4096||/[\u0000-\u001f\u007f]/.test(raw))return '';
  try{
    const url=new URL(raw);
    if(url.protocol!=='https:'||!ntOfficialAuthHosts.has(url.hostname)||url.username||url.password||url.port)return '';
    return url.href;
  }catch{return '';}
}
function ntQrVerificationResponse(data,extra={}){
  return json({status:'verification_required',code:8821,verification_url:ntQrVerificationUrl(data),...extra});
}

async function ntQr(req,token){
  if(req.method!=='POST'||!req.headers.get('content-type')?.startsWith('application/json'))throw fail('只接受 JSON 扫码请求。',405);
  const raw=await req.text();if(raw.length>16000)throw fail('扫码请求过大。',413);
  let input;try{input=JSON.parse(raw);}catch{throw fail('无效扫码请求。');}
  if(input?.action==='start'){
    const device=crypto.randomUUID().replaceAll('-',''),cookies={_ntes_nuid:device};
    const r=await ntQrUpstream('start',{type:3},cookies),key=r.data.unikey||r.data.data?.unikey;
    if(Number(r.data.code)===8821)return ntQrVerificationResponse(r.data);
    if(Number(r.data.code)!==200||typeof key!=='string'||!/^[A-Za-z0-9_-]{8,150}$/.test(key))throw fail('网易云未返回有效扫码会话（代码 '+ntText(r.data.code||'未知',12)+'）。',502);
    delete r.cookies.MUSIC_U;
    const expires=Date.now()+180000,link='https://music.163.com/login?codekey='+encodeURIComponent(key);
    return json({status:'waiting',expires,ticket:await ntQrTicket({key,device,expires,cookies:r.cookies},token),matrix:ntQrMatrix(link)});
  }
  if(input?.action==='poll'){
    const s=await ntQrOpen(input.ticket,token);if(!s)return json({status:'expired'});
    const r=await ntQrUpstream('poll',{type:3,key:s.key},s.cookies),code=Number(r.data.code);
    if(code===800)return json({status:'expired'});
    if(code===8821){delete r.cookies.MUSIC_U;return ntQrVerificationResponse(r.data,{expires:s.expires,ticket:await ntQrTicket({...s,cookies:r.cookies},token)});}
    if(code===801||code===802){delete r.cookies.MUSIC_U;return json({status:code===801?'waiting':'scanned',ticket:await ntQrTicket({...s,cookies:r.cookies},token)});}
    if(code!==803)throw fail('网易云扫码授权未完成（代码 '+ntText(r.data.code||'未知',12)+'）。',502);
    const music=r.cookies.MUSIC_U||'',csrf=r.cookies.__csrf||'';
    if(!/^[A-Za-z0-9%_+./=-]{16,3000}$/.test(music)||!/^[A-Za-z0-9_-]{8,128}$/.test(csrf))throw fail('网易云已确认扫码，但未返回完整登录凭证；请重新扫码或切换 Cookie 登录。',502);
    const credential={music,csrf,device:s.device},account=await ntAccount(credential);
    return json({status:'authorized',credential:to64(ntEnc.encode(JSON.stringify(credential))),account});
  }
  throw fail('未知扫码操作。');
}

async function ntLedgerIdentity(req,env){
  // Authenticate every call against the existing production Ledger Worker.
  const token=req.headers.get('Authorization')||'';
  if(!/^Bearer [a-f0-9]{64}$/.test(token))throw fail('缺少有效的眠龙在线登录凭证，请先登录。',401);
  if(typeof env?.LEDGER_AUTH?.fetch!=='function')throw fail('网易云服务的眠龙内部账号连接尚未部署，请稍后重试。',503);
  let response;
  try{
    response=await env.LEDGER_AUTH.fetch(new Request('https://sleeping-dragon-ledger.yearnwingwings.workers.dev/ledger-api/me',{method:'GET',headers:{Authorization:token,Origin:'https://ophelia-shouren.github.io'},redirect:'error',signal:AbortSignal.timeout(10000)}));
  }catch{throw fail('眠龙在线账号内部验证连接失败或超时，请重试。',503);}
  if(response.status===401)throw fail('眠龙在线账号登录已失效，请通过上方入口重新登录。',401);
  if(response.status===403)throw fail('眠龙在线账号验证被拒绝（HTTP 403），请重新验证账号。',403);
  if(!response.ok)throw fail('眠龙在线账号内部验证返回 HTTP '+response.status+'，请稍后重试。',502);
  const identity=await response.json().catch(()=>null);
  if(!identity?.me?.id)throw fail('眠龙在线账号验证的返回格式异常，未启动网易云扫码。',502);
  return token;
}
async function ntServiceHealth(env,probe){
  const binding=typeof env?.LEDGER_AUTH?.fetch==='function';
  const result={service:'sleeping-dragon-netease-mcp',revision:'netease-mcp-beta-5-remember-auth',status:'ready',ledger_auth_binding:binding?'configured':'missing'};
  if(probe){
    if(!binding)result.ledger_auth_service='missing';
    else {
      try{
        const response=await env.LEDGER_AUTH.fetch(new Request('https://sleeping-dragon-ledger.yearnwingwings.workers.dev/health',{method:'GET',redirect:'error',signal:AbortSignal.timeout(5000)}));
        const data=response.ok?await response.json().catch(()=>null):null;
        result.ledger_auth_service=data?.service==='sleeping-dragon-ledger'&&data?.status==='ready'?'ready':'unexpected_response';
      }catch{result.ledger_auth_service='unreachable';}
    }
  }
  return json(result);
}

const ntRoomChatCodeHash='58a3c3b46f0d65a0f47172f900e356e00f8ef4b8cd1cb5a7934ebe0bc35dbcb5';
async function ntRoomChatGateway(c,identity,params,env){
  const code=String(params?.code||'');
  if(code.length>80||ntHex(await crypto.subtle.digest('SHA-256',ntEnc.encode(code)))!==ntRoomChatCodeHash)throw fail('房间聊天内测授权无效。',403);
  const action=params?.action;
  if(!['start','poll','reply','stop','health'].includes(action))throw fail('无效房间聊天操作。');
  const target=env.NT_ROOM_BRIDGE_URL,secret=env.NT_ROOM_BRIDGE_SECRET;
  if(typeof target!=='string'||typeof secret!=='string'||secret.length<32)throw fail('房间聊天消息桥尚未部署；目前只能使用控歌功能。',503);
  let url;try{url=new URL(target);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error();}catch{throw fail('消息桥配置无效。',503);}
  const call=async data=>{
    let response;try{response=await fetch(new URL('/room-chat',url),{method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(60000)});}catch{throw fail('房间聊天消息桥暂不可用。',502);}
    const result=await response.json().catch(()=>null);
    if(!response.ok||!result||result.ok!==true)throw fail('消息桥未确认操作（'+(result?.error&&/^[A-Z_0-9]{1,48}$/.test(result.error)?result.error:'HTTP_'+response.status)+'）。',502);
    return result;
  };
  if(action==='health')return call({action});
  const account=await ntAccount(c,action==='start');
  const owner=ntHex(await crypto.subtle.digest('SHA-256',ntEnc.encode(identity+'|'+account.id)));
  if(action==='stop'){
    if(!/^[a-f0-9-]{36}$/.test(String(params.session||'')))throw fail('会话无效。');
    return call({action,owner,session:params.session});
  }
  const status=await ntFetch(c,'weapi','/listen/together/status/get'),data=status.data||{},info=data.roomInfo||status.roomInfo||{};
  if(data.inRoom!==true&&status.inRoom!==true)throw fail('Char 尚未加入一起听房间。');
  const room=ntRoomId(info.roomId||data.roomId);
  if(action==='start'){
    if(!account.nickname||!account.avatar||!Number.isSafeInteger(Number(account.id)))throw fail('网易云未返回完整 Char 昵称或头像，暂不能发送房间消息。',502);
    const peer=ntId(params.inviter,'User 网易云数字 ID');
    if(peer===account.id)throw fail('User 与 Char 必须是两个独立账号。');
    const chatRoom=ntId(info.chatRoomId||data.chatRoomId,'聊天室 ID');
    // Fetch only the official Listen Together IM credential, not audio or general private messages.
    let response;try{response=await fetch('https://interface3.music.163.com/api/middle/im/token/get?bizName=music_listenTogether',{headers:{Cookie:'MUSIC_U='+c.music+'; __csrf='+c.csrf+'; osver=15.5; os=osx; appver=3.1.10.5100; channel=netease; versioncode=140; resolution=1920x1080; buildver='+Math.floor(Date.now()/1000)+'; requestId='+Date.now()+'_0001',Accept:'application/json','User-Agent':'Mozilla/5.0'},redirect:'error',signal:AbortSignal.timeout(12000)});}catch{throw fail('网易云信授权请求失败。',502);}
    const tokenData=await response.json().catch(()=>null),nim=tokenData?.data;
    if(!response.ok||Number(tokenData?.code)!==200||typeof nim?.accId!=='string'||typeof nim?.token!=='string'||nim.accId.length>200||nim.token.length>2000)throw fail('网易云信未返回有效聊天室授权。',502);
    return call({action,owner,room,chatRoom,peer,account,nim:{id:nim.accId,token:nim.token}});
  }
  if(!/^[a-f0-9-]{36}$/.test(String(params.session||'')))throw fail('会话无效。');
  const request={action,owner,room,session:params.session};
  if(action==='reply'){
    if(typeof params.event!=='string'||params.event.length>100||typeof params.text!=='string'||!params.text.trim()||[...params.text].length>300)throw fail('回复参数不符合要求。');
    request.event=params.event;request.text=params.text.trim();
  }
  return call(request);
}

async function ntMcp(req,env){
  const identity=await ntLedgerIdentity(req,env);
  if(req.method!=='POST'||!req.headers.get('content-type')?.startsWith('application/json'))throw fail('只接受 MCP JSON 请求。',405);
  const c=ntCredential(req),raw=await req.text();
  if(raw.length>16000)throw fail('MCP 请求过大。',413);
  let msg;try{msg=JSON.parse(raw);}catch{throw fail('无效 MCP JSON。');}
  if(msg?.jsonrpc!=='2.0'||typeof msg.method!=='string')throw fail('无效 MCP 协议。');
  const id=msg.id,reply=result=>json({jsonrpc:'2.0',id,result});
  if(msg.method==='notifications/initialized')return new Response(null,{status:202});
  try{
    if(msg.method==='initialize'){
      await ntAccount(c);
      return reply({protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'sleeping-dragon-netease-beta',version:'0.1'}});
    }
    if(msg.method==='tools/list')return reply({tools:ntTools});
    if(msg.method==='ledger/heartbeat')return reply(await ntStatus(c,true));
    if(msg.method==='ledger/room_chat')return reply(await ntRoomChatGateway(c,identity,msg.params,env));
    if(msg.method==='tools/call'){
      const name=msg.params?.name,args=msg.params?.arguments??{};
      if(!ntTools.some(t=>t.name===name)||!args||typeof args!=='object'||Array.isArray(args))throw fail('工具或参数无效。');
      const data=await ntCall(c,name,args);
      return reply({content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data});
    }
    return json({jsonrpc:'2.0',id,error:{code:-32601,message:'未知 MCP 方法。'}});
  }catch(error){
    return json({jsonrpc:'2.0',id,error:{code:-32000,message:error.status?error.message:'网易云 MCP 暂时无法完成请求。',...(error.kind==='netease_auth_expired'?{data:{kind:error.kind}}:{})}});
  }
}

export default {async fetch(request,env){
  const url=new URL(request.url),origin=request.headers.get('Origin');
  if(request.method==='GET'&&url.pathname==='/health')return ntServiceHealth(env,url.searchParams.get('check')==='auth');
  if(!['/ledger-api/netease-mcp','/ledger-api/netease-mcp/qr'].includes(url.pathname))return json({error:'Not found'},404);
  if(!allowedOrigins.has(origin))return json({error:'请从眠龙打开网易云内测。'},403);
  const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type, MCP-Protocol-Version, X-Ledger-Netease-Credential','Vary':'Origin','Cache-Control':'no-store'};
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  let result;
  try{result=url.pathname.endsWith('/qr')?await ntQr(request,await ntLedgerIdentity(request,env)):await ntMcp(request,env);}catch(error){result=json({error:error.status?error.message:'网易云 MCP 请求暂时无法完成。'},error.status||500);}
  for(const [key,value] of Object.entries(headers))result.headers.set(key,value);
  return result;
}};
