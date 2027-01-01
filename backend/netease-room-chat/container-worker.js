import { DurableObject } from "cloudflare:workers";
const authorized=(request,env)=>typeof env.NT_ROOM_BRIDGE_SECRET==='string'&&env.NT_ROOM_BRIDGE_SECRET.length>=32&&request.headers.get('Authorization')==='Bearer '+env.NT_ROOM_BRIDGE_SECRET;
export class RoomBridge extends DurableObject {
  starting;
  async fetch(request){
    if(!authorized(request,this.env))return new Response('Forbidden',{status:403});
    this.starting??=this.ensureStarted().finally(()=>{this.starting=undefined;});
    try{await this.starting;}catch{return Response.json({ok:false,error:'CONTAINER_UNAVAILABLE'},{status:503});}
    const forwarded=new Request('http://container/room-chat',request);forwarded.headers.delete('host');
    return this.ctx.container.getTcpPort(8080).fetch(forwarded);
  }
  async ensureStarted(){
    const container=this.ctx.container;
    if(!container.running)container.start({image:container.images.base,instance:'lite',enableInternet:true,env:{NT_ROOM_BRIDGE_SECRET:this.env.NT_ROOM_BRIDGE_SECRET}});
    await container.setInactivityTimeout(240000);
    const port=container.getTcpPort(8080);
    for(let i=0;i<100;i++){
      try{const response=await port.fetch('http://container/health',{headers:{Authorization:'Bearer '+this.env.NT_ROOM_BRIDGE_SECRET},signal:AbortSignal.timeout(1000)});await response.body?.cancel();if(response.ok)return;}catch{}
      await scheduler.wait(200);
    }
    throw Error('Container did not become ready');
  }
}
export default {async fetch(request,env){
  if(request.method!=='POST'||new URL(request.url).pathname!=='/room-chat')return new Response('Not found',{status:404});
  if(!authorized(request,env))return new Response('Forbidden',{status:403});
  return env.ROOM_BRIDGE.getByName('closed-beta-single-session').fetch(request);
}};
