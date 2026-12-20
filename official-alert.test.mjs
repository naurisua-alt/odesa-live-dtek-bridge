import test from 'node:test';
import assert from 'node:assert/strict';
import {readOfficialAlert} from './official-alert.mjs';

const now = () => Date.parse('2026-12-16T12:00:00Z');
const at = '2026-12-16T10:00:00Z';
const air = (regionId, regionType, extra = {}) => ({regionId, regionType, type: 'AIR', lastUpdate: at, ...extra});
const read = rows => readOfficialAlert('test-token', {
  now,
  request: async (url, {headers}) => {
    assert.equal(url, 'https://api.ukrainealarm.com/api/v3/alerts');
    assert.equal(headers.Authorization, 'test-token');
    return {ok: true, json: async () => rows};
  },
});

test('lists the city and seven districts once, even inside an oblast row', async () => {
  const activeAlerts = [air('964', 'Community'), ...['99','100','101','102','103','104','105'].map(id => air(id, 'District'))];
  const result = await read([{activeAlerts: [...activeAlerts, ...activeAlerts, air('997', 'Community')]}]);
  assert.equal(result.status, 'alert');
  assert.deepEqual(result.activeAreaIds, ['964','104','100','102','105','101','99','103']);
  assert.equal(result.checkedAt, new Date(now()).toISOString());
  assert.equal(Object.hasOwn(result, 'activeAlerts'), false);
});

test('an empty feed is a report, while unusable responses grant no status', async () => {
  assert.equal((await read([])).status, 'no_active_report');
  assert.equal((await read([{activeAlerts: [air('18', 'State')]}])).status, 'alert');
  assert.equal((await read([{activeAlerts: [air('964', 'District')]}])).status, 'unknown');
  assert.equal((await read([{activeAlerts: null}])).checkedAt, null);
  assert.equal((await readOfficialAlert('')).status, 'unknown');
});

test('parses Ukraine Alarm v3 Yellow, Red, and elevated non-AIR threat levels per area and overall', async () => {
  const mixed = await read([{
    activeAlerts: [
      air('964', 'Community', {activeAlertLevels: [{alertLevel: 'Yellow', createdAt: at}]}),
      {regionId: '105', regionType: 'District', type: 'ARTILLERY', lastUpdate: at, activeAlertLevels: [{alertLevel: 'Red', createdAt: at}]},
    ],
  }]);
  assert.equal(mixed.status, 'alert');
  assert.equal(mixed.alertLevel, 'red');
  assert.equal(mixed.elevated, true);
  assert.deepEqual(mixed.alertTypes, ['AIR', 'ARTILLERY']);
  assert.equal(mixed.alertLevelByArea['964'], 'yellow');
  assert.equal(mixed.elevatedByArea['964'], false);
  assert.equal(mixed.alertLevelByArea['105'], 'red');
  assert.equal(mixed.elevatedByArea['105'], true);

  const yellowOnly = await read([{
    activeAlerts: [air('964', 'Community', {activeAlertLevels: [{alertLevel: 'Yellow', createdAt: at}]})],
  }]);
  assert.equal(yellowOnly.alertLevel, 'yellow');
  assert.equal(yellowOnly.elevated, false);
});
