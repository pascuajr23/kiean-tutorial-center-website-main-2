import http from 'node:http';
import {chmod,mkdir,readFile,rename,unlink,writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {resolve,extname,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {BlockList,isIPv6} from 'node:net';
import {loadConfig,publicConfig,validateTeacherRoster,validateBranches,validatePrograms,validateGalleries,validatePaymentQrs} from './lib/config.mjs';
import {DEFAULT_PROGRAMS,DEFAULT_GALLERIES,setPrograms} from './public/shared.mjs';
import {GoogleCalendar} from './lib/calendar.mjs';
import {GoogleOAuth,CENTER_SCOPES} from './lib/google-oauth.mjs';
import {GmailMailer,CENTER_ID} from './lib/mailer.mjs';
import {scheduleBackups,runBackup,listBackups} from './lib/backup.mjs';
import {BookingStore} from './lib/store.mjs';
import {BookingService} from './lib/booking-service.mjs';
import {BookingError,validateAttachments} from './lib/domain.mjs';
// Everything the browser may load lives in public/; server code, tests and config stay outside it.
const root=resolve(dirname(fileURLToPath(import.meta.url)),'public');
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.txt':'text/plain; charset=utf-8','.woff2':'font/woff2','.xml':'application/xml; charset=utf-8'};
const PUBLIC=new Set(['index.html','booking.html','faq.html','payment.html','contact.html','about.html','privacy-policy.html','terms.html','refund-policy.html','cookie-policy.html','consent-form.html','legal.js','robots.txt','sitemap.xml','style.css','booking.css','site.js','booking.js','shared.mjs','ph-areas.mjs','admin.css','admin-responsive.css','admin.js']);
function hasAdminCredentials(req,credentials){
  if(!credentials?.username||!credentials?.password)return false;
  const match=req.headers.authorization?.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if(!match)return false;
  let decoded;try{decoded=Buffer.from(match[1],'base64').toString('utf8');}catch{return false;}
  const separator=decoded.indexOf(':');if(separator<0)return false;
  const username=Buffer.from(decoded.slice(0,separator)),password=Buffer.from(decoded.slice(separator+1));
  const expectedUsername=Buffer.from(credentials.username),expectedPassword=Buffer.from(credentials.password);
  return username.length===expectedUsername.length&&password.length===expectedPassword.length&&timingSafeEqual(username,expectedUsername)&&timingSafeEqual(password,expectedPassword);
}
// Compare secrets in constant time; a length mismatch still compares against itself so timing stays flat.
function sameSecret(given,expected){const a=Buffer.from(String(given??'')),b=Buffer.from(String(expected));return timingSafeEqual(a.length===b.length?a:b,b)&&a.length===b.length;}
// Public "About this website" facts. The release build sets KIEAN_COMMIT and KIEAN_UPDATED; a local copy reads the
// checked-out commit from .git when it can. Nothing about the server or hosting is exposed.
export function siteVersion(env=process.env){
  const version=JSON.parse(readFileSync(new URL('./package.json',import.meta.url),'utf8')).version;
  let commit=env.KIEAN_COMMIT||'';
  if(!commit)try{
    const head=readFileSync(new URL('./.git/HEAD',import.meta.url),'utf8').trim();
    commit=head.startsWith('ref: ')?readFileSync(new URL('./.git/'+head.slice(5),import.meta.url),'utf8').trim():head;
  }catch{}
  const updated=env.KIEAN_UPDATED&&!Number.isNaN(Date.parse(env.KIEAN_UPDATED))?new Date(env.KIEAN_UPDATED).toISOString():null;
  return {version,commit:/^[0-9a-f]{7,40}$/.test(commit)?commit.slice(0,7):null,updated,source:'https://github.com/pascuajr23/kiean-tutorial-center-website-main-2'};
}
const SESSION_MS=8*3600000,MAX_BOOKINGS_IN_FLIGHT=4;
const DEFAULT_TEACHER_ID='teacher-1';
// The visitor's address for rate limits and sign-in lockouts. Behind Cloudflare every request arrives from a Cloudflare
// server, so TRUST_PROXY=cloudflare uses CF-Connecting-IP (lock the server's firewall to Cloudflare so it can't be faked).
// TRUST_PROXY=1 uses the last X-Forwarded-For hop from a plain reverse proxy.
// shortcut: Cloudflare's published ranges (cloudflare.com/ips, Nov 2026); refresh if Cloudflare announces new ones.
const CLOUDFLARE=new BlockList();
for(const cidr of ['173.245.48.0/20','103.21.244.0/22','103.22.200.0/22','103.31.4.0/22','141.101.64.0/18','108.162.192.0/18','190.93.240.0/20','188.114.96.0/20','197.234.240.0/22','198.41.128.0/17','162.158.0.0/15','104.16.0.0/13','104.24.0.0/14','172.64.0.0/13','131.0.72.0/22'])CLOUDFLARE.addSubnet(cidr.split('/')[0],Number(cidr.split('/')[1]),'ipv4');
for(const cidr of ['2400:cb00::/32','2606:4700::/32','2803:f800::/32','2405:b500::/32','2405:8100::/32','2a06:98c0::/29','2c0f:f248::/32'])CLOUDFLARE.addSubnet(cidr.split('/')[0],Number(cidr.split('/')[1]),'ipv6');
const plain=ip=>ip?.replace(/^::ffff:(?=\d+\.)/,'');
const fromCloudflare=ip=>{ip=plain(ip);try{return Boolean(ip)&&CLOUDFLARE.check(ip,isIPv6(ip)?'ipv6':'ipv4');}catch{return false;}};
const MAX_WRITES_PER_HOUR=30,MAX_READS_PER_HOUR=3000,MAX_BOOKINGS_PER_HOUR=6;
// One IPv6 connection owns a whole /64 of addresses, so limits count the /64, not the single address.
export function limitKey(ip){
  if(!isIPv6(ip??''))return ip;
  const [head,tail]=ip.split('::').map(part=>part?part.split(':'):[]);
  const groups=tail?[...head,...Array(Math.max(0,8-head.length-tail.length)).fill('0'),...tail]:head;
  return groups.slice(0,4).map(g=>parseInt(g,16).toString(16)).join(':')+'::/64';
}
export function clientIp(req,mode=process.env.TRUST_PROXY){
  const socket=plain(req.socket.remoteAddress);
  if(mode!=='1'&&mode!=='cloudflare')return socket;
  // The address the reverse proxy (Caddy) saw is the last X-Forwarded-For hop.
  const hop=plain(req.headers['x-forwarded-for']?.split(',').at(-1)?.trim())||socket;
  // CF-Connecting-IP is trusted only when that hop really is Cloudflare, so a direct request cannot fake it.
  if(mode==='cloudflare'&&fromCloudflare(hop))return req.headers['cf-connecting-ip']?.trim()||hop;
  return hop;
}
export function createApp({config,service,store,oauth,calendar,adminCredentials={username:process.env.KIEAN_ADMIN_USER,password:process.env.KIEAN_ADMIN_PASSWORD},configPath,photosDir=resolve(process.env.KIEAN_DATA_DIR||'data','branch-photos'),backupDir=resolve(process.env.KIEAN_DATA_DIR||'data','backups'),uploadsDir=resolve(process.env.KIEAN_DATA_DIR||'data','uploads')}={}){
  // Configs built without programs (tests, older files) use the defaults; the live list is module state in shared.mjs.
  config.programs??=structuredClone(DEFAULT_PROGRAMS);setPrograms(config.programs);
  const rate=new Map();
  const oauthStates=new Map();
  let bookingsInFlight=0;
  const wwwHost=config.publicOrigin&&'www.'+new URL(config.publicOrigin).host;
  const version=siteVersion();
  // shortcut: admin sessions live in memory, so a server restart signs staff out; move to SQLite if that matters.
  const sessions=new Map();
  const sessionOf=req=>{const token=req.headers.cookie?.match(/(?:^|;\s*)kiean_admin=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];if(!token)return null;if(sessions.get(token)>Date.now())return token;sessions.delete(token);return null;};
  // Signed in through the sign-in page (cookie), or Basic auth for scripts and tests.
  const isAdmin=req=>Boolean(sessionOf(req))||hasAdminCredentials(req,adminCredentials);
  const cookieFlags=`Path=/; HttpOnly; SameSite=Strict${config?.publicOrigin?.startsWith('https:')?'; Secure':''}`;
  // Failed admin sign-ins per address: {count, since}. Ten inside 15 minutes locks that address until the window ends.
  const failures=new Map(),FAIL_WINDOW=15*60000,FAIL_LIMIT=10;
  const lockedOut=ip=>{const f=failures.get(ip);if(f&&Date.now()-f.since>FAIL_WINDOW){failures.delete(ip);return false;}return Boolean(f&&f.count>=FAIL_LIMIT);};
  const noteFailure=ip=>{const f=failures.get(ip);if(!f||Date.now()-f.since>FAIL_WINDOW)failures.set(ip,{count:1,since:Date.now()});else f.count++;};
  const timer=setInterval(()=>{for(const [ip,f]of failures)if(Date.now()-f.since>FAIL_WINDOW)failures.delete(ip);for(const [ip,r]of rate)if(Date.now()-r.since>3600000)rate.delete(ip);for(const [t,exp]of sessions)if(exp<=Date.now())sessions.delete(t);},60000);timer.unref();
  const server=http.createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','DENY');res.setHeader('Permissions-Policy','camera=(), microphone=(), payment=(), usb=(), interest-cohort=(), geolocation=(self)');res.setHeader('Cross-Origin-Opener-Policy','same-origin');
    if(config?.publicOrigin?.startsWith('https:'))res.setHeader('Strict-Transport-Security','max-age=31536000; includeSubDomains');res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self' https://nominatim.openstreetmap.org; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");
    const json=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(body));};
    try{
      const url=new URL(req.url,'http://localhost'),ip=limitKey(clientIp(req));
      // Forms are accepted only from publicOrigin, so visitors on the www address move there first.
      if(wwwHost&&req.headers.host===wwwHost){res.writeHead(301,{'Location':config.publicOrigin+url.pathname+url.search});res.end();return;}
      // Wrong admin passwords (sign-in form or Authorization header) lock that address out for 15 minutes after 10 tries.
      const adminPath=url.pathname==='/admin'||url.pathname.startsWith('/api/admin/')||url.pathname==='/api/center/google/connect';
      if(adminPath&&lockedOut(ip)&&!sessionOf(req))throw new BookingError('Too many sign-in attempts. Please wait 15 minutes and try again.',429);
      if(adminPath&&req.headers.authorization&&!hasAdminCredentials(req,adminCredentials))noteFailure(ip);
      // Container health check: no database work, no rate limit.
      if(url.pathname==='/healthz'){res.writeHead(200,{'Content-Type':'text/plain','Cache-Control':'no-store'});res.end('ok');return;}
      if(url.pathname==='/admin'){
        if(!['GET','HEAD'].includes(req.method))throw new BookingError('Method not allowed.',405);
        if(!adminCredentials.username||!adminCredentials.password)throw new BookingError('Admin sign-in is not configured on this server.',503);
        if(!isAdmin(req)){
          // Fixed message only (never echo request input into the page).
          const page=(await readFile(resolve(root,'admin-login.html'),'utf8')).replace('<!--ERROR-->',url.searchParams.get('error')==='1'?'<p class="admin-message" data-kind="error" role="alert">That username or password is not right. Please try again.</p>':url.searchParams.get('signedout')==='1'?'<p class="admin-message" data-kind="success" role="status">You have signed out.</p>':'');
          res.writeHead(401,{'Content-Type':'text/html; charset=utf-8'});res.end(req.method==='HEAD'?undefined:page);return;
        }
        if(config.preview)throw new BookingError('Teacher management is available only in live mode.',503);
        const page=await readFile(resolve(root,'admin.html'));res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(req.method==='HEAD'?undefined:page);return;
      }
      if(url.pathname.startsWith('/api/')){
        if(!['GET','POST'].includes(req.method))throw new BookingError('Method not allowed.',405);
        const now=Date.now();let bucket=rate.get(ip);if(!bucket||now-bucket.since>3600000){bucket={since:now,reads:0,writes:0,booked:0};rate.set(ip,bucket);}
        const field=req.method==='POST'?'writes':'reads';bucket[field]++;
        // Signed-in admins save settings repeatedly, and sign-in has its own wrong-password lockout, so neither spends the
        // booking allowance. Limits are per address and generous because families on mobile data share carrier addresses.
        if(url.pathname==='/api/admin/login'||url.pathname.startsWith('/api/admin/')&&isAdmin(req))bucket[field]--;
        else if(bucket[field]>(field==='writes'?MAX_WRITES_PER_HOUR:MAX_READS_PER_HOUR)){
          if(bucket[field]===(field==='writes'?MAX_WRITES_PER_HOUR:MAX_READS_PER_HOUR)+1)console.warn(`Rate limit reached for one address (${field}).`);
          throw new BookingError('Too many requests. Please wait before trying again.',429);
        }
        if(req.method==='POST'&&(url.pathname==='/api/admin/login'||url.pathname==='/api/admin/logout')){
          if(!adminCredentials.username||!adminCredentials.password)throw new BookingError('Admin sign-in is not configured on this server.',503);
          if(req.headers.origin!==config.publicOrigin)throw new BookingError('Sign in from the KieAn website.',403);
          if(url.pathname==='/api/admin/logout'){
            const token=sessionOf(req);if(token)sessions.delete(token);
            res.writeHead(303,{'Location':'/admin?signedout=1','Set-Cookie':`kiean_admin=; ${cookieFlags}; Max-Age=0`});res.end();return;
          }
          const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>2000)throw new BookingError('Sign-in details are too long.',413);chunks.push(chunk);}
          const form=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
          // Check both fields every time (bitwise &) so a wrong username takes as long as a wrong password.
          if(sameSecret((form.get('username')||'').trim(),adminCredentials.username)&sameSecret(form.get('password'),adminCredentials.password)){
            const token=randomBytes(32).toString('base64url');sessions.set(token,Date.now()+SESSION_MS);
            failures.delete(ip);
            res.writeHead(303,{'Location':'/admin','Set-Cookie':`kiean_admin=${token}; ${cookieFlags}; Max-Age=${SESSION_MS/1000}`});res.end();return;
          }
          noteFailure(ip);
          res.writeHead(303,{'Location':'/admin?error=1'});res.end();return;
        }
        const adminApi=url.pathname==='/api/admin/teachers'||url.pathname==='/api/admin/branches'||url.pathname==='/api/admin/programs'||url.pathname==='/api/admin/galleries'||url.pathname==='/api/admin/payment-qrs'||url.pathname==='/api/admin/branch-photos'||url.pathname==='/api/admin/backups'||url.pathname.startsWith('/api/admin/backups/')||url.pathname==='/api/admin/bookings';
        if(adminApi){
          if(config.preview)throw new BookingError('Teacher management is available only in live mode.',503);
          if(!adminCredentials.username||!adminCredentials.password)throw new BookingError('Admin sign-in is not configured on this server.',503);
          if(!isAdmin(req))throw new BookingError('Your admin session has ended. Please sign in again.',401);
          if(req.method==='POST'&&req.headers.origin!==config.publicOrigin)throw new BookingError('Settings must be saved from the KieAn website.',403);
        }
        const readJson=async limit=>{
          if(!req.headers['content-type']?.startsWith('application/json'))throw new BookingError('JSON is required.',415);
          const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw new BookingError('The upload is too large.',413);chunks.push(chunk);}
          let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new BookingError('Invalid data.');}
          if(!body||typeof body!=='object'||Array.isArray(body))throw new BookingError('Invalid data.');
          return body;
        };
        // Save config.json atomically (write a temp file, then rename) so a crash never leaves it half-written.
        const saveConfig=async changes=>{
          const file=config.configFile||configPath;
          if(!file)throw new BookingError('The live configuration file path is unavailable.',503);
          const persisted={...config,...changes};delete persisted.preview;delete persisted.port;delete persisted.configFile;
          const temporary=`${file}.${randomUUID()}.tmp`;
          try{await writeFile(temporary,JSON.stringify(persisted,null,2)+'\n',{flag:'wx',mode:0o600});await chmod(temporary,0o600);await rename(temporary,file);}
          catch(error){await unlink(temporary).catch(()=>{});throw error;}
          Object.assign(config,changes);
        };
        // Every admin save replaces a whole list. The page sends back the revision it loaded, so a save from an old page
        // cannot undo what someone else saved since.
        const lists=()=>({teachers:config.teachers,branches:config.branches,programs:config.programs,galleries:config.galleries||DEFAULT_GALLERIES,paymentQrs:config.paymentQrs||[]});
        const revisions=(...names)=>({revisions:Object.fromEntries(names.map(name=>[name,createHash('sha256').update(JSON.stringify(lists()[name])).digest('hex').slice(0,16)]))});
        const checkRevision=(name,body)=>{if(body.revision!==undefined&&body.revision!==revisions(name).revisions[name])throw new BookingError('Someone else changed these settings after you opened this page, so nothing was saved. Reload the page and make your change again.',409);};
        // Deleting is a deliberate second step: the saved item must already be disabled, only one goes per save,
        // and the request must carry its exact name as typed by the admin. Anything else is refused.
        // New bookable programs and new locations go to teacher-1 by default, so they can be booked right away.
        const withGoogle=list=>list.map(t=>({...t,googleConnected:Boolean(store?.hasGoogleToken(t.id))}));
        const withDefaultTeacher=({programs=[],branches=[]})=>config.teachers.map(t=>t.id!==DEFAULT_TEACHER_ID?t:{...t,
          programs:[...new Set([...t.programs,...programs.map(p=>p.id)])],
          branches:[...new Set([...t.branches,...branches.map(b=>b.id)])],
          // Class programs need their own class period; Mon–Fri 8 AM–5 PM, 10 seats, until the admin edits it.
          weekly:programs.some(p=>p.group)?Object.fromEntries([0,1,2,3,4,5,6].map(d=>[d,[...(t.weekly[d]||[]),...(d>=1&&d<=5?programs.filter(p=>p.group).map(p=>['08:00','17:00',p.id,10]):[])]]).filter(([,r])=>r.length)):t.weekly});
        const checkRemoval=(kind,current,next,remove,toggle='Accepting bookings',state='accepting bookings')=>{
          const ids=new Set(next.map(x=>x.id)),removed=current.filter(x=>!ids.has(x.id));
          if(!removed.length)return null;
          if(removed.length>1)throw new BookingError(`Delete one ${kind} at a time.`,409);
          const [item]=removed;
          if(item.available!==false)throw new BookingError(`${item.name} is still ${state}. Turn off “${toggle}” and save first; only disabled ${kind}s can be deleted.`,409);
          if(typeof remove?.id!=='string'||remove.id!==item.id||remove.name!==item.name)throw new BookingError(`To delete ${item.name}, type its exact name.`,409);
          return item;
        };
        if(url.pathname==='/api/admin/branches'){
          if(req.method==='GET'){json(200,{branches:config.branches,...revisions('branches')});return;}
          const body=await readJson(200000);checkRevision('branches',body);
          let branches;try{branches=validateBranches(body?.branches,config.paymentQrs||[]);}catch(error){throw new BookingError(error.message);}
          const gone=checkRemoval('location',config.branches,branches,body.remove);
          if(gone&&config.teachers.some(t=>t.branches.includes(gone.id)))throw new BookingError(`${gone.name} still has teachers. Move them to another location first.`,409);
          const teachers=withDefaultTeacher({branches:branches.filter(b=>!config.branches.some(x=>x.id===b.id))});
          try{validateTeacherRoster(structuredClone(teachers),branches);}catch(error){throw new BookingError(error.message,409);}
          await saveConfig({branches,teachers});json(200,{branches,teachers:withGoogle(teachers),...revisions('branches','teachers')});return;
        }
        if(url.pathname==='/api/admin/programs'){
          if(req.method==='GET'){json(200,{programs:config.programs,...revisions('programs')});return;}
          const body=await readJson(300000);checkRevision('programs',body);
          let programs;try{programs=validatePrograms(body?.programs,config.programs);}catch(error){throw new BookingError(error.message);}
          const gone=checkRemoval('program',config.programs,programs,body.remove);
          if(gone&&(config.branches.some(b=>b.programs.includes(gone.id))||config.teachers.some(t=>t.programs.includes(gone.id)||Object.values(t.weekly).flat().some(range=>range[2]===gone.id))))throw new BookingError(`${gone.name} is still offered by a teacher or location. Remove it there first.`,409);
          // Teachers and locations must still be valid with the new list before it replaces the live one.
          setPrograms(programs);
          const teachers=withDefaultTeacher({programs:programs.filter(p=>p.mode&&!config.programs.some(x=>x.id===p.id))});
          try{validateBranches(config.branches,config.paymentQrs||[]);validateTeacherRoster(structuredClone(teachers),config.branches);await saveConfig({programs,teachers});}
          catch(error){setPrograms(config.programs);throw error instanceof BookingError||!error.code?new BookingError(error.message,409):error;}
          json(200,{programs,teachers:withGoogle(config.teachers),...revisions('programs','teachers')});return;
        }
        if(url.pathname==='/api/admin/bookings'){
          if(!service)throw new BookingError('Bookings need the booking database.',503);
          if(req.method==='GET'){json(200,{bookings:service.list()});return;}
          const body=await readJson(20000),notify=body.notify===true;
          if(body.action==='cancel'){json(200,await service.cancel(body.id,{notify}));return;}
          if(body.action==='reschedule'){json(200,await service.reschedule(body.id,{dates:body.dates,time:body.time,notify}));return;}
          if(body.action==='clear'){
            // A bulk clear needs the typed teacher name, or "all teachers", like other deletes.
            const teacher=body.teacher===null?null:config.teachers.find(t=>t.id===body.teacher);
            if(teacher===undefined||body.confirm!==(teacher?teacher.name:'all teachers'))throw new BookingError('Type the name exactly to clear these bookings.',409);
            json(200,await service.clear(teacher?.id??null,{notify}));return;
          }
          throw new BookingError('Invalid data.');
        }
        if(url.pathname==='/api/admin/backups'){
          if(req.method==='POST'){
            if(!store)throw new BookingError('Backups need the booking database.',503);
            runBackup({store,configFile:configPath||config.configFile,photosDir,uploadsDir,dir:backupDir});
          }else if(req.method!=='GET')throw new BookingError('Method not allowed.',405);
          json(200,{backups:listBackups(backupDir),keepDays:14});return;
        }
        const backupFile=url.pathname.match(/^\/api\/admin\/backups\/(\d{4}-\d{2}-\d{2})\/(bookings\.sqlite|config\.json)$/);
        if(url.pathname.startsWith('/api/admin/backups/')){
          if(!backupFile||req.method!=='GET')throw new BookingError('Backup file not found.',404);
          let data;try{data=await readFile(resolve(backupDir,backupFile[1],backupFile[2]));}catch{throw new BookingError('Backup file not found.',404);}
          res.writeHead(200,{'Content-Type':backupFile[2].endsWith('.json')?'application/json':'application/vnd.sqlite3','Content-Disposition':`attachment; filename="kiean-${backupFile[1]}-${backupFile[2]}"`,'Cache-Control':'no-store'});res.end(data);return;
        }
        if(url.pathname==='/api/admin/payment-qrs'){
          if(req.method==='GET'){json(200,{paymentQrs:config.paymentQrs||[]});return;}
          const body=await readJson(100000);checkRevision('paymentQrs',body);
          let paymentQrs;try{paymentQrs=validatePaymentQrs(body?.paymentQrs);}catch(error){throw new BookingError(error.message);}
          const gone=checkRemoval('payment QR',config.paymentQrs||[],paymentQrs,body.remove,'Show on booking page','shown on the booking page');
          if(gone){const used=config.branches.filter(b=>b.paymentQrs?.includes(gone.id)).map(b=>b.name);if(used.length)throw new BookingError(`${gone.name} is still assigned to ${used.join(', ')}. Remove it from those locations first.`,409);}
          await saveConfig({paymentQrs});json(200,{paymentQrs,...revisions('paymentQrs')});return;
        }
        if(url.pathname==='/api/admin/galleries'){
          if(req.method==='GET'){json(200,{galleries:config.galleries||DEFAULT_GALLERIES});return;}
          const body=await readJson(100000);checkRevision('galleries',body);
          let galleries;try{galleries=validateGalleries(body?.galleries);}catch(error){throw new BookingError(error.message);}
          await saveConfig({galleries});json(200,{galleries,...revisions('galleries')});return;
        }
        if(url.pathname==='/api/admin/branch-photos'&&req.method==='POST'){
          // Same checks as booking attachments: real JPG/PNG/WebP, 5 MB at most (PDFs refused).
          const body=await readJson(7500000);
          let file;try{[file]=validateAttachments([{kind:'request',name:'photo',type:body?.type,data:body?.data}]);}catch(error){throw new BookingError(error.message,error.status);}
          if(!file||file.type==='application/pdf')throw new BookingError('Photos must be JPG, PNG or WebP images.');
          const name=`${randomBytes(12).toString('hex')}.${{'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[file.type]}`;
          await mkdir(photosDir,{recursive:true,mode:0o700});await writeFile(resolve(photosDir,name),file.data,{flag:'wx',mode:0o600});
          json(200,{path:`branch-photos/${name}`});return;
        }
        if(url.pathname==='/api/admin/teachers'){
          if(req.method==='GET'){
            json(200,{programs:config.programs,galleries:config.galleries||DEFAULT_GALLERIES,paymentQrs:config.paymentQrs||[],branches:config.branches,teachers:config.teachers.map(t=>({...t,googleConnected:Boolean(store?.hasGoogleToken(t.id))})),center:{email:config.centerEmail||null,connected:Boolean(store?.hasGoogleToken(CENTER_ID))},...revisions('teachers','branches','programs','galleries','paymentQrs')});return;
          }
          const body=await readJson(100000);checkRevision('teachers',body);
          if(!Array.isArray(body?.teachers))throw new BookingError('A teacher list is required.');
          let teachers;try{teachers=validateTeacherRoster(body.teachers.map(({id,name,bio,googleEmail,available,programs,branches,weekly,blackoutDates})=>({id,name,bio,googleEmail,available,programs,branches,weekly,blackoutDates})),config.branches);}catch(error){throw new BookingError(error.message);}
          const nextById=new Map(teachers.map(t=>[t.id,t]));
          const gone=checkRemoval('teacher',config.teachers,teachers,body.remove);
          // Keep a teacher who still has upcoming sessions: their bookings and calendar events depend on the record.
          if(gone&&store?.busy(gone.id,new Date().toISOString(),'9999-12-31T00:00:00.000Z').length)throw new BookingError(`${gone.name} still has upcoming sessions. Keep the teacher disabled until those sessions are over.`,409);
          for(const current of config.teachers){
            const next=nextById.get(current.id);
            if(!next)continue;
            const linked=store?.googleToken(current.id);
            if(linked&&linked.email!==next.googleEmail.toLowerCase())throw new BookingError('A connected teacher Google email cannot be changed. Reconnect or contact support first.',409);
          }
          await saveConfig({teachers});
          if(gone)store?.deleteGoogleToken(gone.id);
          json(200,{teachers:withGoogle(teachers),...revisions('teachers')});return;
        }
        if(req.method==='GET'&&url.pathname==='/api/config'){json(200,publicConfig(config,store));return;}
        if(req.method==='GET'&&url.pathname==='/api/version'){json(200,version);return;}
        if(req.method==='GET'&&url.pathname==='/api/google/callback'){
          const state=url.searchParams.get('state');
          const cookie=req.headers.cookie?.match(/(?:^|;\s*)kiean_oauth_state=([A-Za-z0-9_-]+)/)?.[1];
          const pending=state&&oauthStates.get(state);
          oauthStates.delete(state);
          const clearCookie='kiean_oauth_state=; Path=/api/google/callback; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
          const finish=(message,status=200)=>{res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Set-Cookie':clearCookie,'Cache-Control':'no-store'});res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Google Calendar connection</title><body><main><h1>Google Calendar connection</h1><p>${message}</p></main></body></html>`);};
          if(!state||cookie!==state||!pending||pending.expires<Date.now()){finish('This connection link expired or could not be verified. Start again from the teacher connection link.',400);return;}
          if(url.searchParams.has('error')){finish('Google authorization was not completed. Start again if you want to connect this calendar.',400);return;}
          const teacher=pending.teacherId===CENTER_ID?(config.centerEmail&&{id:CENTER_ID,googleEmail:config.centerEmail}):config.teachers.find(t=>t.id===pending.teacherId),code=url.searchParams.get('code');
          if(!teacher||!code){finish('Google did not return a valid authorization. Start again from the teacher connection link.',400);return;}
          try{
            const linked=await oauth.exchange(code,pending.codeVerifier);
            if(linked.email!==teacher.googleEmail.toLowerCase()){finish('The signed-in Google account does not match the email configured for this teacher.',403);return;}
            if(!linked.refreshToken)throw new Error('Google did not issue offline access. Revoke the existing KieAn connection and try again.');
            store.saveGoogleToken(teacher.id,linked.email,linked.refreshToken);
            calendar?.clearToken(teacher.id);
            finish(teacher.id===CENTER_ID?'Center Google account is connected. Booking emails and online invitations will come from this account. You can close this page.':'Google Calendar access is connected. You can close this page.');
          }catch(error){console.error('Google OAuth callback failed:',error.message);finish('The Google connection could not be completed. Check the server configuration and try again.',503);}
          return;
        }
        const connect=url.pathname.match(/^\/api\/teachers\/([a-z0-9-]+)\/google\/connect$/),connectCenter=url.pathname==='/api/center/google/connect';
        if(req.method==='GET'&&(connect||connectCenter)){
          if(config.preview||!oauth||!store)throw new BookingError('Google Calendar connection is available only in live mode.',503);
          if(connectCenter){
            if(!isAdmin(req)){res.writeHead(303,{'Location':'/admin'});res.end();return;}
            if(!config.centerEmail)throw new BookingError('Set centerEmail in the configuration first.',503);
          }
          const teacher=connectCenter?{id:CENTER_ID}:config.teachers.find(t=>t.id===connect[1]);
          if(!teacher)throw new BookingError('Teacher not found.',404);
          for(const [key,value]of oauthStates)if(value.expires<Date.now())oauthStates.delete(key);
          // Anonymous teacher links get 5 pending links per address and share the 1000 cap; the admin's center link always works.
          if(!connectCenter){let mine=0;for(const value of oauthStates.values())if(value.ip===ip)mine++;if(mine>=5||oauthStates.size>=1000)throw new BookingError('Too many connection requests. Try again shortly.',429);}
          const state=randomBytes(32).toString('base64url'),codeVerifier=randomBytes(32).toString('base64url');oauthStates.set(state,{teacherId:teacher.id,codeVerifier,expires:Date.now()+600000,ip});
          res.writeHead(302,{'Location':oauth.authorizationUrl(state,codeVerifier,connectCenter?CENTER_SCOPES:undefined),'Set-Cookie':`kiean_oauth_state=${state}; Path=/api/google/callback; HttpOnly; Secure; SameSite=Lax; Max-Age=600`,'Cache-Control':'no-store'});res.end();return;
        }
        if(req.method==='GET'&&url.pathname==='/api/availability'){
          if(config.preview)throw new BookingError('Live availability is not connected.',503);
          json(200,await service.availability(Object.fromEntries(url.searchParams)));return;
        }
        if(req.method==='POST'&&url.pathname==='/api/bookings'){
          if(config.preview)throw new BookingError('Preview mode does not accept bookings or write to Google Calendar.',503);
          if(req.headers.origin!==config.publicOrigin)throw new BookingError('Booking requests must come from the KieAn website.',403);
          if(!req.headers['content-type']?.startsWith('application/json'))throw new BookingError('JSON is required.',415);
          // Each booking body can hold ~21 MB several times over in memory, so only a few are processed at once.
          if(bookingsInFlight>=MAX_BOOKINGS_IN_FLIGHT)throw new BookingError('The booking system is busy. Please try again in a minute.',503);
          bookingsInFlight++;let release=false;
          try{
            const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>21000000)throw new BookingError('Submission is too large. Attachments must total about 15 MB or less.',413);chunks.push(chunk);}
            let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new BookingError('Invalid submission.');}
            if(!body||typeof body!=='object'||Array.isArray(body))throw new BookingError('Invalid submission.');
            // Confirmed bookings have a lower limit than tries, so one visitor cannot fill the calendar. A repeat of a request
            // already received (its answer was lost) only fetches that answer, so it is neither limited nor counted.
            if(!(typeof body.requestId==='string'&&store?.existing(body.requestId))){
              if(bucket.booked>=MAX_BOOKINGS_PER_HOUR)throw new BookingError('Too many bookings were made from this connection in the last hour. Please try again later or message the center.',429);
              bucket.booked++;release=true;
            }
            const result=await service.book(body);release=false;json(200,result);return;
          }finally{bookingsInFlight--;if(release)bucket.booked--;}
        }
        throw new BookingError('Not found.',404);
      }
      if(!['GET','HEAD'].includes(req.method))throw new BookingError('Method not allowed.',405);
      // Clean page URLs: /booking serves booking.html; old .html addresses redirect permanently.
      const SLUGS=['booking','faq','payment','contact','about','privacy-policy','terms','refund-policy','cookie-policy','consent-form'];
      const PAGES={'':'index.html',...Object.fromEntries(SLUGS.map(s=>[s,s+'.html']))},CLEAN={'index.html':'/',...Object.fromEntries(SLUGS.map(s=>[s+'.html','/'+s]))};
      let path;try{path=decodeURIComponent(url.pathname).replace(/^\//,'');}catch{throw new BookingError('Not found.',404);}
      if(CLEAN[path]){res.writeHead(301,{'Location':CLEAN[path]+url.search,'Cache-Control':'no-store'});res.end();return;}
      const name=PAGES[path]??path;
      // Photos uploaded in /admin live in the data folder; random names, so they can be cached for good.
      if(/^branch-photos\/[a-f0-9]{24}\.(jpg|png|webp)$/.test(name)){
        const photo=await readFile(resolve(photosDir,name.slice('branch-photos/'.length)));
        res.writeHead(200,{'Content-Type':types[extname(name)],'Cache-Control':'public, max-age=31536000, immutable'});res.end(req.method==='HEAD'?undefined:photo);return;
      }
      // Serve explicit public files only. Never expose configuration, credentials or SQLite.
      if(!PUBLIC.has(name)&&!/^assets\/(fonts\/)?[a-zA-Z0-9_-]+\.(png|jpe?g|webp|woff2)$/.test(name))throw new BookingError('Not found.',404);
      // Images can be cached for a week; CSS/JS linked with ?v= are versioned, so cache them long. Pages stay uncached.
      const cache=name.startsWith('assets/fonts/')?'public, max-age=31536000, immutable':name.startsWith('assets/')?'public, max-age=604800':/\.(css|js|mjs)$/.test(name)?(url.searchParams.has('v')?'public, max-age=31536000, immutable':'no-cache'):'no-store';
      const content=await readFile(resolve(root,name));res.writeHead(200,{'Content-Type':types[extname(name)]||'application/octet-stream','Cache-Control':cache});res.end(req.method==='HEAD'?undefined:content);
    }catch(error){
      if(res.headersSent){res.end();return;}
      // Unknown pages get the friendly 404 page; API callers keep JSON errors.
      const missing=(error instanceof BookingError&&error.status===404)||error.code==='ENOENT';
      if(missing&&!req.url.startsWith('/api/')&&['GET','HEAD'].includes(req.method)){
        const page=await readFile(resolve(root,'404.html')).catch(()=>null);
        if(page){res.writeHead(404,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(req.method==='HEAD'?undefined:page);return;}
      }
      // The /admin page shows its errors (not configured, too many attempts) on the sign-in page, not as raw JSON.
      if(error instanceof BookingError&&req.url.split('?')[0]==='/admin'&&['GET','HEAD'].includes(req.method)){
        const page=await readFile(resolve(root,'admin-login.html'),'utf8').catch(()=>null);
        if(page){const text=error.message.replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));res.writeHead(error.status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(req.method==='HEAD'?undefined:page.replace('<!--ERROR-->',`<p class="admin-message" data-kind="error" role="alert">${text}</p>`));return;}
      }
      if(error instanceof BookingError)json(error.status,{error:error.message,...error.details});
      else if(error.code==='ENOENT')json(404,{error:'Not found.'});
      else {console.error('Request failed:',error.name,error.status||'internal');json(503,{error:'Booking is temporarily unavailable. Please try again or contact the center.'});}
    }
  });
  server.requestTimeout=300000;server.on('close',()=>clearInterval(timer));return server;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.umask(0o077);
  const config=loadConfig();
  const store=config.preview?null:new BookingStore(resolve(process.env.KIEAN_DATA_DIR||'data','bookings.sqlite'),{tokenEncryptionKey:process.env.KIEAN_TOKEN_ENCRYPTION_KEY});
  const oauth=config.preview?null:new GoogleOAuth({clientId:process.env.GOOGLE_OAUTH_CLIENT_ID,clientSecret:process.env.GOOGLE_OAUTH_CLIENT_SECRET,redirectUri:`${config.publicOrigin}/api/google/callback`});
  const calendar=config.preview?null:new GoogleCalendar({store,oauth});
  const service=config.preview?null:new BookingService(config,store,calendar,{mailer:new GmailMailer({calendar}),uploadsDir:resolve(process.env.KIEAN_DATA_DIR||'data','uploads')});
  const server=createApp({config,service,store,oauth,calendar});
  if(store)scheduleBackups({store,configFile:config.configFile,photosDir:resolve(process.env.KIEAN_DATA_DIR||'data','branch-photos'),uploadsDir:resolve(process.env.KIEAN_DATA_DIR||'data','uploads'),dir:resolve(process.env.KIEAN_DATA_DIR||'data','backups')});
  server.listen(config.port,process.env.HOST||'127.0.0.1',()=>console.log(`KieAn website listening on http://${process.env.HOST||'127.0.0.1'}:${config.port} (${config.preview?'PREVIEW — no calendar writes':'LIVE'})`));
  const stop=()=>server.close(()=>{store?.close();process.exit(0);});process.on('SIGTERM',stop);process.on('SIGINT',stop);
}
