// ST-112: bounded, explicit-offset intervals; half-open [start,end) in UTC.
const fail=(code,message)=>Object.assign(new Error(message),{code});
const idOk=id=>Number.isSafeInteger(id)&&id>0;
const MAX_SPAN=366*86400000;
const MAX_ROWS=200;
const MIN_DATE=Date.UTC(2000,0,1), MAX_DATE=Date.UTC(2100,0,1);
function instant(value) {
  // Explicit timezone offset required; reject calendar rollover rather than trusting Date.parse alone.
  if(typeof value!=='string') throw fail('VALIDATION_ERROR','Explicit offset timestamp required');
  const match=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!match) throw fail('VALIDATION_ERROR','Explicit offset timestamp required');
  const [,y,m,d,h,min,s,ms='',zone]=match;
  const local=Date.UTC(+y,+m-1,+d,+h,+min,+s,+ms.padEnd(3,'0'));
  const check=new Date(local);
  if(check.getUTCFullYear()!==+y||check.getUTCMonth()!==+m-1||check.getUTCDate()!==+d||
     check.getUTCHours()!==+h||check.getUTCMinutes()!==+min||check.getUTCSeconds()!==+s)
    throw fail('VALIDATION_ERROR','Invalid calendar timestamp');
  let offset=0;
  if(zone!=='Z'){
    const hours=Number(zone.slice(1,3)),minutes=Number(zone.slice(4));
    if(hours>14||minutes>59||(hours===14&&minutes)) throw fail('VALIDATION_ERROR','Invalid timezone offset');
    offset=(hours*60+minutes)*60000*(zone[0]==='+'?1:-1);
  }
  const time=local-offset;
  if(time<MIN_DATE||time>=MAX_DATE) throw fail('VALIDATION_ERROR','Timestamp outside supported range');
  return time;
}
export function normalizeInterval(input) {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['starts_at','ends_at'].includes(k)))
    throw fail('VALIDATION_ERROR','Invalid interval');
  const starts_ms=instant(input.starts_at),ends_ms=instant(input.ends_at);
  if(ends_ms<=starts_ms||ends_ms-starts_ms>MAX_SPAN) throw fail('VALIDATION_ERROR','Invalid interval boundaries');
  return {starts_ms,ends_ms};
}
const iso=n=>new Date(Number(n)).toISOString();
const present=row=>({id:row.id,starts_at:iso(row.starts_ms),ends_at:iso(row.ends_ms)});
const overlap=(a,b)=>Number(a.starts_ms)<Number(b.ends_ms)&&Number(b.starts_ms)<Number(a.ends_ms);
const tableFor=kind=>{
  if(kind==='availability') return 'tutor_availability';
  if(kind==='exception') return 'tutor_availability_exceptions';
  throw fail('VALIDATION_ERROR','Invalid interval kind');
};
const rowsFor=(trx,table,id,range)=>trx(table).where({user_id:id})
  .where('starts_ms','<',range.ends_ms).where('ends_ms','>',range.starts_ms)
  .orderBy('starts_ms').orderBy('id');
// Availability exceptions subtract time, without exposing a reason. Use same
// user-row lock for future booking checks; Week 6 must check bookings in transaction.
export async function effectiveAvailability(trx,id,range) {
  const [slots,exceptions]=await Promise.all([
    rowsFor(trx,'tutor_availability',id,range),rowsFor(trx,'tutor_availability_exceptions',id,range)
  ]);
  const result=[];
  for(const slot of slots){
    let segments=[[Math.max(Number(slot.starts_ms),range.starts_ms),Math.min(Number(slot.ends_ms),range.ends_ms)]];
    for(const e of exceptions){
      const start=Number(e.starts_ms),end=Number(e.ends_ms);
      segments=segments.flatMap(([a,b])=>end<=a||start>=b?[[a,b]]:
        [[a,Math.min(b,start)],[Math.max(a,end),b]].filter(([x,y])=>x<y));
    }
    for(const [a,b] of segments) result.push({id:slot.id+'-'+a,starts_at:iso(a),ends_at:iso(b)});
  }
  return result;
}
export function createAvailabilityService(db,{authenticateUser}={}){
  async function own(trx,context){
    if(typeof authenticateUser!=='function') throw fail('SERVICE_UNAVAILABLE','Authentication unavailable');
    const identity=await authenticateUser(trx,context);
    if(!idOk(identity?.id)) throw fail('FORBIDDEN','Tutor required');
    const user=await trx('users').where({id:identity.id}).forUpdate().first();
    if(!user||user.role!=='tutor'||user.approval_status!=='approved'||!user.email_verified_at)
      throw fail('FORBIDDEN','Tutor required');
    return user.id;
  }
  // Booking assignment and availability writes both lock the tutor account first.
  // The table check preserves compatibility with pre-Week-6 standalone fixtures.
  async function preventBookedTime(trx,id,interval){
    if(!await trx.schema.hasTable('tutoring_sessions'))return;
    const booked=await trx('tutoring_sessions').where({tutor_id:id,status:'scheduled'}).where('starts_ms','<',Number(interval.ends_ms)).where('ends_ms','>',Number(interval.starts_ms)).forUpdate().first('id');
    if(booked)throw fail('INTERVAL_CONFLICT','Availability change overlaps a scheduled session');
  }
  return {
    async add(context,kind,input){
      const table=tableFor(kind),interval=normalizeInterval(input);
      return db.transaction(async trx=>{
        const id=await own(trx,context);
        const existing=await trx(table).where({user_id:id}).forUpdate().select('id','starts_ms','ends_ms');
        if(existing.length>=MAX_ROWS) throw fail('LIMIT_REACHED','Too many intervals');
        if(existing.some(row=>overlap(row,interval))) throw fail('INTERVAL_CONFLICT','Overlapping interval');
        if(kind==='exception')await preventBookedTime(trx,id,interval);
        const [rowId]=await trx(table).insert({user_id:id,...interval});
        return present({id:rowId,...interval});
      });
    },
    async remove(context,kind,intervalId){
      const table=tableFor(kind);
      if(!idOk(intervalId)) throw fail('VALIDATION_ERROR','Invalid interval id');
      return db.transaction(async trx=>{
        const id=await own(trx,context);
        const interval=await trx(table).where({id:intervalId,user_id:id}).forUpdate().first();
        if(!interval)throw fail('NOT_FOUND','Interval not found');
        if(kind==='availability')await preventBookedTime(trx,id,interval);
        if(await trx(table).where({id:intervalId,user_id:id}).del()!==1) throw fail('NOT_FOUND','Interval not found');
        return {message:'Interval removed.'};
      });
    },
    async listOwn(context,rangeInput){
      const range=normalizeInterval(rangeInput);
      return db.transaction(async trx=>{
        const id=await own(trx,context);
        return {availability:(await rowsFor(trx,'tutor_availability',id,range)).map(present),
          exceptions:(await rowsFor(trx,'tutor_availability_exceptions',id,range)).map(present)};
      });
    },
    async listPublic(id,rangeInput){
      if(!idOk(id)) throw fail('NOT_FOUND','Tutor not found');
      const range=normalizeInterval(rangeInput);
      return db.transaction(async trx=>{
        const user=await trx('users').where({id,role:'tutor',approval_status:'approved'})
          .whereNotNull('email_verified_at').forUpdate().first('id');
        if(!user) throw fail('NOT_FOUND','Tutor not found');
        return effectiveAvailability(trx,id,range);
      });
    }
  };
}
