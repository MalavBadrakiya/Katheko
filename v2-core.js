/* Calendar arithmetic uses UTC day numbers: daylight saving cannot shorten a day. */
(function (root) {
  const day = value => Math.floor(Date.parse(value.slice(0, 10) + 'T00:00:00Z') / 86400000);
  const iso = n => new Date(n * 86400000).toISOString().slice(0, 10);
  const today = (timezone) => { const d = new Date(); if(timezone){const p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;} return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
  const add = (date,n) => iso(day(date)+n);
  const monday = date => add(date,-((new Date(date+'T12:00:00Z').getUTCDay()+6)%7));
  const dates = (a,b) => Array.from({length:Math.max(0,day(b)-day(a)+1)},(_,i)=>add(a,i));
  const target = (h,date) => (h.targetHistory || [{from:h.startDate,target:h.weeklyTarget}]).filter(x=>x.from<=date).sort((a,b)=>b.from.localeCompare(a.from))[0]?.target || h.targetHistory?.[0]?.target || h.weeklyTarget;
  const count = (h,a,b) => dates(a,b).filter(d=>d>=h.startDate && d<=(h.archivedAt||'9999-12-31') && h.logs?.[d]===true).length;
  const week = (h,date,now=today()) => { const a=monday(date),b=add(a,6),start=a>h.startDate?a:h.startDate,end=b<(h.archivedAt||b)?b:(h.archivedAt||b); const eligible=Math.max(0,day(end)-day(start)+1); const goal=Math.min(target(h,a),eligible); const done=count(h,start,b<now?b:now); return {start:a,end:b,goal,done,met:goal>0&&done>=goal,percent:goal?Math.min(100,Math.round(done/goal*100)):0}; };
  const month = (h,date,now=today()) => {
    const start=date.slice(0,7)+'-01', next=new Date(start+'T12:00:00Z');
    next.setUTCMonth(next.getUTCMonth()+1);
    const end=add(next.toISOString().slice(0,10),-1);
    const eligible=dates(start,end).filter(d=>d>=h.startDate&&d<=(h.archivedAt||end));
    const goal=Math.ceil(eligible.reduce((sum,d)=>sum+target(h,monday(d)),0)/7);
    const done=count(h,start,end<now?end:now);
    return {start,end,goal,done,met:goal>0&&done>=goal,percent:goal?Math.min(100,Math.round(done/goal*100)):0};
  };
  const points = (h,now=today()) => { let total=count(h,h.startDate,now)*10; for(let d=monday(h.startDate);d<=now;d=add(d,7)) if(week(h,d,now).met) total+=30; return total; };
  const streak = (h,now=today()) => {let d=monday(now),n=0;if(!week(h,d,now).met)d=add(d,-7);for(;d>=monday(h.startDate);d=add(d,-7)){if(!week(h,d,now).met)break;n++;}return n;};
  const normalise = (raw,user,now=today()) => {
    const s=JSON.parse(JSON.stringify(raw||{})); if(raw && raw.version!==2 && !s.legacyV1) s.legacyV1=JSON.parse(JSON.stringify(raw)); s.users=[{id:user.id,name:user.user_metadata?.display_name||s.users?.find(x=>x.id===user.id)?.name||'You',email:user.email||''}];s.activeUserId=user.id;
    // The authenticated row owns its records, including IDs from the old demo migration.
    // Keep the original ownership in legacyV1; never silently discard a saved habit.
    s.habits=(s.habits||[]).map(h=>({...h,userId:user.id,startDate:h.startDate||[h.createdAt?.slice(0,10),...Object.keys(h.logs||{})].filter(Boolean).sort()[0]||now,logs:h.logs||{},weeklyTarget:Math.max(1,Math.min(7,Number(h.weeklyTarget)||1))}));
    s.timezone ||= 'Europe/London';
    const cutoff=today(s.timezone);
    s.habits.forEach(h=>{for(const d of Object.keys(h.logs)){if(d>cutoff){h.quarantinedFutureLogs ||= {};h.quarantinedFutureLogs[d]=h.logs[d];delete h.logs[d];}}});
    s.version=2; return s;
  };
  const completed=(h,date,now=today())=>date<=now&&date>=h.startDate&&date<=(h.archivedAt||'9999-12-31')&&h.logs?.[date]===true;
  const socialActivity=(s,uid)=>[
    ...(s.incoming||[]).map(x=>({key:'request:'+x.id,signature:x.id,label:(x.name||'Friend')+' wants to connect'})),
    ...(s.shares||[]).filter(x=>x.owner_id!==uid).map(x=>({key:'share:'+x.owner_id+':'+x.habit_id,signature:JSON.stringify([x.habit?.title,x.habit?.type,x.habit?.weeklyTarget,x.habit?.targetHistory,x.habit?.archived,Object.entries(x.habit?.logs||{}).sort(([a],[b])=>a.localeCompare(b))]),label:(x.owner_name||'Friend')+' shared or updated '+(x.habit?.title||'a habit')})),
    ...(s.edits||[]).filter(x=>x.owner_id===uid||x.status!=='pending').map(x=>({key:'edit:'+x.id,signature:x.status+':'+(x.resolved_at||x.created_at||''),label:(x.actor_name||'Friend')+' · '+(x.status==='pending'?'new edit suggestion':x.status+' edit')+' · '+x.log_date}))
  ];
  // A shared 24-point grid keeps the hand-drawn icons identical in the web and Swift clients.
  const habitIcons = [
    ['diamond', 'Diamond', 'M 12 2 L 22 12 L 12 22 L 2 12 Z M 12 6 L 18 12 L 12 18 L 6 12 Z', '◈'],
    ['book', 'Reading', 'M 12 6 Q 8 3 3 4 L 3 18 Q 8 17 12 20 Q 16 17 21 18 L 21 4 Q 16 3 12 6 Z M 12 6 L 12 20'],
    ['movement', 'Movement', 'M 3 13 L 8 13 L 11 5 L 14 19 L 17 11 L 21 11'],
    ['moon', 'Rest', 'M 15 3 C 8 3 5 6 5 12 C 5 18 9 21 14 21 C 18 21 20 19 21 15 C 14 17 10 9 15 3 Z', '☾'],
    ['pen', 'Writing', 'M 4 20 L 6 14 L 16 4 Q 18 2 20 4 Q 22 6 20 8 L 10 18 L 4 20 Z M 14 6 L 18 10 M 6 14 L 10 18', '✎'],
    ['sprout', 'Growth', 'M 12 21 L 12 12 C 12 6 16 4 21 4 C 21 9 18 13 12 13 M 12 16 C 6 16 3 12 3 7 C 8 7 12 10 12 15'],
    ['drop', 'Water', 'M 12 3 C 10 7 5 11 5 15 C 5 19 8 21 12 21 C 16 21 19 19 19 15 C 19 11 14 7 12 3 Z M 8 15 Q 8 18 11 18'],
    ['sun', 'Morning', 'M 12 8 C 17 8 17 16 12 16 C 7 16 7 8 12 8 Z M 12 2 L 12 4 M 12 20 L 12 22 M 2 12 L 4 12 M 20 12 L 22 12 M 5 5 L 7 7 M 17 17 L 19 19 M 5 19 L 7 17 M 17 7 L 19 5'],
    ['flame', 'Focus', 'M 12 2 C 15 8 20 10 20 15 C 20 19 16 22 12 22 C 7 22 4 19 4 15 C 4 12 7 8 9 8 Q 8 12 11 13 Q 14 8 12 2 Z'],
    ['music', 'Music', 'M 9 16 L 9 5 L 21 3 L 21 14 M 9 15 C 4 14 2 17 4 20 C 6 22 10 19 9 15 Z M 21 13 C 16 12 14 15 16 18 C 18 20 22 17 21 13 Z'],
    ['path', 'Outdoors', 'M 3 19 L 8 11 L 11 15 L 16 5 L 22 19 Z M 14 9 L 16 11 L 18 9'],
    ['heart', 'Care', 'M 12 21 L 4 13 C 0 8 5 2 10 6 L 12 8 L 14 6 C 19 2 24 8 20 13 Z'],
    ['clock', 'Routine', 'M 12 3 C 17 3 21 7 21 12 C 21 17 17 21 12 21 C 7 21 3 17 3 12 C 3 7 7 3 12 3 Z M 12 6 L 12 12 L 16 14'],
    ['bowl', 'Food', 'M 3 12 L 21 12 Q 20 18 15 19 L 9 19 Q 4 18 3 12 Z M 8 21 L 16 21 M 8 9 Q 6 7 9 4 M 13 9 Q 11 7 14 4 M 17 9 Q 16 7 18 5'],
    ['home', 'Home', 'M 3 11 L 12 3 L 21 11 M 5 10 L 5 21 L 19 21 L 19 10 M 10 21 L 10 15 L 14 15 L 14 21'],
    ['calm', 'Mindfulness', 'M 3 15 Q 7 15 9 9 Q 10 6 12 6 Q 14 6 15 9 Q 17 15 21 15 M 5 18 Q 12 22 19 18 M 12 15 L 12 15'],
    ['arrow', 'Progress', 'M 5 19 L 19 5 M 8 5 L 19 5 L 19 16', '↗'],
    ['spark', 'Creativity', 'M 12 2 Q 13 10 22 12 Q 13 14 12 22 Q 10 14 2 12 Q 10 10 12 2 Z']
  ].map(([id,label,path,legacy]) => ({id,label,path,legacy}));
  const habitIcon = value => habitIcons.find(icon => icon.id === value || (icon.legacy && icon.legacy === value)) || habitIcons[0];
  const api={day,iso,today,add,monday,dates,target,count,week,month,points,streak,normalise,completed,socialActivity,habitIcons,habitIcon};
  if(typeof module!=='undefined')module.exports=api;else root.KathekoCore=api;
})(globalThis);
