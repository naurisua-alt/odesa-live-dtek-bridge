// Only explicit, public municipal civilian warning announcements. No raw posts or tactical details.
const CHANNELS=['warningodesa','odesacityofficial'];
const decode=text=>text.replace(/<[^>]*>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/\s+/g,' ').trim();
const scopes={'Одеська область':'oblast','Одеський район':'district','Одеса':'city','м. Одеса':'city'};
export function parseChannel(html,channel,checkedAt=new Date().toISOString()){
 const base={channel,status:'unavailable',checkedAt,last:null,notices:[]};
 if(!CHANNELS.includes(channel)||typeof html!=='string'||html.length>2e6)return base;
 const checked=Date.parse(checkedAt);if(!Number.isFinite(checked))return base;
 const posts=html.split(/(?=<div class="tgme_widget_message_wrap\b)/g).slice(-30), events=[];
 for(const post of posts){
  const id=post.match(new RegExp(`data-post="${channel}/(\\d+)"`))?.[1];
  const raw=post.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
  const at=post.match(/<time datetime="([^"]+)"/)?.[1], stamp=Date.parse(at);
  if(!id||!raw||!Number.isFinite(stamp)||stamp>checked)continue;
  const text=decode(raw).replace(/^[🔴🟢❗️\s]+/u,'').trim();
  const m=text.match(/^(Одеська область|Одеський район|Одеса|м\. Одеса)\s*[-–—:]\s*(повітряна тривога|відбій повітряної тривоги)[!.\s]*$/i);
  if(!m)continue;
  const scope=Object.entries(scopes).find(([name])=>name.toLowerCase()===m[1].toLowerCase())?.[1];
  if(!scope)continue;
  events.push({kind:m[2].toLowerCase().startsWith('відбій')?'clear':'alert',scope,at:new Date(stamp).toISOString(),id});
 }
 events.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
 const notices=['city','district','oblast'].map(scope=>events.find(e=>e.scope===scope)).filter(Boolean);
 return {...base,status:events.length?'available':'no_recent_signal',last:events[0]||null,notices};
}
export async function readAlerts(request=fetch){
 const checkedAt=new Date().toISOString();
 const channels=await Promise.all(CHANNELS.map(async channel=>{
  try{
   const r=await request(`https://t.me/s/${channel}`,{signal:AbortSignal.timeout(10000),redirect:'error',headers:{Accept:'text/html','User-Agent':'OdesaLive/1.0 (public civil notices reader)'}});
   if(!r.ok||Number(r.headers.get('content-length')||0)>2e6)throw Error('http');
   return parseChannel(await r.text(),channel,new Date().toISOString());
  }catch{return {channel,status:'unavailable',checkedAt,last:null,notices:[]}}
 }));
 return {status:'informational',checkedAt,channels};
}
