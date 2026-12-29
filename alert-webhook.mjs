import {createHash, verify} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isOfficialArea} from './official-alert.mjs';

const publicKey = readFileSync(new URL('./ukraine-alarm-webhook-public.pem', import.meta.url));
const windowMs = 300000;

export function createAlertWebhook(onEvent, {key = publicKey, now = Date.now} = {}) {
  const seen = new Map();
  return async function receive(req) {
    const signature=req.headers['x-webhook-signature'], timestamp=req.headers['x-webhook-timestamp'];
    const algorithm=req.headers['x-webhook-signature-alg'];
    if (typeof signature!=='string' || !/^[A-Za-z0-9+/]{100,1024}={0,2}$/.test(signature)
      || typeof timestamp!=='string' || !/^\d{10}$/.test(timestamp)
      || typeof algorithm!=='string' || algorithm.toLowerCase()!=='rsa-sha256') return 401;
    const signedAt=Number(timestamp)*1000, checked=now();
    if (signedAt>checked+30000 || checked-signedAt>=windowMs) return 401;
    if (Number(req.headers['content-length'])>16384) return 413;
    let size=0;
    const chunks=[];
    for await (const chunk of req) {
      size+=chunk.length;
      if (size>16384) return 413;
      chunks.push(chunk);
    }
    const body=Buffer.concat(chunks);
    const signed=Buffer.concat([Buffer.from(timestamp+'.'),body]);
    if (!verify('RSA-SHA256',signed,key,Buffer.from(signature,'base64'))) return 401;
    let event;
    try {event=JSON.parse(body.toString('utf8'))} catch {return 400}
    const CIVIL_ALERT_TYPES=new Set(['AIR','ARTILLERY','URBAN_FIGHTS','CHEMICAL','NUCLEAR']);
    const id=String(event?.regionId), created=Date.parse(event?.createdAt);
    if (!isOfficialArea(id) || !CIVIL_ALERT_TYPES.has(event?.alarmType)) return 204;
    if (!Number.isFinite(created) || created>checked+30000 || checked-created>=windowMs || (event.activeAlertLevels!=null && !Array.isArray(event.activeAlertLevels))) return 400;
    for (const [hash,expires] of seen) if (expires<=checked) seen.delete(hash);
    const hash=createHash('sha256').update(body).digest('hex');
    if (seen.has(hash)) return 204;
    if (seen.size>=4096) return 503;
    const levels=Array.isArray(event.activeAlertLevels)?event.activeAlertLevels:[];
    const parsedLevels=levels.map(entry=>typeof entry?.alertLevel==='string'?entry.alertLevel.trim().toLowerCase():'').filter(l=>l==='red'||l==='yellow');
    const upperStatus=String(event.status||'').toUpperCase();
    const isActive=levels.length>0||(event.activeAlertLevels==null&&upperStatus!=='DEACTIVATE');
    const isCleared=levels.length===0&&upperStatus==='DEACTIVATE';
    const alertLevel=parsedLevels.includes('red')?'red':parsedLevels.includes('yellow')?'yellow':(event.alarmType!=='AIR'?'elevated':'standard');
    await onEvent({id,created,active:isActive&&!isCleared,cleared:isCleared,alarmType:event.alarmType,alertLevel});
    seen.set(hash,checked+windowMs);
    return 204;
  };
}
