import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {peso,KIDDIE_NOTES,totalLabel,dateLabel,slotLabel} from '../public/shared.mjs';
// The center Gmail account is stored beside teacher tokens under an id teacher ids cannot use.
export const CENTER_ID='__center__';
const LOGO=readFileSync(new URL('../public/assets/kiean-logo.png',import.meta.url));
const wrap=buffer=>buffer.toString('base64').replace(/.{76}/g,'$&\r\n');
const header=text=>`=?UTF-8?B?${Buffer.from(text).toString('base64')}?=`;
const boundary=()=>'kiean-'+randomBytes(12).toString('hex');
const part=(type,data,extra='')=>`Content-Type: ${type}${extra}\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(data)}`;
const multipart=(type,parts)=>{const b=boundary();return `Content-Type: multipart/${type}; boundary="${b}"\r\n\r\n`+parts.map(p=>`--${b}\r\n${p}\r\n`).join('')+`--${b}--`;};
export function mime({to,subject,text,html,attachments=[]}){
  // mixed[ related[ alternative[text, html], inline logo ], attachments... ]
  let body=part('text/plain; charset=UTF-8',Buffer.from(text));
  if(html)body=multipart('related',[multipart('alternative',[body,part('text/html; charset=UTF-8',Buffer.from(html))]),part('image/png',LOGO,'; name="kiean-logo.png"\r\nContent-ID: <kiean-logo>\r\nContent-Disposition: inline; filename="kiean-logo.png"')]);
  const files=attachments.map(f=>part(f.type,f.data,`; name="${f.name}"\r\nContent-Disposition: attachment; filename="${f.name}"`));
  return `To: ${to}\r\nSubject: ${header(subject)}\r\nMIME-Version: 1.0\r\n`+multipart('mixed',[body,...files])+'\r\n';
}
export class GmailMailer {
  constructor({calendar,fetcher=fetch}){this.calendar=calendar;this.fetcher=fetcher;}
  async send(message){
    const response=await this.fetcher('https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media',{method:'POST',headers:{Authorization:'Bearer '+await this.calendar.token(CENTER_ID),'Content-Type':'message/rfc822'},body:mime(message),signal:AbortSignal.timeout(30000)});
    if(!response.ok){
      if(response.status===401)this.calendar.clearToken(CENTER_ID);
      let reason='';try{reason=(await response.json()).error?.message||'';}catch{}
      throw new Error(`Gmail send failed (${response.status}). ${reason}`.trim());
    }
  }
}

// Website palette (style.css :root).
const C={blue:'#123B8E',blueDeep:'#061B46',blueLight:'#EAF1FF',orange:'#F47A20',orangeLight:'#FFF0E5',green:'#2F7D32',greenLight:'#EFF9DF',text:'#26344D',muted:'#6B7688',border:'#E1E6EF',offWhite:'#FFFCF7'};
const FONT="'Nunito','DM Sans',Arial,Helvetica,sans-serif";
const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const placeName=booking=>booking.branch==='online'?'Online · Google Meet':[booking.branchName,booking.branchAddress].filter(Boolean).join(' — ')||booking.branch;
const firstDay=booking=>dateLabel(booking.sessions[0].date);
const lessonLabel=(booking,session)=>slotLabel(session?.time||booking.time,booking.lessonMinutes);
// Parents pay by GCash using this page, then reply to the booking email with the receipt.
export const SITE='https://kieantutorial.com';
export const PAYMENT_URL=SITE+'/payment';
// The How to Pay page shows the booked location's QR codes when it knows the location.
const paymentLink=booking=>`${PAYMENT_URL}?branch=${encodeURIComponent(booking.branch)}`;
// Seller details on every email (Internet Transactions Act): registered name, DTI number, head office, contact.
export const BUSINESS='KIEAN TUTORIAL CENTER · DTI Business Name No. 2828786 · Phase 1A, Block 9 Lot 5, Natania Homes, Pasong Kawayan II, General Trias, Cavite 4107 · kieanadmin@gmail.com';
function layout({kicker,title,intro,rows,booking,payment,payLink,qrs=[],footerNote}){
  const detail=rows.map(([label,value])=>`<tr><td style="padding:7px 0;color:${C.muted};font-size:13px;width:150px;vertical-align:top">${escapeHtml(label)}</td><td style="padding:7px 0;color:${C.text};font-size:14px;font-weight:700">${escapeHtml(value)}</td></tr>`).join('');
  const schedule=booking.sessions.map((s,i)=>`<tr style="background:${i%2?'#ffffff':C.blueLight}"><td style="padding:10px 14px;color:${C.muted};font-size:12px;width:28px">${i+1}</td><td style="padding:10px 6px;color:${C.text};font-size:14px;font-weight:700">${escapeHtml(dateLabel(s.date))}</td><td style="padding:10px 6px;color:${C.blue};font-size:13px;font-weight:700">${escapeHtml(lessonLabel(booking,s))}</td><td style="padding:10px 14px;text-align:right">${s.meetLink?`<a href="${escapeHtml(s.meetLink)}" style="display:inline-block;padding:6px 12px;border-radius:999px;background:${C.blue};color:#ffffff;font-size:12px;font-weight:700;text-decoration:none">Join Meet</a>`:''}</td></tr>`).join('');
  const paid=booking.paid;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:${C.offWhite}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.offWhite};font-family:${FONT}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid ${C.border}">
