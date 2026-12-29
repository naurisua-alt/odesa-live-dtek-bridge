// Public group schedule from the operator's own page. No address or account lookup.
export const SOURCE='https://www.dtek-oem.com.ua/ua/shutdowns';
export const MIRROR_SOURCE='https://raw.githubusercontent.com/Baskerville42/outage-data-ua/main/data/odesa.json';
const expected=/^GPV(?:[1-9]|1[0-2])\.[1-9]$/;
const states=new Set(['yes','no','first','second','maybe','mfirst','msecond']);
const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'});
function assignment(html,name){
 const marker='DisconSchedule.'+name+' = ';
 const at=html.indexOf(marker);if(at<0)throw Error('missing_'+name);
 const from=at+marker.length,breakAt=html.indexOf('\n',from),tagAt=html.indexOf('</script>',from);
 const to=breakAt<0?tagAt:tagAt<0?breakAt:Math.min(breakAt,tagAt);
 if(to<0||to-from>300000)throw Error('size_'+name);
 return JSON.parse(html.slice(from,to).trim().replace(/;$/,''));
}
export function parseDtekStreets(html){
  if(typeof html!=='string'||html.length>2e6)return [];
  try{
    const rows=assignment(html,'streets')['м. Одеса'];
    if(!Array.isArray(rows))return [];
    return [...new Set(rows.filter(x=>typeof x==='string')
      .map(x=>x.trim()).filter(x=>x.length>0&&x.length<120))]
      .sort((a,b)=>a.localeCompare(b,'uk')).slice(0,3000);
  }catch{return []}
}
function kyivDateFromUnix(sec){
 const parts=Object.fromEntries(day.formatToParts(sec*1000).map(p=>[p.type,p.value]));
 return `${parts.year}-${parts.month}-${parts.day}`;
}
function extractDayGroups(raw){
 if(!raw||typeof raw!=='object')return {};
 const groups={};
 for(const [name,hours] of Object.entries(raw)){
  if(!expected.test(name)||!hours||Object.keys(hours).length!==24)continue;
  if(!Array.from({length:24},(_,i)=>states.has(hours[String(i+1)])).every(Boolean))continue;
  groups[name]=Array.from({length:24},(_,i)=>hours[String(i+1)]);
 }
 return groups;
}
export function parseDtekFact(fact,checkedAt=new Date().toISOString(),streets=[]){
 if(!fact||typeof fact!=='object')throw Error('missing_fact');
 const today=Number(fact.today),sourceUpdated=fact.updateFact||fact.update;
 if(!Number.isInteger(today)||today<1700000000||!/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/.test(sourceUpdated||''))throw Error('invalid_date');
 const date=kyivDateFromUnix(today);
 const raw=fact.data?.[String(today)];if(!raw||typeof raw!=='object')throw Error('missing_day');
 const groups=extractDayGroups(raw);
 if(Object.keys(groups).length<1)throw Error('no_groups');
 let tomorrow=null;
 const futureKeys=Object.keys(fact.data||{}).map(Number).filter(ts=>Number.isInteger(ts)&&ts>today).sort((a,b)=>a-b);
 for(const ts of futureKeys){
  if(!fact.data?.[String(ts)]||typeof fact.data[String(ts)]!=='object')continue;
  const nextDate=kyivDateFromUnix(ts);
  if(nextDate<=date)continue;
  const nextGroups=extractDayGroups(fact.data[String(ts)]);
  if(Object.keys(nextGroups).length>0){
   tomorrow={date:nextDate,groups:nextGroups};
   break;
  }
 }
 return {status:'available',source:SOURCE,checkedAt,sourceUpdated,date,timezone:'Europe/Kyiv',groups,...(tomorrow?{tomorrow}:{}),streets};
}
export function parseDtekGroups(html,checkedAt=new Date().toISOString()){
 if(typeof html!=='string'||html.length<10000||html.length>2e6)throw Error('invalid_html');
 const fact=assignment(html,'fact');
 return parseDtekFact(fact,checkedAt,parseDtekStreets(html));
}
export async function readDtekMirror(request=fetch,{now=Date.now,url=MIRROR_SOURCE,streets=[]}={}){
 try{
  const r=await request(url,{redirect:'error',signal:AbortSignal.timeout(6500),headers:{Accept:'application/json','User-Agent':'OdesaLive/0.8 (public information reader)'}});
  if(!r.ok)return null;
  const payload=await r.json();
  const updatedMs=Date.parse(payload?.lastUpdated||'');
  const currentNow=now();
  if(!Number.isFinite(updatedMs)||updatedMs>currentNow+300_000||currentNow-updatedMs>18*3600_000)return null;
  const parsed=parseDtekFact(payload?.fact,new Date(currentNow).toISOString(),streets);
  const kyivToday=kyivDateFromUnix(Math.floor(currentNow/1000));
  if(currentNow-updatedMs>6*3600_000&&parsed.date!==kyivToday&&parsed.tomorrow?.date!==kyivToday)return null;
  return {...parsed,mirror:true,mirrorUpdatedAt:payload.lastUpdated};
 }catch{return null}
}
export function isDtekMaintenance(html){
 return typeof html==='string'&&/(?:проводимо\s+технічні\s+роботи|деякі\s+сервіси\s+тимчасово\s+недоступні)/i.test(html);
}
export async function readDtekGroups(request=fetch,{allowMirror=request===fetch,mirrorUrl=MIRROR_SOURCE,now=Date.now}={}){
 let streets=[];
 try{
  const r=await request(SOURCE,{redirect:'error',signal:AbortSignal.timeout(12000),headers:{Accept:'text/html','User-Agent':'OdesaLive/0.8 (public information reader)'}});
  if(!r.ok||Number(r.headers.get('content-length')||0)>2e6)throw Error('http_'+r.status);
  const html=await r.text();
  const checkedAt=new Date(now()).toISOString();
  streets=parseDtekStreets(html);
  try{return parseDtekGroups(html,checkedAt)}
  catch(e){
    const maintenance=isDtekMaintenance(html);
    if(!maintenance&&allowMirror){
     const mirrored=await readDtekMirror(request,{now,url:mirrorUrl,streets});
     if(mirrored)return mirrored;
    }
    return {status:'unavailable',source:SOURCE,checkedAt,
      sourceUpdated:null,date:null,groups:{},
      ...(maintenance?{maintenance:true}:{}),
      streets,
      reason:maintenance?'maintenance':String(e?.message||'unavailable').slice(0,80)};
  }
 }catch(e){
  if(allowMirror){
   const mirrored=await readDtekMirror(request,{now,url:mirrorUrl,streets});
   if(mirrored)return mirrored;
  }
  return {status:'unavailable',source:SOURCE,checkedAt:new Date(now()).toISOString(),sourceUpdated:null,date:null,groups:{},reason:String(e?.message||'unavailable').slice(0,80)}
 }
}
