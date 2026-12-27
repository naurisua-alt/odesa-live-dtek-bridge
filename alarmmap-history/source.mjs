// AlarmMap history is a secondary statistics source, never a live alert or push signal.
import https from 'node:https';

export function requestAlarmMap(url,{headers={}}={}){
  return new Promise((resolve,reject)=>{
    const req=https.request(url,{method:'GET',headers,timeout:8000},res=>{
      const chunks=[];let size=0;
      res.on('data',chunk=>{size+=chunk.length;if(size>2_000_000){req.destroy(new Error('oversized_response'));return}chunks.push(chunk)});
      res.on('end',()=>resolve({ok:res.statusCode>=200&&res.statusCode<300,status:res.statusCode,headers:{get:name=>res.headers[name.toLowerCase()]??null},text:async()=>Buffer.concat(chunks).toString('utf8')}));
      res.on('error',reject);
    });
    req.on('timeout',()=>req.destroy(new Error('upstream_timeout')));
    req.on('error',reject);
    req.end();
  });
}
export const AREA_CODES=Object.freeze({
  '104':'UA51100000000095786', // Odeskyi raion
  '100':'UA51020000000097683', // Berezivskyi raion
  '102':'UA51040000000032911', // Bilhorod-Dnistrovskyi raion
  '105':'UA51060000000057808', // Bolhradskyi raion
  '101':'UA51080000000061776', // Izmailskyi raion
  '99':'UA51120000000021678',  // Podilskyi raion
  '103':'UA51140000000094970', // Rozdilnianskyi raion
});
const OBLAST_CODE='UA51000000000030770';
const TTL_MS=30*60_000,STALE_MS=6*60*60_000;
const clock=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'});
const isoDay=stamp=>{const p=Object.fromEntries(clock.formatToParts(stamp).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`};
export function alarmMapWindow(now=Date.now()){
  const today=isoDay(now),start=new Date(Date.parse(today+'T00:00:00Z')-30*86400000).toISOString().slice(0,10);
  return {start,end:today};
}
export function normalizeAlarmMap(payload,code,now=Date.now()){
  if(!payload||!Array.isArray(payload.emergencies)||!Number.isSafeInteger(payload.total)||payload.total!==payload.emergencies.length||payload.total>2000)return null;
  const events=[];
  for(const row of payload.emergencies){
    if(row?.type!=='air')continue;
    if(![code,OBLAST_CODE].includes(row.katottg))return null;
    const start=Date.parse(row.start),end=row.end==null?null:Date.parse(row.end);
    if(!Number.isFinite(start)||start>now+30000||end!==null&&(!Number.isFinite(end)||end<=start||end>now+30000))return null;
    events.push({startAt:new Date(start).toISOString(),endAt:end===null?null:new Date(end).toISOString(),alertType:'AIR',areaCode:row.katottg});
  }
  return payload.total>0&&!events.length?null:events;
}
export function createAlarmMapHistory({key,request=requestAlarmMap,now=Date.now}={}){
  const token=String(key||'').trim(),cache=new Map(),inflight=new Map();
  let nextRequestAt=0,queue=Promise.resolve(),backoffUntil=0,lastHttpStatus=null,lastError=null;
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  function enqueue(task){
    const next=queue.then(async()=>{const wait=Math.max(0,nextRequestAt-now());if(wait)await pause(wait);nextRequestAt=now()+300;return task()});
    queue=next.catch(()=>{});
    return next;
  }
  async function readCode(code){
    const existing=cache.get(code),current=now();
    if(existing&&current-existing.at<TTL_MS)return existing;
    if(inflight.has(code))return inflight.get(code);
    if(!token||current<backoffUntil)return existing&&current-existing.at<STALE_MS?{...existing,stale:true}:null;
    const pending=enqueue(async()=>{
      try{
        if(now()<backoffUntil)return null;
        const window=alarmMapWindow(now());
        const url=new URL(`https://alarmmap.online/api/v1/atu/${code}/incidents`);
        url.searchParams.set('start',window.start);url.searchParams.set('end',window.end);url.searchParams.set('emergency','air');
        const response=await request(url.href,{headers:{Authorization:`Bearer ${token}`,Accept:'application/json'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)});
        lastHttpStatus=response.status;lastError=response.ok?null:`http_${response.status}`;
        if(response.status===429){
          const retry=Number(response.headers?.get?.('retry-after'));
          backoffUntil=now()+Math.min(3600_000,Math.max(60_000,Number.isFinite(retry)?retry*1000:0));
        }
        if(!response.ok){if(response.status!==429)backoffUntil=now()+60_000;return null}
        const raw=await response.text();
        if(raw.length>2_000_000){lastError='oversized_response';backoffUntil=now()+60_000;return null}
        const events=normalizeAlarmMap(JSON.parse(raw),code,now());
        if(!events){lastError='invalid_response';backoffUntil=now()+60_000;return null}
        const item={events,at:now(),since:window.start+'T00:00:00Z',stale:false};
        cache.set(code,item);
        return item;
      }catch(error){lastError=error?.cause?.code||error?.name||'request_failed';backoffUntil=now()+60_000;return null}
    }).then(result=>result||(existing&&now()-existing.at<STALE_MS?{...existing,stale:true}:null)).finally(()=>inflight.delete(code));
    inflight.set(code,pending);
    return pending;
  }
  async function history(area){
    if(!['18','964',...Object.keys(AREA_CODES)].includes(area))return null;
    const codes=area==='18'?Object.values(AREA_CODES):[AREA_CODES[area==='964'?'104':area]];
    const results=await Promise.all(codes.map(readCode));
    if(results.some(item=>!item))return {status:'unavailable',events:[]};
    const unique=new Map();
    for(const item of results)for(const event of item.events)unique.set(`${event.areaCode}:${event.startAt}:${event.endAt}`,event);
    const events=[...unique.values()].map(({areaCode,...event})=>event).sort((a,b)=>b.startAt.localeCompare(a.startAt));
    return {status:'available',source:'AlarmMap',sourceUrl:'https://alarmmap.online/',scope:area==='18'?'oblast_districts':area==='964'?'district_proxy':'district',
      checkedAt:new Date(Math.min(...results.map(item=>item.at))).toISOString(),since:results[0].since,limited:true,stale:results.some(item=>item.stale),events};
  }
  return {history,health:()=>({lastHttpStatus,lastError,backoffSec:Math.max(0,Math.ceil((backoffUntil-now())/1000)),cachedAreas:cache.size})};
}
