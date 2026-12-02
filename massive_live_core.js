/* Price overlay only. Never writes the daily packet, index history or signals. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MassiveLiveCore = api;
})(typeof window === 'undefined' ? globalThis : window, function () {
  'use strict';
  const pos = x => Number.isFinite(Number(x)) && Number(x) > 0;
  const etFormat = new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
  function day(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const p = Object.fromEntries(etFormat.formatToParts(new Date(ms)).map(x => [x.type,x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  }
  function timestamp(v, now) {
    let t = Number(v);
    if (t > 1e16) t /= 1e6; // REST nanoseconds; WS milliseconds.
    if (!Number.isFinite(t) || t < 946684800000 || t > now + 60000) return null;
    return Math.floor(t);
  }
  // Provider status packets must not conflate valid-key limits with bad credentials.
  function classifyStatus(event,key='') {
    if(!event||event.ev!=='status')return {kind:'info',code:'',reason:''};
    const rawCode=typeof event.status==='string'?event.status.trim().toLowerCase():'';
    const rawReason=[event.message,event.reason,event.error].find(x=>typeof x==='string')||'';
    function safe(value,limit) {
      let text=value;
      if(typeof key==='string'&&key) {
        text=text.split(key).join('[redacted]');
        try {const encoded=encodeURIComponent(key);if(encoded!==key)text=text.split(encoded).join('[redacted]');}catch(_){}
      }
      return text.replace(/[A-Za-z0-9_-]{24,}/g,'[redacted]').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,limit);
    }
    const code=safe(rawCode,64).replace(/[\s-]+/g,'_'),reason=safe(rawReason,240);
    const text=(rawCode+' '+rawReason.toLowerCase()).replace(/[_-]+/g,' ');
    let kind='info';
    if(['connected','auth_success','success','subscribed','subscription_success'].includes(code))return {kind:'ok',code,reason};
    // The service can report its account-wide connection limit as auth_failed.
    if(/\b(?:max(?:imum)?[\s_-]+(?:[a-z]+[\s_-]+){0,4}connections?|connection[\s_-]+limit|too[\s_-]+many[\s_-]+(?:concurrent[\s_-]+)?connections?|connections?[\s_-]+(?:limit|exceeded))\b/i.test(text))kind='connection_limit';
    else if(code==='auth_failed'||code==='authentication_failed')kind='auth';
    else if(code==='not_authorized'||/\bnot[\s_-]+authori[sz]ed\b|\b(?:subscription|entitlement)[\s_-]+(?:required|denied|missing)\b/i.test(text))kind='entitlement';
    else if(code==='error'||code==='protocol_error')kind='protocol';
    return {kind,code,reason};
  }
  class Book {
    constructor(symbols) { this.symbols = new Set(symbols); this.rows = new Map(); }
    row(t) { if (!this.rows.has(t)) this.rows.set(t,{ticker:t}); return this.rows.get(t); }
    price(t,p,ts,now,source) {
      ts = timestamp(ts,now);
      if (!this.symbols.has(t) || !pos(p) || ts === null) return false;
      const r = this.row(t);
      if (r.priceAt != null && ts < r.priceAt) return false;
      Object.assign(r,{price:Number(p),priceAt:ts,source}); return true;
    }
    quote(t,bid,ask,ts,now,sequence) {
      ts = timestamp(ts,now);
      if (!this.symbols.has(t) || !pos(bid) || !pos(ask) || Number(ask)<Number(bid) || ts === null) return false;
      const r = this.row(t);
      if (r.quoteAt != null && ts < r.quoteAt) return false;
      const ordered=Number.isSafeInteger(sequence)&&sequence>=0;
      if (r.quoteAt != null && day(ts)===day(r.quoteAt)) {
        if(ordered&&r.quoteSequence!=null&&sequence<r.quoteSequence)return false;
        if(!ordered&&ts===r.quoteAt&&r.quoteSequence!=null)return false;
      }
      Object.assign(r,{bid:Number(bid),ask:Number(ask),quoteAt:ts,quoteSequence:ordered?sequence:null}); return true;
    }
    trade(t,p,ts,now,sequence,conditions=[]) {
      ts=timestamp(ts,now);
      if(!this.symbols.has(t)||!pos(p)||ts===null)return false;
      const r=this.row(t),ordered=Number.isSafeInteger(sequence)&&sequence>=0;
      if(r.tradeAt!=null&&(ts<r.tradeAt||(day(ts)===day(r.tradeAt)&&ordered&&r.tradeSequence!=null&&sequence<=r.tradeSequence)))return false;
      Object.assign(r,{tradePrice:Number(p),tradeAt:ts,tradeSequence:ordered?sequence:null,
        conditions:Array.isArray(conditions)?conditions.filter(Number.isInteger):[]});return true;
    }
    snapshot(rows,now) {
      for (const x of rows) {
        if (!this.symbols.has(x.ticker)) continue;
        const r = this.row(x.ticker);
        if (pos(x.prevDay?.c)) {r.previousClose = Number(x.prevDay.c);r.previousCloseSession=day(now);}
        if (pos(x.prevDay?.v)) {r.previousVolume=Number(x.prevDay.v);r.previousVolumeSession=day(now);}
        this.sessionData(x.ticker,x.day?.o,x.min?.av??x.day?.v,x.min?.t,now);
        // min.c follows aggregate eligibility rules, unlike an arbitrary last trade.
        if (pos(x.min?.c)) this.price(x.ticker,x.min.c,x.min.t,now,'分鐘快照');
        if(x.lastTrade)this.trade(x.ticker,x.lastTrade.p,x.lastTrade.t,now,x.lastTrade.q,x.lastTrade.c);
        if (x.lastQuote) this.quote(x.ticker,x.lastQuote.p,x.lastQuote.P,x.lastQuote.t,now);
      }
    }
    event(x,now) {
      if (x.ev === 'A') {
        this.sessionData(x.sym,x.op,x.av,x.e,now);
        return this.price(x.sym,x.c,x.e,now,'秒級成交');
      }
      if (x.ev === 'Q') return this.quote(x.sym,x.bp,x.ap,x.t,now,x.q);
      if (x.ev === 'T') return this.trade(x.sym,x.p,x.t,now,x.q,x.c);
      return false;
    }
    sessionData(t,open,volume,ts,now) {
      ts=timestamp(ts,now);
      if(!this.symbols.has(t)||ts===null||day(ts)!==day(now))return;
      const r=this.row(t);
      if(pos(open)&&minuteET(ts)>=570&&(!r.openAt||ts>=r.openAt))
        Object.assign(r,{officialOpen:Number(open),openAt:ts,openSession:day(ts)});
      if(volume!=null&&Number.isFinite(Number(volume))&&Number(volume)>=0&&(!r.volumeAt||ts>=r.volumeAt))
        Object.assign(r,{volume:Number(volume),volumeAt:ts,volumeSession:day(ts)});
    }
  }
  // Raw last prints are displayed separately; they never rewrite eligible index prices.
  function displayed(r) {
    if(!r)return null;
    return r.tradeAt!=null&&(!r.priceAt||r.tradeAt>=r.priceAt)?
      {price:r.tradePrice,priceAt:r.tradeAt,source:'逐筆成交',conditions:r.conditions}:r;
  }
  const etClock=new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function minuteET(t) {const [h,m]=etClock.format(new Date(t)).split(':').map(Number);return h*60+m;}
  class Minutes {
    constructor(session){this.session=session;this.rows=new Map();}
    add(t,c,at,now,complete=false) {
      t=timestamp(t,now);at=timestamp(at,now);
      if(t===null||at===null||!pos(c)||day(t)!==this.session||minuteET(t)<240||minuteET(t)>=1200)return false;
      const k=Math.floor(t/60000)*60000,old=this.rows.get(k);
      if(old&&(old.at>at||(old.at===at&&old.complete&&!complete)))return false;
      this.rows.set(k,{t:k,c:Number(c),at,complete});return true;
    }
    seed(rows,now) {for(const r of rows||[])if(Number(r.t)+59999<=now)this.add(r.t,r.c,Number(r.t)+59999,now,true);}
    event(x,now) {return ['A','AM'].includes(x.ev)&&this.add(x.s??x.e,x.c,x.e,now,x.ev==='AM');}
    values(){return [...this.rows.values()].sort((a,b)=>a.t-b.t);}
  }
  // Full OHLC is required: a close-only line cannot reconstruct highs, lows or opens.
  // Completed minute bars replace second samples, including late provider corrections.
  class FiveMinutes {
    constructor(session){this.session=session;this.minutes=new Map();}
    bar(x,t,at,now) {
      t=timestamp(t,now);at=timestamp(at,now);
      const o=Number(x.o),h=Number(x.h),l=Number(x.l),c=Number(x.c);
      if(t===null||at===null||at<t||day(t)!==this.session||minuteET(t)<240||minuteET(t)>=1200||
        ![o,h,l,c].every(pos)||h<Math.max(o,c,l)||l>Math.min(o,c,h))return null;
      // v/dv is this interval's volume; av/dav is a cumulative daily total.
      // Keep unknown distinct from genuine zero, and retain fractional shares.
      const raw=x.dv??x.v;
      const v=(typeof raw==='number'||typeof raw==='string'&&raw.trim()!=='')&&
        Number.isFinite(Number(raw))&&Number(raw)>=0?Number(raw):null;
      return {t,at,o,h,l,c,v};
    }
    minute(b) {
      const k=Math.floor(b.t/60000)*60000,old=this.minutes.get(k);
      if(old?.full&&old.full.at>b.at)return false;
      this.minutes.set(k,{full:{...b,t:k},seconds:new Map()});return true;
    }
    seed(rows,now) {
      for(const r of rows||[]) {
        const t=Number(r.t);if(t%60000!==0||t+59999>now)continue;
        const b=this.bar(r,t,t+59999,now);if(b)this.minute(b);
      }
    }
    event(x,now) {
      if(!['A','AM'].includes(x.ev))return false;
      const b=this.bar(x,x.s,x.e,now);if(!b)return false;
      if(x.ev==='AM') {
        if(b.t%60000!==0||b.at<b.t+59999||b.at>b.t+60000||b.at>now)return false;
        return this.minute({...b,at:b.t+59999});
      }
      if(b.at-b.t>1000)return false;
      const k=Math.floor(b.t/60000)*60000,second=Math.floor(b.t/1000)*1000;
      let entry=this.minutes.get(k);
      if(entry?.full)return false;
      if(!entry){entry={full:null,seconds:new Map()};this.minutes.set(k,entry);}
      if(entry.seconds.get(second)?.at>b.at)return false;
      entry.seconds.set(second,b);return true;
    }
    values(now=Date.now()) {
      const groups=new Map();
      for(const [t,entry] of [...this.minutes].sort((a,b)=>a[0]-b[0])) {
        const samples=entry.full?[entry.full]:[...entry.seconds.values()].sort((a,b)=>a.t-b.t);
        if(!samples.length)continue;
        const m={t,o:samples[0].o,h:Math.max(...samples.map(x=>x.h)),l:Math.min(...samples.map(x=>x.l)),
          c:samples.at(-1).c,at:samples.at(-1).at,full:!!entry.full,
          v:samples.every(x=>x.v!==null)?samples.reduce((sum,x)=>sum+x.v,0):null};
        const k=Math.floor(t/300000)*300000;if(!groups.has(k))groups.set(k,[]);groups.get(k).push(m);
      }
      return [...groups].map(([t,ms])=>({t,end:t+300000,
        // A newly opened mid-minute stream cannot certify that minute's opening trade.
        o:ms[0].full?ms[0].o:null,h:Math.max(...ms.map(x=>x.h)),l:Math.min(...ms.map(x=>x.l)),
        c:ms.at(-1).c,at:ms.at(-1).at,partial:ms.some(x=>!x.full),
        v:ms.every(x=>x.v!==null)?ms.reduce((sum,x)=>sum+x.v,0):null,
        complete:t+300000<=now&&ms.every(x=>x.full)}));
    }
  }
  function transport({enabled,authenticated,lastReceivedAt,socketFailure},now) {
    if(!enabled)return '已暫停';
    if(socketFailure||!authenticated)return '快照模式 · 每分鐘查詢快照';
    if(!lastReceivedAt)return '串流已驗證 · 等候第一筆行情';
    if(now-lastReceivedAt>120000)return '串流超過兩分鐘未收新行情 · 快照備援';
    return '串流中';
  }
  function splitFactors(events,asof,today,symbols) {
    const f = Object.fromEntries(symbols.map(t=>[t,1]));
    for (const x of events) {
      if (!(x.ticker in f) || x.execution_date <= asof || x.execution_date > today) continue;
      if (!pos(x.split_from) || !pos(x.split_to)) throw Error('Invalid split ratio');
      f[x.ticker] *= Number(x.split_from)/Number(x.split_to);
    }
    return f;
  }
  const benchmarkSums=new WeakMap();
  function last199Sum(symbol) {
    if(Number.isFinite(symbol.sum_last_199)&&symbol.sum_last_199>0)return symbol.sum_last_199;
    if(benchmarkSums.has(symbol))return benchmarkSums.get(symbol);
    // Legacy packets store closes in each session's share units. Use them only
    // when their last 200 reproduce the verified average and the daily returns
    // confirm a common share basis across that entire window.
    const rows=symbol.rows.slice(-200),last=rows[rows.length-1];
    let sum=null;
    if(rows.length===200&&rows.every((r,i)=>Number.isFinite(r.close)&&r.close>0&&
        (!i||(r.date>rows[i-1].date&&Number.isFinite(r.change_pct)&&
          Math.abs(100*(r.close/rows[i-1].close-1)-r.change_pct)<0.000001)))) {
      const total=rows.reduce((s,r)=>s+r.close,0);
      if(Math.abs(total/200-last.ma200)<1e-8)sum=total-rows[0].close;
    }
    benchmarkSums.set(symbol,sum);
    return sum;
  }
  function liveBenchmarkMA(baseline,ticker,today,price,factor) {
    const packet=baseline?.benchmarks,symbol=packet?.symbols?.[ticker];
    if(!Number.isFinite(price)||price<=0||packet?.schema!==1||!symbol?.asof||
        symbol.status!=='ok'||symbol.asof!==packet.asof||symbol.asof!==baseline.asof||
        !Array.isArray(symbol.rows)||!symbol.rows.length)return null;
    const last=symbol.rows[symbol.rows.length-1];
    if(last.date!==symbol.asof||!Number.isFinite(last.ma200)||last.ma200<=0||
        !Number.isFinite(last.close)||last.close<=0)return null;
    let before;
    if(symbol.asof===today) {
      // The published 200-session average already includes today's official close.
      before=200*last.ma200-last.close;
    } else {
      if(symbol.asof>today||baseline.next_session!==today||!Number.isFinite(factor)||factor<=0)return null;
      const sum=last199Sum(symbol);
      if(sum==null)return null;
      before=sum*factor;
    }
    const ma=(before+price)/200;
    return Number.isFinite(ma)&&ma>0?ma:null;
  }
  function layer(baseline,g,book,market,factors,now) {
    const spec = baseline?.layers?.[g];
    const today = day(now);
    const active = market && (market.market === 'open' || market.earlyHours || market.afterHours);
    if (!spec) return {ready:false,reason:'收市指數基準未載入'};
    if (!active) return {ready:false,reason:'非交易時段；盤中試算暫停'};
    if (!factors || baseline.asof > today ||
        Date.parse(today)-Date.parse(baseline.asof) > 7*86400000) return {ready:false,reason:'拆股或前收基準未核實'};
    if(baseline.asof<today&&baseline.next_session!==today)return {ready:false,reason:'收市基準日期未跟上'};
    let sum=0,up=0,covered=0,carried=0,old=0;
    for (const t of spec.members) {
      const b = Number(baseline.closes[t])*factors[t], r=book.rows.get(t);
      if (!pos(b) || !r || !pos(r.price)) continue;
      // When the bundle is the prior close, independently check the snapshot's prior close.
      if (baseline.asof < today && (!pos(r.previousClose) ||
          Math.min(Math.abs(r.previousClose-b),Math.abs(r.previousClose*factors[t]-b)) > Math.max(.015,b*.0005))) continue;
      const priceDay=day(r.priceAt);
      if (priceDay > today || (priceDay < today && priceDay > baseline.asof)) continue;
      let p=r.price;
      if (priceDay <= baseline.asof && baseline.asof < today) {p=b;carried++;}
      else if (now-r.priceAt > 120000) old++;
      const ret=p/b-1;sum+=ret;if(ret>0)up++;covered++;
    }
    if (covered!==spec.members.length || !pos(spec.close) || !pos(spec.ema21))
      return {ready:false,covered,total:spec.members.length,reason:'成員或前收基準未齊'};
    const change=100*sum/covered,index=spec.close*(1+change/100);
    // One provisional daily observation, never EMA per tick.
    const ema21=baseline.asof<today ? spec.ema21+(index-spec.ema21)/11 : spec.ema21+(index-spec.close)/11;
    return {ready:true,index,change,ema21,above21:index/ema21*100-100,adv:100*up/covered,covered,total:covered,carried,old};
  }
  // Rankings use eligible aggregate prices, original membership and verified prior closes.
  // Missing / prior-session observations are excluded explicitly, never recycled as today's movers.
  function rankings(baseline,book,factors,now) {
    const today=day(now),groups={},rows=[];
    if(!baseline||!factors||baseline.next_session!==today||baseline.asof>=today)
      return {ready:false,reason:'今日前收基準待核實',groups,rows};
    for(const [g,spec] of Object.entries(baseline.layers)) {
      const members=[];
      for(const t of spec.members) {
        const b=Number(baseline.closes[t])*factors[t],r=book.rows.get(t);
        if(!pos(b)||!pos(r?.price)||day(r.priceAt)!==today||!pos(r.previousClose)||
          Math.min(Math.abs(r.previousClose-b),Math.abs(r.previousClose*factors[t]-b))>Math.max(.015,b*.0005))continue;
        const x={t,g,c:100*(r.price/b-1),at:r.priceAt,old:now-r.priceAt>120000};members.push(x);rows.push(x);
      }
      const sorted=members.map(x=>x.c).sort((a,b)=>a-b),n=sorted.length,mean=n?sorted.reduce((a,b)=>a+b,0)/n:0;
      groups[g]={ready:n===spec.members.length,covered:n,total:spec.members.length,
        med:n?(sorted[Math.floor((n-1)/2)]+sorted[Math.floor(n/2)])/2:null,
        sig:n?Math.sqrt(sorted.reduce((s,x)=>s+(x-mean)**2,0)/n):null,
        up:n?100*members.filter(x=>x.c>0).length/n:null,old:members.filter(x=>x.old).length,
        at:n?Math.max(...members.map(x=>x.at)):null};
    }
    rows.sort((a,b)=>b.c-a.c||a.t.localeCompare(b.t));
    return {ready:true,groups,rows,total:Object.values(baseline.layers).reduce((s,g)=>s+g.members.length,0),
      top:rows.filter(x=>x.c>0).slice(0,5),bottom:[...rows].reverse().filter(x=>x.c<0).slice(0,5)};
  }
  // Same cohorts and formulas as daily_pdf.py, but current eligible prices.
  // Missing inputs never become zero / unchanged prices. Final daily signals remain separate.
  function metrics(packet,book,now) {
    const session=day(now),members=Object.entries(packet.members||{}).flatMap(([g,ms])=>ms.map(m=>({t:m.t,g}))),rows=[];
    const median=xs=>{const a=[...xs].sort((a,b)=>a-b),n=a.length;return n?(a[Math.floor((n-1)/2)]+a[Math.floor(n/2)])/2:null;};
    for(const m of members) {
      const r=book.rows.get(m.t);
      if(!pos(r?.price)||day(r.priceAt)!==session||!pos(r.previousClose)||r.previousCloseSession!==session)continue;
      rows.push({...m,c:100*(r.price/r.previousClose-1),at:r.priceAt,old:now-r.priceAt>120000,
        gap:r.openSession===session?100*(r.officialOpen/r.previousClose-1):null,
        o2n:r.openSession===session?100*(r.price/r.officialOpen-1):null,
        volumeReady:r.volumeSession===session&&r.previousVolumeSession===session&&pos(r.previousVolume),
        volume:r.volume,previousVolume:r.previousVolume,volumeAt:r.volumeAt});
    }
    const total=members.length,ready=total>0&&rows.length===total;
    const cap=rows.filter(x=>['L1','L2','L3','Q','SP','M'].includes(x.g)),sw=rows.filter(x=>['L4','L5','L6'].includes(x.g));
    const opened=rows.filter(x=>x.gap!==null),gaps=opened.filter(x=>x.gap>5),vols=rows.filter(x=>x.volumeReady);
    const themes=(packet.tags||[]).map(t=>{const rs=rows.filter(x=>t.members.includes(x.t));return {covered:rs.length,total:t.members.length,ready:rs.length===t.members.length&&rs.length>0,med:median(rs.map(x=>x.c)),up:rs.length?100*rs.filter(x=>x.c>0).length/rs.length:null,old:rs.filter(x=>x.old).length};});
    return {session,ready,total,covered:rows.length,rows,old:rows.filter(x=>x.old).length,at:rows.length?Math.max(...rows.map(x=>x.at)):null,
      capdiff:ready&&cap.length&&sw.length?median(cap.map(x=>x.c))-median(sw.map(x=>x.c)):null,
      adv:ready?100*rows.filter(x=>x.c>0).length/total:null,
      gap:{ready:ready&&opened.length===total,covered:opened.length,n:gaps.length,win:gaps.length?100*gaps.filter(x=>x.o2n>0).length/gaps.length:null,med:median(gaps.map(x=>x.o2n))},
      bursts:{ready:ready&&vols.length===total,covered:vols.length,up:vols.filter(x=>x.c>=4&&x.volume>x.previousVolume).length,down:vols.filter(x=>x.c<=-4&&x.volume>x.previousVolume).length,old:vols.filter(x=>now-x.volumeAt>120000).length},themes};
  }
  // Completed daily packets are authoritative. Never feed a same-day closing
  // baseline back into an intraday ranking or a second daily EMA observation.
  function analysisView(packetDate,baseline,market,now,requested='live') {
    const today=day(now),fresh=market&&Math.abs(now-Date.parse(market.serverTime))<180000;
    const active=fresh&&(market.market==='open'||market.earlyHours||market.afterHours);
    const eligible=!!(packetDate<today&&baseline?.asof<today&&
      baseline?.next_session===today&&active);
    return {eligible,live:eligible&&requested==='live'};
  }
  // A verified dated close remains usable when the market is closed or the
  // provider is unavailable. Only the next active session needs live inputs.
  function layerView(packetDate,baseline,g,book,market,factors,now,requested='live') {
    if (analysisView(packetDate,baseline,market,now,requested).live)
      return {mode:'live',asof:day(now),...layer(baseline,g,book,market,factors,now)};
    const spec=baseline?.layers?.[g];
    if (baseline?.asof!==packetDate || !packetDate || packetDate>day(now))
      return {mode:'unavailable',ready:false,reason:'收市基準與報告日期不一致'};
    if (!pos(spec?.close)||!pos(spec?.ema21))
      return {mode:'unavailable',ready:false,reason:'收市指數資料不完整'};
    return {mode:'close',ready:true,asof:packetDate,index:Number(spec.close),ema21:Number(spec.ema21)};
  }
  function card(p,price,split) {
    if (!pos(price)) return '等候成交';
    if (split && split!==1) return '拆股後需核對原卡價位';
    if (price<=p.stop) return '低於原卡止蝕位';
    if (price>=p.tgt) return '已達原卡目標價';
    if (price>=p.bo) return '高於突破價；仍需核對成交量';
    if (price>=p.zone?.[0] && price<=p.zone?.[1]) return '在承接區；仍需收市確認';
    return `距突破 ${((p.bo/price-1)*100).toFixed(2)}%`;
  }
  return {Book,Minutes,FiveMinutes,day,minuteET,timestamp,displayed,transport,classifyStatus,splitFactors,liveBenchmarkMA,layer,layerView,rankings,metrics,analysisView,card};
});




