self.onmessage=async ({data:{action,value}})=>{
  try{
    const result=action==='read'
      ?JSON.parse(await value.text())
      :new Blob([JSON.stringify(value,null,2)],{type:'application/json'});
    self.postMessage({result});
  }catch{
    self.postMessage({error:action==='read'?'无法读取备份 JSON。':'无法生成备份文件。'});
  }
};
