const areas = [
  ['964', 'Community'],
  ['104', 'District'], ['100', 'District'], ['102', 'District'],
  ['105', 'District'], ['101', 'District'], ['99', 'District'], ['103', 'District'],
  ['18', 'State'],
];
const regionTypes = new Map(areas);
const unknown = {status: 'unknown', source: 'Ukraine Alarm', scope: 'Odesa oblast', checkedAt: null, activeAreaIds: []};
export const isOfficialArea = id => regionTypes.has(id);
let blockedUntil=0;

export async function providerRequest(token, path, request = fetch, options = {}) {
  if (!token?.trim()) throw new Error('missing_token');
  if (request===fetch&&Date.now()<blockedUntil) throw new Error('provider_backoff');
  const response=await request('https://api.ukrainealarm.com/api/v3' + path, {
    ...options,
    headers: {Authorization: token.trim(), Accept: 'application/json', ...options.headers},
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
  });
  if(request===fetch&&response.status===429){
    const retry=response.headers.get('retry-after');
    const delay=retry&&/^\d+$/.test(retry)?Number(retry)*1000:Date.parse(retry)-Date.now();
    blockedUntil=Date.now()+Math.max(60000,Number.isFinite(delay)?delay:0);
    console.warn('Ukraine Alarm request limit reached; backing off.');
  }
  return response;
}

export async function readOfficialAlert(token, {request = fetch, now = Date.now, area = null} = {}) {
  if (!token?.trim()) return unknown;
  if (area !== null && !isOfficialArea(area)) return unknown;
  try {
    const response = await providerRequest(token, '/alerts' + (area ? '/' + area : ''), request);
    if (!response.ok) return unknown;
    const rows = await response.json();
    const checked = now();
    if (!Array.isArray(rows) || (area && !rows.some(row => row?.regionId === area))) return unknown;

    const active = new Map();
    for (const row of rows) {
      if (!Array.isArray(row?.activeAlerts)) return unknown;
      for (const alert of row.activeAlerts) {
        if (alert?.type !== 'AIR' || !regionTypes.has(alert.regionId)) continue;
        const started = Date.parse(alert.lastUpdate);
        if (alert.regionType !== regionTypes.get(alert.regionId) || !Number.isFinite(started) || started > checked) return unknown;
        const published=Array.isArray(alert.activeAlertLevels)?alert.activeAlertLevels.map(level=>Date.parse(level?.createdAt)).filter(at=>Number.isFinite(at)&&at<=checked):[];
        const since=Math.min(...published);
        active.set(alert.regionId,Math.min(active.get(alert.regionId)??Infinity,since));
      }
    }
    return {
      ...unknown,
      status: active.size ? 'alert' : 'no_active_report',
      checkedAt: new Date(checked).toISOString(),
      activeAreaIds: areas.map(([id]) => id).filter(id => active.has(id)),
      startedAt: Object.fromEntries([...active].filter(([,at])=>Number.isFinite(at)).map(([id,at])=>[id,new Date(at).toISOString()])),
    };
  } catch {
    return unknown;
  }
}

export async function officialHistory(token, area, date, {request = fetch, now = Date.now} = {}) {
  const path = date ? '/alerts/dateHistory?date=' + date.replaceAll('-','') : '/alerts/regionHistory?regionId=' + area;
  const unavailable = {status:'unavailable',events:[]};
  if (!isOfficialArea(area) || (date && (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date || date<'2022-02-24' || Date.parse(date)>now()+86400000))) return unavailable;
  try {
    const response = await providerRequest(token,path,request);
    if (!response.ok) return unavailable;
    const payload = await response.json();
    if (!Array.isArray(payload)) return unavailable;
    const list = date ? payload : payload.find(row => row?.regionId === area)?.alarms;
    if (!Array.isArray(list)) return unavailable;
    const events = new Map();
    for (const entry of list) {
      if (entry?.regionId !== area || entry.alertType !== 'AIR') continue;
      const start = Date.parse(entry.startDate), end = Date.parse(entry.endDate);
      if (!Number.isFinite(start) || start>now()) continue;
      if (entry.isContinue!==true && (!Number.isFinite(end) || end<=start || end>now())) continue;
      events.set(start,{startAt:new Date(start).toISOString(),endAt:entry.isContinue===true?null:new Date(end).toISOString()});
    }
    const oldest = Math.min(...list.map(entry=>Date.parse(entry?.startDate)).filter(Number.isFinite));
    return {status:'available', events:[...events.values()].sort((a,b)=>b.startAt.localeCompare(a.startAt)), limited:!date && list.length>=25, since:Number.isFinite(oldest)?new Date(oldest).toISOString():null};
  } catch {return unavailable}
}

export async function officialActionIndex(token,request=fetch) {
  try {
    const response=await providerRequest(token,'/alerts/status',request);
    if (!response.ok) return null;
    const {lastActionIndex}=await response.json();
    return Number.isSafeInteger(lastActionIndex) && lastActionIndex>=0 ? lastActionIndex : null;
  } catch {return null}
}

export async function officialAreas(token,request=fetch) {
  try {
    const response=await providerRequest(token,'/regions',request);
    if (!response.ok) return null;
    const {states}=await response.json();
    const oblast=states.find(row=>row?.regionId==='18');
    const districts=oblast.regionChildIds.filter(row=>isOfficialArea(row?.regionId));
    const city=districts.find(row=>row.regionId==='104').regionChildIds.find(row=>row?.regionId==='964');
    return [city,...districts,oblast].map(row=>({id:row.regionId,name:row.regionName}));
  } catch {return null}
}
