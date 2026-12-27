import http from 'node:http';
import {pathToFileURL} from 'node:url';
import {createAlarmMapHistory,requestAlarmMap} from './source.mjs';

export function createAlarmMapServer({key=process.env.ALARMMAP_API_KEY||'',origin='https://odesa-live.web.app',request=requestAlarmMap,now=Date.now}={}){
  const provider=createAlarmMapHistory({key,request,now});
  return http.createServer(async(req,res)=>{
    const allowed=req.headers.origin===origin;
    const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Origin','X-Content-Type-Options':'nosniff',...(allowed?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, OPTIONS'}:{})};
    const send=(code,data)=>{res.writeHead(code,headers);res.end(JSON.stringify(data))};
    if(req.method==='GET'&&req.url==='/health'){send(200,{ok:true,service:'odesa-alarmmap-history',configured:Boolean(key),provider:provider.health()});return}
    if(req.method==='OPTIONS'){res.writeHead(allowed?204:403,headers);res.end();return}
    if(!allowed){send(403,{error:'forbidden_origin'});return}
    const url=new URL(req.url,'http://localhost');
    if(req.method!=='GET'||url.pathname!=='/history'){send(404,{error:'not_found'});return}
    const area=url.searchParams.get('area')||'';
    if(url.searchParams.size!==1||!['18','964','104','100','102','105','101','99','103'].includes(area)){send(400,{error:'invalid_area'});return}
    const result=await provider.history(area);
    send(result?.status==='available'?200:503,result||{status:'unavailable',events:[]});
  });
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const server=createAlarmMapServer();
  server.listen(Number(process.env.PORT)||8080,'0.0.0.0');
}
