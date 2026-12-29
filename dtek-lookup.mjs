import {createServer} from 'node:http';
import {createHmac} from 'node:crypto';
import {SOURCE, readDtekGroups} from './dtek-public.mjs';
import {readAlerts} from './alerts.mjs';
import {readPublicTransportNotices} from './transport-notification-feed.mjs';
import {readOfficialAlert, officialActionIndex, officialAreas, officialHistory, isOfficialArea} from './official-alert.mjs';
import {createAlertWebhook} from './alert-webhook.mjs';

const allowedOrigin='https://odesa-live.web.app';
const allowedOrigins=new Set([allowedOrigin,'https://odesa-live.firebaseapp.com']);
const AREA_ORDER=['964','104','100','102','105','101','99','103','18'];
const ELEVATED_TYPES=new Set(['ARTILLERY','URBAN_FIGHTS','CHEMICAL','NUCLEAR']);
const limit=new Map();
let daily={at:Date.now(),count:0};
let alertCache={at:0,value:null,pending:null};
async function cachedAlerts(){
  if(alertCache.value&&Date.now()-alertCache.at<30000)return alertCache.value;
  if(!alertCache.pending)alertCache.pending=readAlerts().then(value=>{alertCache={at:Date.now(),value,pending:null};return value}).catch(()=>{alertCache.pending=null;return {status:'unavailable',checkedAt:new Date().toISOString(),channels:[]}});
  return alertCache.pending;
}
let officialCache = {at: 0, value: null, pending: null};
let lastGoodOfficial = null;
const officialToken=process.env.UKRAINE_ALARM_TOKEN;
const recentEvents=new Map();
let alertVersion=0;
export function signedTriggerHint(event,secret,now=Date.now()){
  const payload={
    id:event.id,
    created:new Date(event.created).toISOString(),
    ...(typeof event.active==='boolean'?{active:event.active}:{}),
    ...(typeof event.cleared==='boolean'?{cleared:event.cleared}:{}),
    ...(typeof event.alarmType==='string'&&event.alarmType?{alarmType:event.alarmType}:{}),
    ...(typeof event.alertLevel==='string'&&event.alertLevel?{alertLevel:event.alertLevel}:{}),
  };
  const body=JSON.stringify(payload);
  const stamp=String(now);
  return {body,headers:{'Content-Type':'application/json','x-odesa-timestamp':stamp,
    'x-odesa-signature':'sha256='+createHmac('sha256',secret).update(stamp+'.'+body).digest('hex')}};
}
export function overlayWebhookEvents(basePayload,events,now=Date.now()){
  const freshEvents=[...events].filter(ev=>ev&&isOfficialArea(ev.id)&&Number.isFinite(ev.created)&&now-ev.created<180000&&ev.created<=now+30000)
    .sort((a,b)=>a.created-b.created);
  const hasUsableBase=basePayload&&['alert','no_active_report'].includes(basePayload.status);
  if(!hasUsableBase&&!freshEvents.length)return basePayload;
  const activeSet=new Set(hasUsableBase&&Array.isArray(basePayload.activeAreaIds)?basePayload.activeAreaIds:[]);
  const startedAt={...(hasUsableBase&&basePayload.startedAt?basePayload.startedAt:{})};
  const updatedAtByArea={...(hasUsableBase&&basePayload.updatedAtByArea?basePayload.updatedAtByArea:startedAt)};
  const elevatedAtByArea={...(hasUsableBase&&basePayload.elevatedAtByArea?basePayload.elevatedAtByArea:{})};
  const typesByArea={...(hasUsableBase&&basePayload.alertTypesByArea?basePayload.alertTypesByArea:{})};
  const levelByArea={...(hasUsableBase&&basePayload.alertLevelByArea?basePayload.alertLevelByArea:{})};
  for(const ev of freshEvents){
    const iso=new Date(Math.min(ev.created,now)).toISOString();
    if(ev.cleared){
      activeSet.delete(ev.id);
      delete startedAt[ev.id];
      delete updatedAtByArea[ev.id];
      delete elevatedAtByArea[ev.id];
      delete typesByArea[ev.id];
      delete levelByArea[ev.id];
    }else if(ev.active){
      const wasActive=activeSet.has(ev.id);
      activeSet.add(ev.id);
      if(!wasActive||!startedAt[ev.id])startedAt[ev.id]=iso;
      updatedAtByArea[ev.id]=iso;
      const t=ev.alarmType||'AIR';
      typesByArea[ev.id]=[...new Set([...(Array.isArray(typesByArea[ev.id])?typesByArea[ev.id]:[]),t])];
      const prevLvl=levelByArea[ev.id]||'standard';
      const nextLvl=ev.alertLevel==='red'||prevLvl==='red'?'red':(ELEVATED_TYPES.has(t)||typesByArea[ev.id].length>1||ev.alertLevel==='elevated')?'elevated':(ev.alertLevel==='yellow'||prevLvl==='yellow')?'yellow':'standard';
      levelByArea[ev.id]=nextLvl;
      if(nextLvl==='red'||nextLvl==='elevated')elevatedAtByArea[ev.id]??=iso;
    }
  }
  const activeAreaIds=AREA_ORDER.filter(id=>activeSet.has(id));
  const checkedIso=hasUsableBase&&basePayload.checkedAt?basePayload.checkedAt:new Date(now).toISOString();
  const clears=[...events].filter(ev=>ev?.cleared&&now-ev.created<600000&&!activeSet.has(ev.id)).map(ev=>({id:ev.id,at:new Date(Math.min(ev.created,now)).toISOString()}));
  if(!activeAreaIds.length){
    return {status:'no_active_report',source:'Ukraine Alarm',scope:'Odesa oblast',checkedAt:checkedIso,activeAreaIds:[],startedAt:{},clears};
  }
  const alertTypesByArea={},alertLevelByArea={},elevatedByArea={};
  for(const id of activeAreaIds){
    const ts=Array.isArray(typesByArea[id])&&typesByArea[id].length?typesByArea[id]:['AIR'];
    const lvl=levelByArea[id]||'standard';
    const elev=lvl==='red'||lvl==='elevated'||ts.some(t=>ELEVATED_TYPES.has(t))||ts.length>1;
    alertTypesByArea[id]=ts;
    alertLevelByArea[id]=elev&&lvl!=='red'?'elevated':lvl;
    elevatedByArea[id]=elev;
    startedAt[id]??=checkedIso;
    updatedAtByArea[id]??=startedAt[id];
  }
  const allTypes=[...new Set(activeAreaIds.flatMap(id=>alertTypesByArea[id]))];
  const allLevels=activeAreaIds.map(id=>alertLevelByArea[id]);
  const overallLevel=allLevels.includes('red')?'red':(allLevels.includes('elevated')||allTypes.some(t=>ELEVATED_TYPES.has(t))||allTypes.length>1)?'elevated':allLevels.includes('yellow')?'yellow':'standard';
  const overallElevated=overallLevel==='red'||overallLevel==='elevated';
  return {
    status:'alert',source:'Ukraine Alarm',scope:'Odesa oblast',checkedAt:checkedIso,
    activeAreaIds,startedAt,updatedAtByArea,elevatedAtByArea,
    alertTypes:allTypes,alertLevel:overallLevel,elevated:overallElevated,
    alertTypesByArea,alertLevelByArea,elevatedByArea,clears
  };
}
async function wakePushDispatcher(event){
  const url=process.env.ALERT_TRIGGER_URL,secret=process.env.ALERT_TRIGGER_SECRET;
  if(!url||!secret)return;
  const {body,headers}=signedTriggerHint(event,secret);
  try{
    const result=await fetch(url,{method:'POST',headers,body,signal:AbortSignal.timeout(8000)});
    if(!result.ok)console.warn('Alert dispatcher wake unavailable: HTTP '+result.status);
  }catch{console.warn('Alert dispatcher wake unavailable')}
}
const receiveWebhook=createAlertWebhook(async event=>{
  const previous=recentEvents.get(event.id);
  if(previous&&previous.created>event.created)return;
  recentEvents.set(event.id,event);
  alertVersion++;
  if(lastGoodOfficial&&Date.now()-lastGoodOfficial.at<300000){
    const instant=overlayWebhookEvents({...lastGoodOfficial.value,checkedAt:new Date().toISOString()},recentEvents.values(),Date.now());
    officialCache={at:Date.now(),value:instant,pending:null};
    lastGoodOfficial={at:Date.now(),value:instant};
  }else{
    officialCache.at=0;
    officialCache.pending=null;
  }
  await wakePushDispatcher(event);
});
async function cachedOfficialAlert() {
  if (officialCache.value && Date.now() - officialCache.at < (officialCache.value.status==='unknown'?5000:150000)) return officialCache.value;
  if (!officialCache.pending) {
    const version=alertVersion;
    officialCache.pending = readOfficialAlert(officialToken).then(payload => {
      const now=Date.now();
      const base=payload&&payload.status!=='unknown'?payload:(lastGoodOfficial&&now-lastGoodOfficial.at<300000?{...lastGoodOfficial.value,checkedAt:new Date(now).toISOString()}:payload);
      const value=overlayWebhookEvents(base,recentEvents.values(),now);
      if(value&&value.status!=='unknown')lastGoodOfficial={at:now,value};
      if(version===alertVersion)officialCache = {at:now,value,pending:null};
      return value;
    }).finally(()=>{if(officialCache.pending)officialCache.pending=null;});
  }
  return officialCache.pending;
}
const dataCache=new Map();
async function cachedData(key,ttl,load) {
  const prior=dataCache.get(key);
  if(prior&&Date.now()<prior.until)return prior.value;
  if(dataCache.size>=200&&!prior)dataCache.delete(dataCache.keys().next().value);
  const value=load();
  const entry={until:Date.now()+ttl,value};
  dataCache.set(key,entry);
  const result=await value;
  if((!result||result.status==='unavailable'||result.status==='unknown')&&dataCache.get(key)===entry)entry.until=Date.now()+15000;
  return result;
}
const clean=s=>String(s??'').normalize('NFKC').trim().replace(/\s+/g,' ').slice(0,120);
const group=s=>/^GPV(?:[1-9]|1[0-2])\.[1-9]$/.test(s);
function token(html){return html.match(/<meta name="csrf-token" content="([^"]+)"/i)?.[1]||null}
export async function lookupDtek(street,house,request=fetch){
 street=clean(street);house=clean(house);
 if(!street||!house||street.length<4||house.length>25||!/^[-\p{L}\p{N} .,/]+$/u.test(street+house))return {status:'invalid'};
 try{
  const page=await request(SOURCE,{redirect:'error',signal:AbortSignal.timeout(12000),headers:{Accept:'text/html','User-Agent':'OdesaLive/0.8 (address schedule reader)'}});
  if(!page.ok)throw Error('page_'+page.status);
  const html=await page.text(),csrf=token(html);if(!csrf||html.length>2e6)throw Error('page_contract');
  const cookies=page.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
  const entries=[['city','м. Одеса'],['street',street],['house_num','']];
  const body=new URLSearchParams({method:'getHomeNum','_csrf-dtek-oem':csrf});
  entries.forEach(([name,value],i)=>{body.set(`data[${i}][name]`,name);body.set(`data[${i}][value]`,value)});
  const reply=await request('https://www.dtek-oem.com.ua/ua/ajax',{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded; charset=UTF-8','X-CSRF-Token':csrf,'X-Requested-With':'XMLHttpRequest',Cookie:cookies,Referer:SOURCE,'User-Agent':'OdesaLive/0.8 (address schedule reader)'},body});
  if(!reply.ok)throw Error('lookup_'+reply.status);
  const answer=await reply.json();if(answer.result!==true||!answer.data||typeof answer.data!=='object')throw Error('lookup_contract');
  const match=Object.entries(answer.data).find(([key])=>clean(key).toLocaleLowerCase('uk')===house.toLocaleLowerCase('uk'));
  if(!match)return {status:'not_found'};
  const groups=match[1]?.sub_type_reason?.filter(group)||[];
  const reason=clean(match[1]?.sub_type).slice(0,160),started=clean(match[1]?.start_date),estimated=clean(match[1]?.end_date);
  const outage=reason&&/^\d{2}:\d{2} \d{2}\.\d{2}\.\d{4}$/.test(started)?{status:'reported_outage',reason,startedAt:started,estimatedUntil:/^\d{2}:\d{2} \d{2}\.\d{2}\.\d{4}$/.test(estimated)?estimated:null}:{status:'reported_ok'};
  return {status:groups.length?'available':'unknown',groups:[...new Set(groups)].slice(0,6),outage,checkedAt:new Date().toISOString(),source:SOURCE};
 }catch{return {status:'unavailable'}}
}

if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/'))){
 const port=Number(process.env.PORT||8789);
 createServer(async(req,res)=>{
  const reqOrigin=allowedOrigins.has(req.headers.origin)?req.headers.origin:allowedOrigin;
  const send=(code,value)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':reqOrigin,'Vary':'Origin','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value))};
  if(req.method==='GET'&&req.url==='/health')return send(200,{status:'ok'});
  if(req.method==='POST'&&req.url==='/ukraine-alarm/webhook'){
    const code=await receiveWebhook(req).catch(()=>400);
    return send(code,{});
  }
  if(!allowedOrigins.has(req.headers.origin))return send(403,{status:'forbidden'});
  if(req.method==='GET'&&(req.url==='/official-alert'||req.url==='/official-alert?fresh=1'))return send(200,await cachedOfficialAlert());
  if(req.method==='GET'&&req.url==='/dtek-groups')return send(200,await cachedData('power-groups',120000,()=>readDtekGroups()));
  if(req.method==='GET'&&req.url==='/official-alert/status')return send(200,{lastActionIndex:await cachedData('index',15000,()=>officialActionIndex(officialToken))});
  if(req.method==='GET'&&req.url==='/official-alert/regions')return send(200,{areas:await cachedData('regions',86400000,()=>officialAreas(officialToken))});
  if(req.method==='GET'&&/^\/official-alert\/(?:history\?|region\?)/.test(req.url)){
    const url=new URL(req.url,'http://localhost'),area=url.searchParams.get('area'),date=url.searchParams.get('date');
    if(!isOfficialArea(area)||date&&!/^\d{4}-\d\d-\d\d$/.test(date))return send(400,{status:'invalid'});
    if(url.pathname.endsWith('/region'))return send(200,await cachedData('region:'+area,30000,()=>readOfficialAlert(officialToken,{area})));
    // A historical day is global upstream, regardless of the requested local area.
    return send(200,await cachedData('history:'+area+':'+(date??''),date?300000:60000,()=>officialHistory(officialToken,area,date)));
  }
  if(req.method==='GET'&&req.url==='/alerts')return send(200,await cachedAlerts());
  if(req.method==='GET'&&req.url==='/transport-notices')return send(200,await cachedData('transport-notices',90000,()=>readPublicTransportNotices()));
  if(req.method==='OPTIONS'){res.writeHead(204,{'Access-Control-Allow-Origin':reqOrigin,'Vary':'Origin','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Access-Control-Max-Age':'600'});return res.end()}
  if(req.method!=='POST'||req.url!=='/lookup')return send(404,{status:'not_found'});
  const ip=req.socket.remoteAddress||'unknown',now=Date.now(),v=limit.get(ip)||{count:0,at:now};if(now-v.at>3600000){v.count=0;v.at=now}if(++v.count>30)return send(429,{status:'rate_limited'});limit.set(ip,v);
  if(now-daily.at>86400000)daily={at:now,count:0};if(++daily.count>120)return send(429,{status:'daily_limit'});
  let text='';for await(const chunk of req){text+=chunk;if(text.length>500)return send(413,{status:'too_large'})}
  let input;try{input=JSON.parse(text)}catch{return send(400,{status:'invalid'})}
  return send(200,await lookupDtek(input.street,input.house));
 }).listen(port,'0.0.0.0',()=>console.log('DTEK address lookup listening on '+port));
}
