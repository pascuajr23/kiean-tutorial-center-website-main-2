import {paymentQrsFor,addDays,slotsForDay,seatsAt,slotFree,instant,minutes,overlap,manilaDay,bookingHorizon,horizonMonths,MAX_SESSIONS,validDate} from '../public/shared.mjs';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {BookingError,validateBooking,validateAttachments,selectTeacher,validateDates,careBooking} from './domain.mjs';
import {teacherEmail,parentScheduleEmail,changeEmails} from './mailer.mjs';
export function receipt(booking){return {id:booking.id,reference:booking.reference,preview:false,programName:booking.programName,teacherName:booking.teacherName,lessonMinutes:booking.lessonMinutes,time:booking.time,online:booking.branch==='online',rate:booking.rate,total:booking.total,hours:booking.hours,area:booking.area,paid:booking.paid,emailed:!booking.emailFailed?.includes('parent'),sessions:booking.sessions};}
export class BookingService {
  constructor(config,store,calendar,{mailer,uploadsDir}={}){this.config=config;this.store=store;this.calendar=calendar;this.mailer=mailer;this.uploadsDir=uploadsDir;}
  async availability(query,now=new Date()){
    const {teacher,program}=selectTeacher(this.config,query.teacher,query.program,query.branch);
    const today=manilaDay(now),limit=bookingHorizon(today,program,teacher);
    if(typeof query.month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(query.month)||query.month<today.slice(0,7)||query.month>limit.slice(0,7))throw new BookingError(`Choose a month within the next ${horizonMonths(program,teacher)} months.`);
    const selected=query.dates?validateDates(query.dates.split(','),0,now,MAX_SESSIONS,program,teacher):[],{length,periodType}=careBooking(program,query,0);
    const [y,m]=query.month.split('-').map(Number);const first=query.month+'-01',last=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);
    const all=new Set(selected);for(let d=first;d<=last;d=addDays(d,1))all.add(d);
    const days=[...all].sort();const start=instant(days[0],'00:00').toISOString(),end=instant(addDays(days.at(-1),2),'00:00').toISOString();
    // Google events carry no program, so they always block; group class and face-to-face tutorial events are created
    // transparent so a shared slot stays open in Google, while the site's own bookings still block online lessons.
    const busy=[...this.store.busy(teacher.id,start,end),...await this.googleBusy(teacher.id,now)];
    const available={};for(const day of days)available[day]=slotsForDay(teacher,program,day,now,this.config.leadMinutes,length,periodType).filter(t=>{const s=instant(day,t).getTime();return slotFree(busy,s,s+length*60000,program.id,seatsAt(teacher,program,day,t,periodType));});
    return {dates:Object.fromEntries(days.filter(d=>d>=first&&d<=last).map(d=>[d,available[d]])),common:selected.length?available[selected[0]].filter(t=>selected.every(d=>available[d].includes(t))):[]};
  }
  // Availability reads each teacher's whole booking window from Google at most once a minute, shared by every visitor,
  // so anonymous lookups cannot multiply Google calls. book() still re-checks Google uncached before confirming.
  googleBusy(teacherId,now=new Date()){
    const t=Date.now();this.busyCache??=new Map();
    for(const [key,hit]of this.busyCache)if(hit.expires<=t)this.busyCache.delete(key);
    let hit=this.busyCache.get(teacherId);
    if(!hit){
      const today=manilaDay(now);
      const limit=bookingHorizon(today,{mode:'online'});
      hit={expires:t+60000,value:this.calendar.busy(teacherId,instant(today,'00:00').toISOString(),instant(addDays(limit,2),'00:00').toISOString())};
      hit.value.catch(()=>this.busyCache.delete(teacherId));this.busyCache.set(teacherId,hit);
    }
    return hit.value;
  }
  async book(body,now=new Date()){
    const files=validateAttachments(body.attachments);
    const valid={...validateBooking(body,this.config,now),paid:files.some(f=>f.kind==='receipt'),attachments:files.map(({data,...meta})=>meta)};
    const {booking,existing}=this.store.reserve(valid);
    if(existing){
      if(booking.status==='confirmed')return receipt(booking);
      if(booking.status==='failed'||booking.status==='cancelled')throw new BookingError('This attempt was not confirmed. Return to the dates step and choose your time again to submit a new request.',409);
      // The same request sent again while the first copy is still confirming (a retry on slow data): nothing is wrong yet.
      if(booking.status==='pending')throw new BookingError('Your booking is still being confirmed. Wait a moment, then press Confirm again to see it.',409,{reference:booking.reference});
      throw new BookingError('This request is awaiting calendar verification. Please contact the center before making another booking.',409,{reference:booking.reference});
    }
    let calendarWriteStarted=false;
    try{
      // Uploads are kept while the booking may still be confirmed; a cleanly failed booking deletes them (the parent re-uploads).
      if(this.uploadsDir&&files.length){const dir=join(this.uploadsDir,booking.id);await mkdir(dir,{recursive:true,mode:0o700});await Promise.all(files.map((f,i)=>writeFile(join(dir,`${i+1}-${f.kind}-${f.name}`),f.data,{mode:0o600})));}
      const busy=await this.calendar.busy(booking.teacherId,booking.sessions[0].start,booking.sessions.at(-1).end);
      const conflicts=booking.sessions.filter(s=>busy.some(b=>overlap(Date.parse(s.start),Date.parse(s.end),Date.parse(b.start),Date.parse(b.end)))).map(s=>s.date);
      if(conflicts.length)throw new BookingError('The teacher\'s slot is unavailable for the selected time and date. Please choose a different time or date.',409,{conflicts});
      calendarWriteStarted=true;
      if(booking.branch==='online'){
        const invite=await this.calendar.createInvite(booking);
        if(!invite.hangoutLink)throw new BookingError('Google Meet could not be created. No sessions were confirmed. Please try again.',503);
        booking.meetLink=invite.hangoutLink;for(const session of booking.sessions)session.meetLink=invite.hangoutLink;
      }
      // Five calendar writes at a time keep a 20-session booking quick without tripping Google's per-user limits. Each batch
      // settles fully before the next or a cleanup, so no write is still in flight when its event is removed.
      await this.batches(booking.sessions,session=>this.calendar.create(booking,session));
      this.store.setStatus(booking.id,'confirmed',booking);
    }catch(error){
      // A timeout or server error can leave an in-flight insert at Google. Keep
      // the hold for reconciliation even if a subsequent delete returns 404.
      let safe=!calendarWriteStarted || (Number.isInteger(error.status) && error.status < 500);
      if(calendarWriteStarted){
        // Try every deterministic event ID, including a write whose response timed out.
        for(const session of booking.sessions){try{await this.calendar.remove(booking,session);}catch{safe=false;}}
        if(booking.branch==='online'){try{await this.calendar.removeInvite(booking);}catch{safe=false;}}
      }
      this.store.setStatus(booking.id,safe?'failed':'review');
      if(safe&&this.uploadsDir&&files.length)await rm(join(this.uploadsDir,booking.id),{recursive:true,force:true}).catch(()=>{});
      if(!safe)throw new BookingError('We could not verify the full calendar update. Your request is not confirmed. Please contact the center before trying again.',503,{reference:booking.reference});
      if(error instanceof BookingError)throw error;
      if(!calendarWriteStarted&&error.code)console.error('Booking files could not be saved:',booking.reference,error.code);
      throw new BookingError('The booking system is temporarily unavailable. No sessions were confirmed. Please return to dates and try again.',503);
    }
    const emailFailed=await this.notify(booking,files);
    if(emailFailed.length){booking.emailFailed=emailFailed;this.store.markEmailFailed(booking.id,emailFailed);}
    return receipt(booking);
  }
  // ---- Admin Bookings screen ----
  list(){return this.store.allBookings().map(({requestId,consent,privacyConsent,...booking})=>booking);}
  // One staff change at a time per booking, so two tabs cannot rewrite its calendar together.
  async locked(id,work){
    this.editing??=new Set();
    if(typeof id!=='string'||this.editing.has(id))throw new BookingError('This booking is already being changed. Wait a moment and refresh.',409);
    this.editing.add(id);
    try{
      const booking=this.store.byId(id);
      if(!booking||!['pending','review','confirmed'].includes(booking.status))throw new BookingError('This booking is no longer active. Refresh the list.',404);
      return await work(booking);
    }finally{this.editing.delete(id);}
  }
  async batches(sessions,write){
    for(let i=0;i<sessions.length;i+=5){
      const failed=(await Promise.allSettled(sessions.slice(i,i+5).map(write))).find(r=>r.status==='rejected');
      if(failed)throw failed.reason;
    }
  }
  // Removes the calendar entries of sessions not yet started and frees the times; past sessions stay on the calendar.
  cancel(id,{notify=false}={},now=new Date()){
    return this.locked(id,async booking=>{
      if(booking.status==='pending'&&now.getTime()-Date.parse(booking.createdAt)<300000)throw new BookingError('This booking is still being confirmed. Try again in five minutes.',409);
      // An unverified booking may have left events on any of its dates.
      const remove=booking.status==='confirmed'?booking.sessions.filter(s=>Date.parse(s.start)>now.getTime()):booking.sessions;
      try{
        await this.batches(remove,session=>this.calendar.remove(booking,session));
        if(booking.branch==='online'&&remove.length)await this.calendar.removeInvite(booking);
      }catch{throw new BookingError('Google Calendar could not be updated, so the booking is kept. Check the teacher’s Google connection and try again.',503);}
      this.store.setStatus(id,'cancelled');this.busyCache?.delete(booking.teacherId);
      return {warnings:notify?await this.tell(booking,'cancelled'):[]};
    });
  }
  // Cancels every booking with sessions still to come: one teacher's, or everyone's when teacherId is null.
  // shortcut: runs inside one request; a very large clear can outlast a proxy timeout (the work still finishes).
  async clear(teacherId,options,now=new Date()){
    const targets=this.store.allBookings().filter(b=>(!teacherId||b.teacherId===teacherId)&&(['pending','review'].includes(b.status)||b.status==='confirmed'&&b.sessions.some(s=>Date.parse(s.start)>now.getTime())));
    let cancelled=0;const failed=[],warnings=[];
    for(const b of targets){
      try{warnings.push(...(await this.cancel(b.id,options,now)).warnings);cancelled++;}
      catch(error){failed.push({reference:b.reference,error:error.message});}
    }
    return {cancelled,failed,warnings};
  }
  // New dates and one new time for the sessions not yet started. Staff may go outside weekly hours, never double-book.
  reschedule(id,{dates,time,notify=false},now=new Date()){
    return this.locked(id,async booking=>{
      if(booking.status!=='confirmed')throw new BookingError('Only confirmed bookings can be moved. Delete this one instead.',409);
      const future=booking.sessions.filter(s=>Date.parse(s.start)>now.getTime()),past=booking.sessions.filter(s=>!future.includes(s));
      if(!future.length)throw new BookingError('Every session of this booking has already taken place.',409);
      if(typeof time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))throw new BookingError('Choose a start time.');
      if(booking.branch==='online'&&minutes(time)+booking.lessonMinutes>=1440)throw new BookingError('Choose an earlier time: an online lesson must end before midnight.');
      if(!Array.isArray(dates)||dates.length!==future.length||dates.some(d=>!validDate(d)||instant(d,time).getTime()<=now.getTime()))throw new BookingError(`Choose ${future.length} session dates, all in the future.`);
      if(new Set([...dates,...past.map(s=>s.date)]).size!==dates.length+past.length)throw new BookingError('Each session must have a different date.');
      const length=Date.parse(future[0].end)-Date.parse(future[0].start),rev=randomUUID().slice(0,8);
      const next=[...dates].sort().map((date,i)=>{
        const start=instant(date,time).toISOString(),same=future.find(s=>s.start===start);
        return same?{...same,time}:{date,time,start,end:new Date(Date.parse(start)+length).toISOString(),seats:future[i].seats,...(booking.meetLink&&{meetLink:booking.meetLink}),rev};
      });
      const added=next.filter(s=>s.rev===rev),removed=future.filter(s=>!next.some(n=>n.start===s.start));
      if(!added.length)throw new BookingError('Nothing changed.');
      this.store.holdSessions(booking,next,added);
      const updated={...booking,time,sessions:[...past.map(s=>({...s,time:s.time||booking.time})),...next]};
      try{
        // Google's busy times include this booking's own events, so those intervals are cut out before comparing.
        const busy=(await this.calendar.busy(booking.teacherId,added[0].start,added.at(-1).end)).flatMap(b=>future.reduce((parts,own)=>parts.flatMap(([from,to])=>[[from,Math.min(to,Date.parse(own.start))],[Math.max(from,Date.parse(own.end)),to]].filter(([x,y])=>x<y)),[[Date.parse(b.start),Date.parse(b.end)]]));
        const conflicts=added.filter(s=>busy.some(([from,to])=>overlap(Date.parse(s.start),Date.parse(s.end),from,to))).map(s=>s.date);
        if(conflicts.length)throw new BookingError('The teacher’s Google Calendar is busy at that time.',409,{conflicts});
        try{
          await this.batches(added,session=>this.calendar.create(updated,session));
          if(booking.branch==='online')await this.calendar.updateInvite(updated);
        }catch{
          for(const session of added)await this.calendar.remove(updated,session).catch(()=>console.error('Remove this calendar entry by hand:',booking.reference,session.date));
          // A timed-out invite update may still have reached Google, so send the old times back.
          if(booking.branch==='online')await this.calendar.updateInvite(booking).catch(()=>console.error('Check this invitation by hand:',booking.reference));
          throw new BookingError('Google Calendar could not be updated. The old schedule is kept.',503);
        }
      }catch(error){this.store.writeSessions(booking,booking.sessions);throw error;}
      updated.emailFailed=this.store.byId(id).emailFailed; // may have been set while Google was updating
      this.store.setStatus(id,'confirmed',updated);this.store.writeSessions(updated,updated.sessions);this.busyCache?.delete(booking.teacherId);
      const warnings=[];
      try{await this.batches(removed,session=>this.calendar.remove(booking,session));}
      catch{warnings.push(`Old calendar entries for ${booking.reference} could not all be removed. Delete them in the teacher’s calendar.`);}
      if(notify)warnings.push(...await this.tell(updated,'moved'));
      return {warnings};
    });
  }
  async tell(booking,kind){
    if(!this.mailer)return ['No email was sent: the center Gmail is not connected.'];
    const warnings=[];
    for(const message of changeEmails(booking,kind)){try{await this.mailer.send(message);}catch(error){console.error('Booking email failed:',booking.reference,error.message);warnings.push(`Email to ${message.to} about ${booking.reference} could not be sent.`);}}
    return warnings;
  }
  // Email failures never undo a confirmed calendar booking. Returns who got no email ('teacher', 'parent') for the center to follow up.
  async notify(booking,files){
    if(!this.mailer){console.warn('Booking emails skipped: center Gmail is not connected.');return ['teacher','parent'];}
    const failed=[],messages={teacher:()=>teacherEmail(booking,booking.teacherEmail,files),parent:()=>parentScheduleEmail(booking,paymentQrsFor(this.config.paymentQrs,this.config.branches,booking.branch))};
    for(const [who,message] of Object.entries(messages)){try{await this.mailer.send(message());}catch(error){console.error('Booking email failed:',booking.reference,error.message);failed.push(who);}}
    return failed;
  }
}
