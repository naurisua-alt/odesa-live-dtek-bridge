const channels=['https://t.me/s/ewayod','https://t.me/s/odesacityofficial'];
const snapshotUrl='https://odesa-live.web.app/api/transport';
const modes={'0':['Трамвай','Tram'],'3':['Автобус','Bus'],'11':['Тролейбус','Trolleybus']};
const modePattern='трамва[йяїівеє][\\p{L}]*|трол[еє]йбус[\\p{L}]*|автобус[\\p{L}]*';
const mark='\\d{1,3}[A-ZА-ЯІЄЇ]?';
const separator='(?:\\s*,\\s*|\\s+(?:та|і|й|и)\\s+)';
const sepRe=new RegExp(separator,'iu');
const markRe=new RegExp('^'+mark+'$','iu');
const mentions=new RegExp(`(?<![\\p{L}\\p{N}])(${modePattern})\\s+(?:маршрут[\\p{L}]*\\s+)?(?:№\\s*)?(${mark}(?:${separator}(?:№\\s*)?${mark})*)(?![\\p{L}\\p{N}–-])`,'giu');
const disruption=/(?:затрим(?:к|у)|призупин|зупинен|відновлен|поновлен|не\s+(?:курс|руха)|змін[еюю][\p{L}]*\s+(?:схем|рух|маршрут)|змін[аи]\s+(?:рух|маршрут)|об['’]?їзд|задерж|приостанов|електротранспорт)/iu;
const streetPattern=/(?:вул\.|вулиц[яією]|просп\.|проспект[іу]?|пров\.|провул(?:ок|ку)|пл\.|площ[аі]|бульв\.|бульвар[іу]?|узвіз|дорог[аи])\s+[А-ЯІЇЄҐ][А-Яа-яІіЇїЄєҐґ'’\-]+(?:\s+[А-ЯІЇЄҐ][А-Яа-яІіЇїЄєҐґ'’\-]+){0,2}/gu;
const routeNumber=value=>String(value).trim().toUpperCase();

function textOf(html){
 return html.replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]+>/g,'')
  .replace(/&nbsp;|&#160;|&#8239;|&thinsp;/gi,' ').replace(/&#8470;/g,'№').replace(/&amp;/gi,'&')
  .replace(/&quot;/g,'"').replace(/&#0?39;/g,"'");
}

export function classifyTransportKind(text){
 const t=String(text||'');
 if(/(?:відновлен|поновлен|працює\s+у\s+звичному|рух\s+відновлено|у\s+штатному\s+режимі)/iu.test(t))return 'restored';
 if(/(?:змін[\p{L}]*\s+(?:схем|маршрут|рух)|тимчасово\s+курсу[єють]+\s+(?:до|через)|об['’]?їзд|скорочен[\p{L}]*\s+маршрут)/iu.test(t))return 'rerouted';
 if(/(?:призупин|тимчасово\s+зупинен|не\s+(?:курс|руха)|тимчасово\s+не\s+працю[єють]+|рух\s+зупинено)/iu.test(t))return 'suspended';
 return 'delayed';
}

export function extractStreets(text){
 const found=new Set();
 for(const match of String(text||'').matchAll(streetPattern)){
  const clean=match[0].replace(/\s+/g,' ').trim().replace(/[,.;:]+$/,'');
  if(clean.length>=5&&clean.length<=60)found.add(clean);
  if(found.size>=6)break;
 }
 return [...found];
}

function buildEnglishSummary(kind,routes,streets,citywideElectric){
 const routePart=routes.length
  ?routes.slice(0,5).map(r=>`${modes[r.type][1]} ${r.number}`).join(', ')
  :(citywideElectric?'All city electric transit (trams & trolleybuses)':'Municipal transit');
 const kindText={
  suspended:'temporarily suspended',
  delayed:'experiencing delays',
  rerouted:'rerouted',
  restored:'service restored'
 }[kind]||'service update';
 const where=streets.length?` (${streets.slice(0,2).join(', ')})`:'';
 return `${routePart}: ${kindText}${where}.`;
}

export function parseTransportPosts(html,now=Date.now(),{maxAgeMs=20*60000,includeCitywide=false,source='EasyWay',postPrefix='ewayod'}={}){
 if(typeof html!=='string'||html.length>2_000_000)return [];
 const safeNow=Number.isFinite(now)?now:Date.now();
 now=safeNow;
 const sections=html.split(new RegExp(`\\bdata-post="${postPrefix}\\/(\\d{1,12})"`,'i'));
 const posts=[];
 for(let index=1;index<sections.length;index+=2){
  const id=sections[index],chunk=sections[index+1];
  const stamp=chunk.match(/<time\b[^>]*datetime="([^"]+)"/i)?.[1];
  const body=chunk.match(/<div\b[^>]*class="[^"]*\btgme_widget_message_text\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1];
  const at=Date.parse(stamp);
  if(!body||!Number.isFinite(at)||at>now||now-at>=maxAgeMs)continue;
  const text=textOf(body);
  if(!disruption.test(text))continue;
  const routes=new Map();
  for(const match of text.matchAll(mentions)){
   const mode=match[1].toLocaleLowerCase('uk');
   const type=mode.startsWith('трамва')?'0':mode.startsWith('трол')?'11':'3';
   for(const value of match[2].split(sepRe)){
    const number=routeNumber(value.replace('№',''));
    if(markRe.test(number))routes.set(type+':'+number,{type,number});
   }
  }
  const citywideElectric=/(?:електротранспорт|всі\s+трамва[їі]|усі\s+тролейбус|обмеження\s+електроенергії|знеструмлен)/iu.test(text);
  if(!routes.size&&(!includeCitywide||!citywideElectric))continue;
  const routeList=[...routes.values()];
  const kind=classifyTransportKind(text);
  const streets=extractStreets(text);
  const summaryUk=text.replace(/\s+/g,' ').trim().slice(0,220);
  const summaryEn=buildEnglishSummary(kind,routeList,streets,citywideElectric);
  posts.push({
   id,at,source,kind,routes:routeList,streets,citywideElectric,
   resolved:kind==='restored',
   prolonged:kind!=='restored'&&(now-at)>=20*60000,
   summary:summaryUk,summaryUk,summaryEn
  });
 }
 return posts;
}

export function dedupeTransportNotices(posts){
 const seen=new Set();
 const out=[];
 for(const p of [...posts].sort((a,b)=>b.at-a.at)){
  const bucket=Math.floor(p.at/(30*60000));
  const routeSig=p.routes.map(r=>r.type+':'+r.number).sort().join(',');
  const sig=`${p.kind}|${routeSig}|${p.citywideElectric?'E':''}|${bucket}`;
  if(seen.has(sig))continue;
  seen.add(sig);
  out.push(p);
 }
 return out;
}

let cachedFeed,cachedRoutes,cachedPublicFeed;
export async function readTransportNotices({clock=Date.now,fetcher=fetch}={}){
 if(cachedFeed&&clock()-Date.parse(cachedFeed.checkedAt)<90000)return cachedFeed;
 try{
  const response=await fetcher(channels[0],{redirect:'error',signal:AbortSignal.timeout(4500)});
  if(!response.ok)return null;
  const html=await response.text(),checked=clock();
  if(!/data-post="ewayod\/\d+"/.test(html))return null;
  const posts=parseTransportPosts(html,checked);
  if(posts.length&&(!cachedRoutes||checked-cachedRoutes.at>3600000)){
   const snapshot=await fetcher(snapshotUrl,{redirect:'error',signal:AbortSignal.timeout(3500)});
   if(!snapshot.ok)return null;
   const data=await snapshot.json();
   if(data.source!=='https://mobilitydatabase.org/feeds/gtfs/mdb-2946'||!Array.isArray(data.routes)||data.routes.length>300)return null;
   cachedRoutes={at:checked,routes:data.routes};
  }
  cachedFeed={checkedAt:new Date(checked).toISOString(),posts,routes:cachedRoutes?.routes||[]};
  return cachedFeed;
 }catch{return null}
}

export async function readPublicTransportNotices({clock=Date.now,fetcher=fetch}={}){
 const now=clock();
 if(cachedPublicFeed&&now-Date.parse(cachedPublicFeed.checkedAt)<90000)return cachedPublicFeed;
 const sourceDefs=[
  {url:channels[0],source:'EasyWay',prefix:'ewayod'},
  {url:channels[1],source:'Одеська міськрада',prefix:'odesacityofficial'}
 ];
 const settled=await Promise.allSettled(sourceDefs.map(async s=>{
  const r=await fetcher(s.url,{redirect:'error',signal:AbortSignal.timeout(4500)});
  if(!r.ok)throw Error('http_'+r.status);
  const html=await r.text();
  if(html.length>2_000_000||!new RegExp(`data-post="${s.prefix}/\\d+"`).test(html))throw Error('invalid_html');
  return parseTransportPosts(html,clock(),{maxAgeMs:24*3600000,includeCitywide:true,source:s.source,postPrefix:s.prefix});
 }));
 const okSources=[],failedSources=[],merged=[];
 settled.forEach((res,idx)=>{
  const label=sourceDefs[idx].source;
  if(res.status==='fulfilled'){okSources.push(label);merged.push(...res.value)}
  else failedSources.push(label);
 });
 if(!okSources.length){
  return {status:'unavailable',checkedAt:new Date(clock()).toISOString(),notices:[],sources:{ok:[],failed:failedSources}};
 }
 const notices=dedupeTransportNotices(merged).slice(0,40).map(item=>({
  id:`${item.source}:${item.id}`,at:item.at,source:item.source,kind:item.kind,
  routes:item.routes,streets:item.streets,citywideElectric:item.citywideElectric,
  resolved:item.resolved,prolonged:item.prolonged,
  summaryUk:item.summaryUk,summaryEn:item.summaryEn
 }));
 cachedPublicFeed={
  status:failedSources.length?'partial':'available',
  checkedAt:new Date(clock()).toISOString(),
  notices,
  sources:{ok:okSources,failed:failedSources}
 };
 return cachedPublicFeed;
}

export function matchTransportNotices(feed,settings){
 if(!feed||!settings?.enabled||settings.categories?.transport!==true)return [];
 const events=[],en=settings.locale==='en';
 for(const post of feed.posts)for(const {number,type} of post.routes){
  const matches=feed.routes.filter(route=>String(route.type)===type&&routeNumber(route.number)===number);
  if(matches.length!==1||settings.routes?.[matches[0].id]!==true)continue;
  const {id}=matches[0],label=modes[type][en?1:0]+' '+number;
  if(!/^[a-zA-Z0-9_-]{1,85}$/.test(id))continue;
  events.push({id:`transport:${id}:${post.id}`,category:'transport',routeId:id,verified:true,checkedAt:feed.checkedAt,
   title:en?'Service update · '+label:'Зміни руху · '+label,
   body:(en?post.summaryEn:post.summary)||((en?'Service update at ':'Зміни руху о ')+
    new Date(post.at).toLocaleTimeString(en?'en-GB':'uk-UA',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit'}))});
 }
 return events;
}
