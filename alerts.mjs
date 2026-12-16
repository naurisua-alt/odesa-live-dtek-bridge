// Only explicit, public municipal civilian warning announcements. No raw posts or tactical details.
const CHANNELS=['warningodesa','odesacityofficial','air_alert_ua','trevoga_odessa_noviny','kpszsu','odessa_hello','eRadarrua','mediapivden','AerisRimor','ewayod'];
const MUNICIPAL=new Set(CHANNELS.slice(0,2));
const attributes=tag=>Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(m=>[m[1].toLowerCase(),m[2]??m[3]]));
const decode=text=>text.replace(/<[^>]*>/g,' ').replace(/&#(x[\da-f]+|\d+);/gi,(_,v)=>{const n=v[0].toLowerCase()==='x'?parseInt(v.slice(1),16):Number(v);return Number.isInteger(n)&&n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):' '}).replace(/&nbsp;/gi,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/[\u200b-\u200f\u2060\ufeff]/gu,'').replace(/\s+/g,' ').trim();
const scopes={'Одеська область':'oblast','Одеський район':'district','Одеса':'city','м. Одеса':'city'};
export function parseChannel(html,channel,checkedAt=new Date().toISOString()){
 const base={channel,status:'unavailable',checkedAt,last:null,notices:[],diagnostic:{posts:0,texts:0,dated:0,matched:0}};
 if(!CHANNELS.includes(channel)||typeof html!=='string'||html.length>2e6)return base;
 const checked=Date.parse(checkedAt);if(!Number.isFinite(checked))return base;
 const blocks=[...html.matchAll(/<div\b[^>]*>/gi)].filter(m=>attributes(m[0]).class?.split(/\s+/).includes('tgme_widget_message_wrap'));
 const posts=blocks.slice(-30).map((m,i,a)=>html.slice(m.index,a[i+1]?.index??html.length));
 const events=[];base.diagnostic.posts=posts.length;
 let transport=null;
 for(const post of posts){
  const tags=[...post.matchAll(/<div\b[^>]*>/gi)];
  const message=tags.find(m=>{const id=attributes(m[0])['data-post'];return typeof id==='string'&&id.toLowerCase().startsWith(channel.toLowerCase()+'/')&&/^\d+$/.test(id.slice(channel.length+1))});
  const id=message?attributes(message[0])['data-post'].split('/')[1]:null;
  const body=tags.find(m=>attributes(m[0]).class?.split(/\s+/).includes('tgme_widget_message_text'));
  const raw=body?post.slice(body.index+body[0].length).split(/<\/div\s*>/i,1)[0]:null;
  if(raw)base.diagnostic.texts++;
  const time=[...post.matchAll(/<time\b[^>]*>/gi)].map(m=>attributes(m[0]).datetime).find(Boolean),stamp=Date.parse(time);
  if(!id||!raw||!Number.isFinite(stamp)||stamp>checked)continue;
  base.diagnostic.dated++;
  const text=decode(raw).replace(/^[🔴🟢❗️\s]+/u,'').trim();
  if(channel==='ewayod'){
   if(/трамва|тролейбус|автобус|маршрут/iu.test(text)&&/затрим|перекрит|обмеж|змін|призупин|віднов/iu.test(text)&&(!transport||stamp>Date.parse(transport.at))){
    const routes=[...text.matchAll(/(?:маршрут[ауів]*|трамва[йяю]|тролейбус[ау]?|автобус[ау]?)\s*(?:№\s*)?(\d{1,3}[А-ЯІA-Z]?)\b/giu)].map(match=>match[1].toUpperCase());
    transport={at:new Date(stamp).toISOString(),routes:[...new Set(routes)].slice(0,6)};
   }
   continue;
  }
  let m=text.match(/^(Одеська область|Одеський район|Одеса|м\. Одеса)\s*[-–—:]\s*(повітряна тривога|відбій повітряної тривоги)[!.\s]*$/i);
  if(!m&&!MUNICIPAL.has(channel)){
   const reversed=text.match(/^(повітряна тривога|відбій повітряної тривоги)\s*[-–—:]\s*(Одеська область|Одеський район|Одеса|м\. Одеса)[!.\s]*$/i);
   if(reversed)m=[reversed[0],reversed[2],reversed[1]];
  }
  if(!m)continue;
  const scope=Object.entries(scopes).find(([name])=>name.toLowerCase()===m[1].toLowerCase())?.[1];
  if(!scope)continue;
  events.push({kind:m[2].toLowerCase().startsWith('відбій')?'clear':'alert',scope,at:new Date(stamp).toISOString(),id});
 }
 base.diagnostic.matched=events.length;
 events.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
 const notices=['city','district','oblast'].map(scope=>events.find(e=>e.scope===scope)).filter(Boolean);
 return {...base,status:events.length||transport?'available':base.diagnostic.dated?'no_recent_signal':'unavailable',last:events[0]||null,notices,...(transport?{transport}:{})};
}
export async function readAlerts(request=fetch){
 const checkedAt=new Date().toISOString();
 const channels=await Promise.all(CHANNELS.map(async channel=>{
  try{
   const r=await request(`https://t.me/s/${channel}`,{signal:AbortSignal.timeout(10000),redirect:'error',headers:{Accept:'text/html','Cache-Control':'no-cache','User-Agent':'OdesaLive/1.0 (public civil notices reader)'}});
   if(!r.ok||Number(r.headers.get('content-length')||0)>2e6)throw Error('http');
   return parseChannel(await r.text(),channel,new Date().toISOString());
  }catch{return {channel,status:'unavailable',checkedAt,last:null,notices:[]}}
 }));
 const checked=Date.now();
 const reported=channels.filter(channel=>channel.notices.some(notice=>notice.kind==='alert'&&checked-Date.parse(notice.at)<1200000)).length;
 const transport=channels.find(channel=>channel.channel==='ewayod')?.transport;
 return {status:'informational',checkedAt:new Date(checked).toISOString(),channels,summary:{checked:channels.filter(channel=>channel.status!=='unavailable').length,reported,transport:transport&&checked-Date.parse(transport.at)<3600000?transport:null}};
}
