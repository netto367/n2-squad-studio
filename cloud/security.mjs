import {randomBytes,createHash,createHmac,timingSafeEqual,scryptSync,createCipheriv,createDecipheriv} from 'node:crypto';
export const random=()=>randomBytes(32).toString('base64url');
export const hash=value=>createHash('sha256').update(value).digest('hex');
export const challenge=value=>createHash('sha256').update(value).digest('base64url');
export function equal(a,b){const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);}
export function passwordHash(value){if(!value)return null;if(value.length<8||value.length>128)throw new Error('Use 8 a 128 caracteres na senha.');const salt=randomBytes(16).toString('hex');return salt+':'+scryptSync(value,salt,32).toString('hex');}
export function passwordCheck(value,stored){if(!stored)return true;if(typeof value!=='string'||value.length>128)return false;const [salt,digest]=stored.split(':');return equal(scryptSync(value,salt,32).toString('hex'),digest);}
export function seal(value,key){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv);const data=Buffer.concat([c.update(JSON.stringify(value)),c.final()]);return Buffer.concat([iv,c.getAuthTag(),data]).toString('base64url');}
export function unseal(value,key){const b=Buffer.from(value,'base64url'),d=createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString());}
export function session(value,key){const payload=Buffer.from(JSON.stringify(value)).toString('base64url');return payload+'.'+createHmac('sha256',key).update(payload).digest('base64url');}
export function readSession(cookie,key,now=Date.now()/1000){try{const [p,s]=cookie.split('.');if(!equal(s,createHmac('sha256',key).update(p).digest('base64url')))return null;const v=JSON.parse(Buffer.from(p,'base64url'));return v.exp>now?v:null;}catch{return null;}}
export function httpsOrigin(value){const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash||/^(localhost|127\.|0\.|\[|169\.254\.|10\.|192\.168\.)/.test(u.hostname))throw new Error('Informe o endereço HTTPS do site oficial.');return u.origin;}
