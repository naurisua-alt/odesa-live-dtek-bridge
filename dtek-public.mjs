// Public group schedule from the operator's own page. No address or account lookup.
export const SOURCE='https://www.dtek-oem.com.ua/ua/shutdowns';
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
export function parseDtekGroups(html,checkedAt=new Date().toISOString()){
 if(typeof html!=='string'||html.length<10000||html.length>2e6)throw Error('invalid_html');
 const fact=assignment(html,'fact'),today=Number(fact.today),sourceUpdated=fact.updateFact||fact.update;
 if(!Number.isInteger(today)||today<1700000000||!/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/.test(sourceUpdated||''))throw Error('invalid_date');
 const parts=Object.fromEntries(day.formatToParts(today*1000).map(p=>[p.type,p.value]));const date=`${parts.year}-${parts.month}-${parts.day}`;
 const raw=fact.data?.[String(today)];if(!raw||typeof raw!=='object')throw Error('missing_day');
 const groups={};for(const [name,hours] of Object.entries(raw)){
  if(!expected.test(name)||!hours||Object.keys(hours).length!==24)continue;
  if(!Array.from({length:24},(_,i)=>states.has(hours[String(i+1)])).every(Boolean))continue;
  groups[name]=Array.from({length:24},(_,i)=>hours[String(i+1)]);
 }
 if(Object.keys(groups).length<1)throw Error('no_groups');
 return {status:'available',source:SOURCE,checkedAt,sourceUpdated,date,timezone:'Europe/Kyiv',groups};
}
export async function readDtekGroups(request=fetch){
 const checkedAt=new Date().toISOString();try{
  const r=await request(SOURCE,{redirect:'error',signal:AbortSignal.timeout(12000),headers:{Accept:'text/html','User-Agent':'OdesaLive/0.8 (public information reader)'}});
  if(!r.ok||Number(r.headers.get('content-length')||0)>2e6)throw Error('http_'+r.status);
  return parseDtekGroups(await r.text(),checkedAt);
 }catch(e){return {status:'unavailable',source:SOURCE,checkedAt,sourceUpdated:null,date:null,groups:{},reason:String(e?.message||'unavailable').slice(0,80)}}
}