<tr><td style="padding:22px 28px;border-bottom:4px solid ${C.orange}"><img src="cid:kiean-logo" alt="KieAn Tutorial Center" width="150" style="display:block;width:150px;height:auto"></td></tr>
<tr><td style="padding:28px 28px 8px"><div style="color:${C.orange};font-size:11px;font-weight:900;letter-spacing:2px">${escapeHtml(kicker)}</div><h1 style="margin:10px 0 8px;color:${C.blueDeep};font-size:26px;line-height:1.2">${escapeHtml(title)}</h1><p style="margin:0;color:${C.muted};font-size:14px;line-height:1.7">${escapeHtml(intro)}</p></td></tr>
<tr><td style="padding:16px 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${detail}</table></td></tr>
<tr><td style="padding:0 28px 18px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.blue};border-radius:12px"><tr><td style="padding:16px 20px;color:#C8D9F3;font-size:12px;font-weight:700;letter-spacing:1px">TOTAL<div style="margin-top:4px;color:#C8D9F3;font-size:12px;font-weight:400;letter-spacing:0">${booking.rate==null?`${booking.sessions.length} sessions`:`${booking.sessions.length} sessions × ${escapeHtml(peso(booking.rate))}`}</div></td><td style="padding:16px 20px;text-align:right;color:#ffffff;font-size:26px;font-weight:900">${escapeHtml(totalLabel(booking.total))}</td></tr></table>
<div style="margin-top:12px;padding:12px 16px;border-radius:10px;background:${paid?C.greenLight:C.orangeLight};color:${paid?C.green:'#B4570F'};font-size:13px;font-weight:700">${escapeHtml(payment)}${payLink&&!paid?` <a href="${escapeHtml(paymentLink(booking))}" style="color:#B4570F;text-decoration:underline">How to pay&nbsp;→</a>`:''}</div>${payLink&&!paid&&qrs.length?`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px;border:1px solid ${C.border};border-radius:12px"><tr><td colspan="2" style="padding:14px 18px 4px;color:${C.blue};font-size:13px;font-weight:900;letter-spacing:1px">PAY BY GCASH${qrs.length>1?' · ANY ONE OF THESE':''}</td></tr>${qrs.map(q=>`<tr><td style="padding:10px 18px;width:150px;vertical-align:top"><img src="${SITE}/${escapeHtml(q.image)}" alt="GCash QR code for ${escapeHtml(q.name)}" width="140" height="140" style="display:block;width:140px;height:140px;border:1px solid ${C.border};border-radius:8px"></td><td style="padding:10px 18px 10px 0;vertical-align:middle;color:${C.muted};font-size:12px;line-height:1.6">Account name<br><strong style="color:${C.text};font-size:15px">${escapeHtml(q.name)}</strong><br>GCash number<br><strong style="color:${C.text};font-size:15px">${escapeHtml(q.number)}</strong></td></tr>`).join('')}</table>`:''}</td></tr>
<tr><td style="padding:4px 28px 8px"><div style="color:${C.blue};font-size:13px;font-weight:900;letter-spacing:1px">SCHEDULE · PHILIPPINE TIME</div></td></tr>
<tr><td style="padding:0 28px 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${C.border};border-radius:10px;overflow:hidden">${schedule}</table></td></tr>
<tr><td style="padding:18px 28px;background:${C.blueDeep};color:#C8D9F3;font-size:12px;line-height:1.7">${escapeHtml(footerNote)}<br><strong style="color:${C.orange}">We care to learn.</strong> · KieAn Tutorial Center<br><span style="font-size:11px;color:#9FB4D6">${escapeHtml(BUSINESS)}</span></td></tr>
</table></td></tr></table></body></html>`;
}
const textSchedule=booking=>booking.sessions.map((s,i)=>`${i+1}. ${dateLabel(s.date)} · ${lessonLabel(booking,s)}${s.meetLink?` · Google Meet: ${s.meetLink}`:''}`).join('\n');
export function teacherEmail(booking,teacherAddress,files){
  const payment=booking.paid?'PAID — payment receipt attached':'NOT YET PAID — no receipt uploaded';
  const rows=[['Reference',booking.reference],['Program',booking.programName],['Location',placeName(booking)],['Learner',`${booking.studentName} (${booking.grade})`],['Parent/guardian',booking.parentName],['Email',booking.email],['Contact',booking.phone],...(booking.area?[['Parent area',booking.area]]:[]),...(booking.priceNote?[['Kiddie Care',booking.priceNote]]:[]),['Learning request',booking.notes||'None supplied'],...(files.length?[['Attached files',files.map(f=>f.name+(f.kind==='receipt'?' (receipt)':'')).join(', ')]]:[])];
  return {to:teacherAddress,attachments:files,
    subject:`${firstDay(booking)} · New schedule starts · ${booking.programName} · ${booking.studentName} · ${booking.paid?'PAID':'UNPAID'}`,
    text:`Hello ${booking.teacherName},\n\nA new schedule starting ${firstDay(booking)} was added to your Google Calendar.\n\n${rows.map(([k,v])=>`${k}: ${v}`).join('\n')}\n\nPayment: ${payment}\nTotal: ${totalLabel(booking.total)}${booking.rate==null?'':` (${booking.sessions.length} sessions × ${peso(booking.rate)})`}\n\nSchedule (Philippine Time):\n${textSchedule(booking)}\n\n— KieAn Tutorial Center booking system`,
    html:layout({kicker:'NEW SCHEDULE',title:`Starts ${firstDay(booking)}`,intro:`Hello ${booking.teacherName}, a new ${booking.sessions.length}-session booking was added to your Google Calendar.`,rows,booking,payment,footerNote:'This booking is already on your Google Calendar. Uploaded files are attached to this email.'})};
}
export function parentScheduleEmail(booking,qrs=[]){
  const payment=booking.paid?'Receipt received — the center will verify your payment.':'Not yet paid. Pay by GCash, then reply to this email with your receipt.';
  const online=booking.branch==='online';
  const rows=[['Reference',booking.reference],['Learner',booking.studentName],['Program',booking.programName],['Teacher',booking.teacherName],...(booking.priceNote?[['Kiddie Care',booking.priceNote]]:[]),[online?'Where':'Branch',placeName(booking)],...(online&&booking.meetLink?[['Google Meet',booking.meetLink]]:[])];
  const meetNote=online?' Use the same Google Meet link for every session. A Google Calendar invitation from KieAn was also sent to this address.':'';
  return {to:booking.email,
    subject:`${firstDay(booking)} · Your KieAn schedule starts · ${booking.programName} · ${booking.reference}`,
    text:`Hello ${booking.parentName},\n\nThank you for booking with KieAn Tutorial Center. ${booking.studentName}'s schedule starts ${firstDay(booking)}.${meetNote}\n\n${rows.map(([k,v])=>`${k}: ${v}`).join('\n')}\n\nSchedule (Philippine Time):\n${textSchedule(booking)}\n\nTotal: ${totalLabel(booking.total)}${booking.rate==null?'':` (${booking.sessions.length} sessions × ${peso(booking.rate)})`}\nPayment: ${payment}${booking.paid?'':`${qrs.map(q=>`\nGCash: ${q.name} · ${q.number}`).join('')}\nHow to pay: ${paymentLink(booking)}`}${booking.priceNote?`\n\n${KIDDIE_NOTES.join('\n')}`:''}\n\nFor changes, message KieAn Tutorial Center on Facebook and quote your reference.\n\nWe care to learn.\nKieAn Tutorial Center\n${BUSINESS}`,
    html:layout({kicker:'YOUR SCHEDULE',title:`Starts ${firstDay(booking)}`,intro:`Hello ${booking.parentName}, thank you for booking with KieAn. Here is ${booking.studentName}'s full schedule.${meetNote}`,rows,booking,payment,payLink:true,qrs,footerNote:[...(booking.priceNote?KIDDIE_NOTES:[]),'For changes, message KieAn Tutorial Center on Facebook and quote your reference.'].join(' ')})};
}
// Plain notice to parent and teacher when staff move or remove a booking.
export function changeEmails(booking,kind){
  const moved=kind==='moved';
  return [[booking.email,booking.parentName],[booking.teacherEmail,booking.teacherName]].map(([to,name])=>({to,
    subject:`Your KieAn schedule was ${moved?'changed':'cancelled'} · ${booking.programName} · ${booking.reference}`,
    text:`Hello ${name},\n\n${moved?`The schedule for booking ${booking.reference} (${booking.studentName}) has changed. This is the full schedule now`:`Booking ${booking.reference} (${booking.studentName}) has been cancelled. Any sessions not yet held below will not take place`}:\n\n${textSchedule(booking)}\n\nAll times are Philippine Time. For questions, message KieAn Tutorial Center on Facebook and quote your reference.\n\nKieAn Tutorial Center\n${BUSINESS}`}));
}
// Google Calendar descriptions accept simple HTML (b, br, a, ul, li).
export function inviteDescription(booking){
  return `<b>KieAn Tutorial Center · ${escapeHtml(booking.programName)}</b><br>Learner: ${escapeHtml(booking.studentName)} (${escapeHtml(booking.grade)})<br>Teacher: ${escapeHtml(booking.teacherName)}<br>Reference: ${escapeHtml(booking.reference)}<br><br><b>Join every session with the same Google Meet link above.</b><br><br><b>Schedule (Philippine Time)</b><ul>${booking.sessions.map(s=>`<li>${escapeHtml(dateLabel(s.date))} · ${escapeHtml(lessonLabel(booking,s))}</li>`).join('')}</ul>Total: ${escapeHtml(totalLabel(booking.total))} · ${booking.paid?'Receipt received':'Not yet paid'}<br><br>For changes, message KieAn Tutorial Center on Facebook.<br><i>We care to learn.</i>`;
}
