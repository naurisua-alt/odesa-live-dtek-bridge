const areas = [
  ['964', 'Community'],
  ['104', 'District'], ['100', 'District'], ['102', 'District'],
  ['105', 'District'], ['101', 'District'], ['99', 'District'], ['103', 'District'],
  ['18', 'State'],
];
const regionTypes = new Map(areas);
const unknown = {status: 'unknown', source: 'Ukraine Alarm', scope: 'Odesa oblast', checkedAt: null, activeAreaIds: []};

export async function readOfficialAlert(token, {request = fetch, now = Date.now} = {}) {
  if (!token?.trim()) return unknown;
  try {
    const response = await request('https://api.ukrainealarm.com/api/v3/alerts', {
      headers: {Authorization: token.trim(), Accept: 'application/json'},
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return unknown;
    const rows = await response.json();
    const checked = now();
    if (!Array.isArray(rows)) return unknown;

    const active = new Set();
    for (const row of rows) {
      if (!Array.isArray(row?.activeAlerts)) return unknown;
      for (const alert of row.activeAlerts) {
        if (alert?.type !== 'AIR' || !regionTypes.has(alert.regionId)) continue;
        const started = Date.parse(alert.lastUpdate);
        if (alert.regionType !== regionTypes.get(alert.regionId) || !Number.isFinite(started) || started > checked) return unknown;
        active.add(alert.regionId);
      }
    }
    return {
      ...unknown,
      status: active.size ? 'alert' : 'no_active_report',
      checkedAt: new Date(checked).toISOString(),
      activeAreaIds: areas.map(([id]) => id).filter(id => active.has(id)),
    };
  } catch {
    return unknown;
  }
}
