const CHANNELS=['odesacityofficial','air_alert_ua','trevoga_odessa_noviny','kpszsu','odessa_hello','eRadarrua','mediapivden','AerisRimor','ewayod'];
const LOCAL=new Set(['odesacityofficial','trevoga_odessa_noviny','odessa_hello','mediapivden','AerisRimor','ewayod']);
const decode=text=>text.replace(/<[^>]*>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/\s+/g,' ').trim();

export function parseChannel(html,channel,checkedAt=new Date().toISOString()){
  if(typeof html!=='string'||html.length<1000||html.length>2e6)return {channel,status:'unavailable',checkedAt};
  const posts=html.split(/(?=<div class="tgme_widget_message_wrap\b)/g).slice(-30);
  const events=[];
  for(const post of posts){
    const id=post.match(new RegExp(`data-post="${channel}/(\\d+)"`))?.[1];
    const raw=post.match(/class="tgme_widget_message_text[^\"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
    const at=post.match(/<time datetime="([^"]+)"/)?.[1];
    if(!id||!raw||!at||!Number.isFinite(Date.parse(at)))continue;
    const text=decode(raw);
    if(!LOCAL.has(channel)&&!/Одеський район|Одеська область|Одеса|Одещин|Odesa/i.test(text))continue;
    let kind=null;
    if(channel==='ewayod'){
      if(/трамва|тролейбус|затримк|маршрут/i.test(text))kind='transport';
    }else if(/відбій|отбой/i.test(text))kind='clear';
    else if(/повітряна тривога|тривога в Одеськ|^.{0,5}тривога[,! ]/i.test(text))kind='alert';
    else if(/шахед|бпла|дрон|ракет|КАБ|летить|летит|удар|загроз/i.test(text))kind='threat';
    if(!kind)continue;
    events.push({kind,level:kind==='alert'?(text.includes('🔴')||/червоний рівень/i.test(text)?'red':text.includes('🟡')||/жовтий рівень/i.test(text)?'yellow':null):null,at:new Date(at).toISOString(),text:text.slice(0,180),id});
  }
  events.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  return {channel,status:events.length?'available':'no_recent_signal',checkedAt,last:events[0]||null};
}

export async function readAlerts(request=fetch){
  const checkedAt=new Date().toISOString();
  const channels=await Promise.all(CHANNELS.map(async channel=>{
    try{
      const response=await request(`https://t.me/s/${channel}`,{signal:AbortSignal.timeout(10000),headers:{Accept:'text/html','User-Agent':'OdesaLive/1.0 (public channel reader)'}});
      if(!response.ok||Number(response.headers.get('content-length')||0)>2e6)throw Error('http');
      return parseChannel(await response.text(),channel,checkedAt);
    }catch{return {channel,status:'unavailable',checkedAt,last:null}}
  }));
  return {status:'informational',checkedAt,channels};
}
