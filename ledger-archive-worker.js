self.onmessage=async ({data:{action,value}})=>{
  try{
    let result;
    if(action==='read')result=JSON.parse(await value.text());
    else{
      const json=JSON.stringify(value,null,action==='writeText'?0:2);
      result=action==='writeText'?json:new Blob([json],{type:'application/json'});
    }
    self.postMessage({result});
  }catch{
    self.postMessage({error:action==='read'?'无法读取备份 JSON。':'无法生成备份文件。'});
  }
};
