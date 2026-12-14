import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,chmodSync} from 'node:fs';
import {dirname} from 'node:path';
import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID} from 'node:crypto';
import {BookingError} from './domain.mjs';
import {slotFree} from '../public/shared.mjs';
export class BookingStore {
  constructor(path,{tokenEncryptionKey}={}){
    if(path!==':memory:'){mkdirSync(dirname(path),{recursive:true,mode:0o700});}
    this.db=new DatabaseSync(path);
    if(path!==':memory:')chmodSync(path,0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS bookings(id TEXT PRIMARY KEY,request_key TEXT UNIQUE NOT NULL,digest TEXT NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(booking_id TEXT NOT NULL REFERENCES bookings(id),teacher_id TEXT NOT NULL,start TEXT NOT NULL,end TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS sessions_teacher ON sessions(teacher_id,start,end);
      CREATE TABLE IF NOT EXISTS teacher_google_tokens(teacher_id TEXT PRIMARY KEY,google_email TEXT NOT NULL,iv TEXT NOT NULL,auth_tag TEXT NOT NULL,ciphertext TEXT NOT NULL,updated_at TEXT NOT NULL);`);
    this.tokenEncryptionKey=tokenEncryptionKey?Buffer.from(tokenEncryptionKey,'base64'):null;
    if(this.tokenEncryptionKey&&(this.tokenEncryptionKey.length!==32||this.tokenEncryptionKey.toString('base64')!==tokenEncryptionKey))throw new Error('KIEAN_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
  }
  saveGoogleToken(teacherId,email,refreshToken){
    if(!this.tokenEncryptionKey)throw new Error('Google token encryption is not configured.');
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.tokenEncryptionKey,iv);
    const ciphertext=Buffer.concat([cipher.update(refreshToken,'utf8'),cipher.final()]);
    this.db.prepare(`INSERT INTO teacher_google_tokens VALUES(?,?,?,?,?,?) ON CONFLICT(teacher_id) DO UPDATE SET google_email=excluded.google_email,iv=excluded.iv,auth_tag=excluded.auth_tag,ciphertext=excluded.ciphertext,updated_at=excluded.updated_at`).run(teacherId,email,iv.toString('base64'),cipher.getAuthTag().toString('base64'),ciphertext.toString('base64'),new Date().toISOString());
  }
  googleToken(teacherId){
    if(!this.tokenEncryptionKey)throw new Error('Google token encryption is not configured.');
    const row=this.db.prepare('SELECT * FROM teacher_google_tokens WHERE teacher_id=?').get(teacherId);
    if(!row)return null;
    try{
      const decipher=createDecipheriv('aes-256-gcm',this.tokenEncryptionKey,Buffer.from(row.iv,'base64'));
      decipher.setAuthTag(Buffer.from(row.auth_tag,'base64'));
      return {email:row.google_email,refreshToken:Buffer.concat([decipher.update(Buffer.from(row.ciphertext,'base64')),decipher.final()]).toString('utf8')};
    }catch{throw new Error('Stored Google authorization could not be decrypted.');}
  }
  deleteGoogleToken(teacherId){this.db.prepare('DELETE FROM teacher_google_tokens WHERE teacher_id=?').run(teacherId);}
  hasGoogleToken(teacherId){return Boolean(this.db.prepare('SELECT 1 FROM teacher_google_tokens WHERE teacher_id=?').get(teacherId));}
  digest(body){const copy={...body};delete copy.requestId;return createHash('sha256').update(JSON.stringify(copy)).digest('hex');}
  existing(key){const row=this.db.prepare('SELECT * FROM bookings WHERE request_key=?').get(key);return row?{...JSON.parse(row.payload),status:row.status,digest:row.digest}:null;}
  busy(teacherId,start,end,exceptId=''){return this.db.prepare(`SELECT s.start,s.end,json_extract(b.payload,'$.programId') AS programId FROM sessions s JOIN bookings b ON b.id=s.booking_id WHERE s.teacher_id=? AND s.start<? AND s.end>? AND b.status IN ('pending','review','confirmed') AND b.id<>?`).all(teacherId,end,start,exceptId);}
  reserve(body){
    const digest=this.digest(body);this.db.exec('BEGIN IMMEDIATE');
    try{
      const prior=this.existing(body.requestId);
      if(prior){
        if(prior.digest!==digest)throw new BookingError('This request reference was already used for different details. Return to the dates step and try again.',409);
        this.db.exec('COMMIT');return {booking:prior,existing:true};
      }
      const conflicts=body.sessions.filter(s=>!slotFree(this.busy(body.teacherId,s.start,s.end),Date.parse(s.start),Date.parse(s.end),body.programId,s.seats||1)).map(s=>s.date);
      if(conflicts.length)throw new BookingError('The teacher\'s slot is unavailable for the selected time and date. Please choose a different time or date.',409,{conflicts});
      const id=randomUUID();const booking={...body,id,reference:'KTC-'+id.slice(0,8).toUpperCase(),createdAt:new Date().toISOString()};
      this.db.prepare('INSERT INTO bookings VALUES(?,?,?,?,?,?)').run(id,body.requestId,digest,'pending',JSON.stringify(booking),booking.createdAt);
      const insert=this.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)');for(const s of booking.sessions)insert.run(id,body.teacherId,s.start,s.end);
      this.db.exec('COMMIT');return {booking:{...booking,status:'pending'},existing:false};
    }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
  }
  setStatus(id,status,booking){if(booking){const {status:_,digest,...payload}=booking;this.db.prepare('UPDATE bookings SET status=?,payload=? WHERE id=?').run(status,JSON.stringify(payload),id);}else this.db.prepare('UPDATE bookings SET status=? WHERE id=?').run(status,id);}
  unresolved(){return this.db.prepare("SELECT payload,status FROM bookings WHERE status IN ('pending','review')").all().map(row=>({...JSON.parse(row.payload),status:row.status}));}
  byReference(reference){const row=this.db.prepare("SELECT payload,status FROM bookings WHERE json_extract(payload,'$.reference')=?").get(reference);return row?{...JSON.parse(row.payload),status:row.status}:null;}
  // Admin Bookings screen. shortcut: returns every booking at once; page it when there are thousands.
  allBookings(){return this.db.prepare('SELECT payload,status FROM bookings ORDER BY created_at DESC').all().map(row=>({...JSON.parse(row.payload),status:row.status}));}
  byId(id){const row=this.db.prepare('SELECT payload,status FROM bookings WHERE id=?').get(id);return row?{...JSON.parse(row.payload),status:row.status}:null;}
  // Holds the old and the new times together while the calendar is rewritten, so nobody can take either in between.
  holdSessions(booking,next,changed){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const conflicts=changed.filter(s=>!slotFree(this.busy(booking.teacherId,s.start,s.end,booking.id),Date.parse(s.start),Date.parse(s.end),booking.programId,s.seats||1)).map(s=>s.date);
      if(conflicts.length)throw new BookingError('The teacher already has another booking at that time.',409,{conflicts});
      this.writeSessions(booking,[...booking.sessions,...next]);this.db.exec('COMMIT');
    }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
  }
  writeSessions(booking,sessions){
    this.db.prepare('DELETE FROM sessions WHERE booking_id=?').run(booking.id);
    const insert=this.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)');for(const s of sessions)insert.run(booking.id,booking.teacherId,s.start,s.end);
  }
  close(){this.db.close();}
}
