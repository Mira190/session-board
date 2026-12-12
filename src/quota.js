// /usage is a local Claude Code command. Parse only its own zero-token result.
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
function resetTime(text, now, minutes) {
  const match = /^(?:([A-Z][a-z]{2}) (\d{1,2}),? )?(\d{1,2})(?::(\d{2}))?\s*(am|pm) \(([\w+./-]+)\)$/i.exec(text);
  if (!match) return null;
  const [, month, day, h, m = '0', meridian, timeZone] = match;
  if (+h < 1 || +h > 12 || +m > 59 || month && !months.includes(month)) return null;
  const fmt = new Intl.DateTimeFormat('en-US',{ timeZone, year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric',hourCycle:'h23' });
  const wall = ts => {
    const p = Object.fromEntries(fmt.formatToParts(ts).map(x=>[x.type,Number(x.value)]));
    return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute);
  };
  const local = new Date(wall(now));
  for (let i=0;i<2;i++) {
    const target = Date.UTC(local.getUTCFullYear()+(month?i:0),month?months.indexOf(month):local.getUTCMonth(),
      month?+day:local.getUTCDate()+i,+h%12+(meridian.toLowerCase()==='pm'?12:0),+m);
    if (month && new Date(target).getUTCDate()!==+day) continue;
    let ts = target;
    for(let j=0;j<3;j++) ts += target-wall(ts);
    if (wall(ts)===target && ts>now && ts-now <= (minutes+60)*60000) return ts;
  }
  return null;
}

export function claudeWindows(data, now) {
  if (data?.local_command!=='usage' || data.subtype!=='success' || data.is_error ||
      data.usage?.input_tokens!==0 || data.usage.output_tokens!==0 || typeof data.result!=='string') return [];
  const windows=[];
  for(const line of data.result.split(/\r?\n/)) {
    const hit=/^Current (session|week \(all models\)|week \(([\w .-]{1,32})\)): (\d{1,3}(?:\.\d+)?)% used · (?:day \d of \d · )?resets (.+)$/.exec(line.trim());
    if(!hit || +hit[3]>100) continue;
    const minutes=hit[1]==='session'?300:10080;
    const kind=minutes===300?'five_hour':'seven_day';
    let resets_at=null;
    try { resets_at=resetTime(hit[4],now,minutes); } catch { /* Unknown time zone. */ }
    if (resets_at || +hit[3]===100) windows.push({kind,minutes,used:+hit[3],resets_at,...(hit[2]&&{scope:hit[2]})});
  }
  return windows;
}

export function capacity(row, reports, now) {
  const windows = [];
  for(const w of [...(row.windows || []), ...reports]) {
    if(!Number.isFinite(w.used) || w.used<0 || w.used>100 || w.resets_at && w.resets_at<=now) continue;
    const i=windows.findIndex(v=>v.kind===w.kind && v.scope===w.scope);
    if(i<0) windows.push(w);
    else if(w.used>=windows[i].used) windows[i]=w;
  }
  const shared=windows.filter(w=>!w.scope);
  if (!shared.length) return {...row,windows};
  const used=Math.max(...shared.map(w=>w.used));
  const times=shared.filter(w=>w.used===used).map(w=>w.resets_at);
  return {...row,windows,remaining:Math.floor((100-used)*100+1e-8)/100,reset:times.every(Boolean)?Math.max(...times):null};
}
