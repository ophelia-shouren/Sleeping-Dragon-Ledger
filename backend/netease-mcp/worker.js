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
  if(!response.ok)throw fail('网易云返回 HTTP '+response.status+'。',502);
  const data=await response.json().catch(()=>null);
  if(!data||Number(data.code)!==200)throw fail('网易云拒绝操作（代码 '+ntText(data?.code||'未知',12)+'），请核对登录、房间状态或接口兼容性。',502);
  return data;
}
async function ntAccount(c){
  const r=await ntFetch(c,'weapi','/nuser/account/get'),id=r.account?.id??r.profile?.userId;
  if(!id)throw fail('Char 的网易云授权已失效，请重新填写。',401);
  return {id:ntId(id),nickname:ntText(r.profile?.nickname)};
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
async function ntMcp(req,env){
  // The feature code is a UI gate, not authentication. Require an existing Ledger profile and each caller's own NetEase account credential.
  const token=req.headers.get('Authorization')||'';
  if(!/^Bearer [a-f0-9]{64}$/.test(token))throw fail('请先登录眠龙在线聊天。',401);
  // Verify the existing account against the production Ledger backend, without changing it or sharing a database.
  let identity;
  try{
    const response=await fetch('https://sleeping-dragon-ledger.yearnwingwings.workers.dev/ledger-api/me',{headers:{Authorization:token,Origin:'https://ophelia-shouren.github.io'},redirect:'error',signal:AbortSignal.timeout(8000)});
    if(response.ok)identity=await response.json();
  }catch{throw fail('眠龙在线账号验证服务暂不可用。',503);}
  if(!identity?.me?.id)throw fail('请先登录眠龙在线聊天并完成账号资料设置。',401);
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
    if(msg.method==='tools/call'){
      const name=msg.params?.name,args=msg.params?.arguments??{};
      if(!ntTools.some(t=>t.name===name)||!args||typeof args!=='object'||Array.isArray(args))throw fail('工具或参数无效。');
      const data=await ntCall(c,name,args);
      return reply({content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data});
    }
    return json({jsonrpc:'2.0',id,error:{code:-32601,message:'未知 MCP 方法。'}});
  }catch(error){
    return json({jsonrpc:'2.0',id,error:{code:-32000,message:error.status?error.message:'网易云 MCP 暂时无法完成请求。'}});
  }
}

export default {async fetch(request,env){
  const url=new URL(request.url),origin=request.headers.get('Origin');
  if(request.method==='GET'&&url.pathname==='/health')return json({service:'sleeping-dragon-netease-mcp',revision:'netease-mcp-beta-1',status:'ready'});
  if(url.pathname!=='/ledger-api/netease-mcp')return json({error:'Not found'},404);
  if(!allowedOrigins.has(origin))return json({error:'请从眠龙打开网易云内测。'},403);
  const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type, MCP-Protocol-Version, X-Ledger-Netease-Credential','Vary':'Origin','Cache-Control':'no-store'};
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  let result;
  try{result=await ntMcp(request,env);}catch(error){result=json({error:error.status?error.message:'网易云 MCP 请求暂时无法完成。'},error.status||500);}
  for(const [key,value] of Object.entries(headers))result.headers.set(key,value);
  return result;
}};
