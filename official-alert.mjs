const areas = [
  ['964', 'Community'],
  ['104', 'District'], ['100', 'District'], ['102', 'District'],
  ['105', 'District'], ['101', 'District'], ['99', 'District'], ['103', 'District'],
  ['18', 'State'],
];
const regionTypes = new Map(areas);
const CIVIL_ALERT_TYPES = new Set(['AIR', 'ARTILLERY', 'URBAN_FIGHTS', 'CHEMICAL', 'NUCLEAR']);
const ELEVATED_ALERT_TYPES = new Set(['ARTILLERY', 'URBAN_FIGHTS', 'CHEMICAL', 'NUCLEAR']);
const unknown = {status: 'unknown', source: 'Ukraine Alarm', scope: 'Odesa oblast', checkedAt: null, activeAreaIds: []};

export const isOfficialArea = id => regionTypes.has(id);

let blockedUntil = 0;

export async function providerRequest(token, path, request = fetch, options = {}) {
  if (!token?.trim()) throw new Error('missing_token');
  if (request === fetch && Date.now() < blockedUntil) throw new Error('provider_backoff');
  const response = await request('https://api.ukrainealarm.com/api/v3' + path, {
    ...options,
    headers: {Authorization: token.trim(), Accept: 'application/json', ...options.headers},
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
  });
  if (request === fetch && response.status === 429) {
    const retry = response.headers.get('retry-after');
    const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
    blockedUntil = Date.now() + Math.max(60000, Number.isFinite(delay) ? delay : 0);
    console.warn('Ukraine Alarm request limit reached; backing off.');
  }
  return response;
}

function summarizeArea(types, levels) {
  const hasRed = levels.includes('red');
  const hasYellow = levels.includes('yellow');
  const hasElevatedType = types.some(type => ELEVATED_ALERT_TYPES.has(type)) || types.length > 1;
  const elevated = hasRed || hasElevatedType;
  const alertLevel = hasRed ? 'red' : hasElevatedType ? 'elevated' : hasYellow ? 'yellow' : 'standard';
  return {types, alertLevel, elevated};
}

export async function readOfficialAlert(token, {request = fetch, now = Date.now, area = null} = {}) {
  if (!token?.trim()) return unknown;
  if (area !== null && !isOfficialArea(area)) return unknown;
  try {
    const response = await providerRequest(token, '/alerts' + (area ? '/' + area : ''), request);
    if (!response.ok) return unknown;
    const rows = await response.json();
    const checked = now();
    if (!Array.isArray(rows) || (area && !rows.some(row => String(row?.regionId ?? '') === area))) return unknown;
    const active = new Map();
    const updated = new Map();
    const elevatedSince = new Map();
    const typesByArea = new Map();
    const levelsByArea = new Map();
    for (const row of rows) {
      if (!Array.isArray(row?.activeAlerts)) return unknown;
      for (const alert of row.activeAlerts) {
        const areaId = alert?.regionId == null ? '' : String(alert.regionId);
        if (!CIVIL_ALERT_TYPES.has(alert?.type) || !regionTypes.has(areaId)) continue;
        const started = Date.parse(alert.lastUpdate);
        if (alert.regionType !== regionTypes.get(areaId) || !Number.isFinite(started) || started > checked + 15000) return unknown;
        const safeStarted = Math.min(started, checked);
        const levelEntries = Array.isArray(alert.activeAlertLevels) ? alert.activeAlertLevels : [];
        const published = levelEntries.map(level => Date.parse(level?.createdAt)).filter(at => Number.isFinite(at) && at <= checked + 15000).map(at => Math.min(at, checked));
        const since = Math.min(safeStarted, ...(published.length ? published : [safeStarted]));
        const latestUpdate = Math.max(safeStarted, ...(published.length ? published : [safeStarted]));
        active.set(areaId, Math.min(active.get(areaId) ?? Infinity, since));
        updated.set(areaId, Math.max(updated.get(areaId) ?? 0, latestUpdate));
        if (ELEVATED_ALERT_TYPES.has(alert.type)) {
          elevatedSince.set(areaId, Math.min(elevatedSince.get(areaId) ?? Infinity, safeStarted));
        }
        if (!typesByArea.has(areaId)) typesByArea.set(areaId, new Set());
        typesByArea.get(areaId).add(alert.type);
        if (!levelsByArea.has(areaId)) levelsByArea.set(areaId, new Set());
        for (const entry of levelEntries) {
          const level = typeof entry?.alertLevel === 'string' ? entry.alertLevel.trim().toLowerCase() : '';
          if (level === 'red' || level === 'yellow') {
            levelsByArea.get(areaId).add(level);
            if (level === 'red') {
              const lvlAt = Date.parse(entry?.createdAt);
              const safeLvlAt = Number.isFinite(lvlAt) && lvlAt <= checked + 15000 ? Math.min(lvlAt, checked) : safeStarted;
              elevatedSince.set(areaId, Math.min(elevatedSince.get(areaId) ?? Infinity, safeLvlAt));
            }
          }
        }
      }
    }
    const activeAreaIds = areas.map(([id]) => id).filter(id => active.has(id));
    const startedAt = Object.fromEntries([...active].filter(([, at]) => Number.isFinite(at)).map(([id, at]) => [id, new Date(at).toISOString()]));
    const updatedAtByArea = Object.fromEntries([...updated].filter(([, at]) => Number.isFinite(at) && at > 0).map(([id, at]) => [id, new Date(at).toISOString()]));
    const elevatedAtByArea = Object.fromEntries([...elevatedSince].filter(([, at]) => Number.isFinite(at)).map(([id, at]) => [id, new Date(at).toISOString()]));
    if (!activeAreaIds.length) {
      return {
        ...unknown,
        status: 'no_active_report',
        checkedAt: new Date(checked).toISOString(),
        activeAreaIds: [],
        startedAt,
      };
    }
    const alertTypesByArea = {};
    const alertLevelByArea = {};
    const elevatedByArea = {};
    for (const id of activeAreaIds) {
      const summary = summarizeArea([...(typesByArea.get(id) ?? [])], [...(levelsByArea.get(id) ?? [])]);
      alertTypesByArea[id] = summary.types;
      alertLevelByArea[id] = summary.alertLevel;
      elevatedByArea[id] = summary.elevated;
    }
    const overall = summarizeArea(
      [...new Set(activeAreaIds.flatMap(id => alertTypesByArea[id]))],
      activeAreaIds.flatMap(id => [...(levelsByArea.get(id) ?? [])]),
    );
    return {
      ...unknown,
      status: 'alert',
      checkedAt: new Date(checked).toISOString(),
      activeAreaIds,
      startedAt,
      updatedAtByArea,
      elevatedAtByArea,
      alertTypes: overall.types,
      alertLevel: overall.alertLevel,
      elevated: overall.elevated,
      alertTypesByArea,
      alertLevelByArea,
      elevatedByArea,
    };
  } catch {
    return unknown;
  }
}

