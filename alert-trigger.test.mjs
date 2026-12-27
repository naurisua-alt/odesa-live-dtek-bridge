import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {signedTriggerHint} from './dtek-lookup.mjs';

test('verified webhook hint is signed for the private dispatcher gateway',()=>{
 const now=Date.parse('2026-12-27T17:25:00Z'),secret='fixture';
 const {body,headers}=signedTriggerHint({id:'104',created:now},secret,now);
 assert.deepEqual(JSON.parse(body),{id:'104',created:'2026-12-27T17:25:00.000Z'});
 assert.equal(headers['x-odesa-timestamp'],String(now));
 assert.equal(headers['x-odesa-signature'],'sha256='+createHmac('sha256',secret).update(String(now)+'.'+body).digest('hex'));
});
