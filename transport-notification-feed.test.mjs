import test from 'node:test';
import assert from 'node:assert/strict';
import {readPublicTransportNotices} from './transport-notification-feed.mjs';

test('public transport feed keeps route types and verified source timestamps', async () => {
  const now = Date.parse('2026-12-28T12:00:00Z');
  const at = new Date(now - 60_000).toISOString();
  const feed = await readPublicTransportNotices({
    clock: () => now,
    fetcher: async url => ({
      ok: true,
      text: async () => url.includes('ewayod')
        ? `<div data-post="ewayod/123"><time datetime="${at}"></time><div class="tgme_widget_message_text">Трамвай №5 затримка руху.</div></div>`
        : `<div data-post="odesacityofficial/44"><time datetime="${at}"></time><div class="tgme_widget_message_text">Електротранспорт Одеси тимчасово не працює.</div></div>`
    })
  });
  assert.equal(feed.status, 'available');
  assert.equal(feed.checkedAt, new Date(now).toISOString());
  assert.deepEqual(feed.sources.ok, ['EasyWay', 'Одеська міськрада']);
  assert.ok(feed.notices.every(notice => Number.isFinite(notice.at)));
  assert.ok(feed.notices.some(notice => notice.routes.some(route => route.type === '0' && route.number === '5')));
  assert.ok(feed.notices.some(notice => notice.citywideElectric));
});