export async function officialHistory(token, area, date, {request = fetch, now = Date.now} = {}) {
  const path = date ? '/alerts/dateHistory?date=' + date.replaceAll('-', '') : '/alerts/regionHistory?regionId=' + area;
  const unavailable = {status: 'unavailable', events: []};
  if (!isOfficialArea(area) || (date && (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || date < '2022-02-24' || Date.parse(date) > now() + 86400000))) return unavailable;
  try {
    const response = await providerRequest(token, path, request);
    if (!response.ok) return unavailable;
    const payload = await response.json();
    if (!Array.isArray(payload)) return unavailable;
    const list = date ? payload : payload.find(row => row?.regionId === area)?.alarms;
    if (!Array.isArray(list)) return unavailable;
    const events = new Map();
    for (const entry of list) {
      if (entry?.regionId !== area || !CIVIL_ALERT_TYPES.has(entry.alertType)) continue;
      const start = Date.parse(entry.startDate), end = Date.parse(entry.endDate);
      if (!Number.isFinite(start) || start > now()) continue;
      if (entry.isContinue !== true && (!Number.isFinite(end) || end <= start || end > now())) continue;
      events.set(start, {startAt: new Date(start).toISOString(), endAt: entry.isContinue === true ? null : new Date(end).toISOString()});
    }
    const oldest = Math.min(...list.map(entry => Date.parse(entry?.startDate)).filter(Number.isFinite));
    return {status: 'available', events: [...events.values()].sort((a, b) => b.startAt.localeCompare(a.startAt)), limited: !date && list.length >= 25, since: Number.isFinite(oldest) ? new Date(oldest).toISOString() : null};
  } catch {
    return unavailable;
  }
}

export async function officialActionIndex(token, request = fetch) {
  try {
    const response = await providerRequest(token, '/alerts/status', request);
    if (!response.ok) return null;
    const {lastActionIndex} = await response.json();
    return Number.isSafeInteger(lastActionIndex) && lastActionIndex >= 0 ? lastActionIndex : null;
  } catch {
    return null;
  }
}

export async function officialAreas(token, request = fetch) {
  try {
    const response = await providerRequest(token, '/regions', request);
    if (!response.ok) return null;
    const {states} = await response.json();
    const oblast = states.find(row => row?.regionId === '18');
    const districts = oblast.regionChildIds.filter(row => isOfficialArea(row?.regionId));
    const city = districts.find(row => row.regionId === '104').regionChildIds.find(row => row?.regionId === '964');
    return [city, ...districts, oblast].map(row => ({id: row.regionId, name: row.regionName}));
  } catch {
    return null;
  }
}
