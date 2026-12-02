/* Proposed dated-membership overlay; private review asset, not deployed. */
(function () {
  'use strict';
  const C=window.MassiveLiveCore, savedName='ai-daily.massive.key.v1';
  if (!C) return;
  const state={key:'',book:null,baseline:null,market:null,factors:null,ws:null,generation:0,failures:0,
    phase:'未連接',detail:'',dataDetail:'',socketFailure:null,latest:null,quotes:[],charts:new Map(),controllers:new Set(),owner:crypto.randomUUID(),enabled:false};
  let cardEl,feedEl,tableEl,layerEl,statusEl,keyEl,rememberEl,leaseRelease,leaseTimer,leaseFallback=false;
  let reconnectTimer,handshakeTimer,stableTimer,refreshTimer,paintTimer,started=false,lastPacketDate='',lastPacketRevision='';
  let rankingView='live',statsView='live',refreshGeneration=null,watchdogTimer;
  const money=x=>Number.isFinite(x)?'$'+x.toFixed(x<1?4:2):'—';
  const pct=x=>(x>0?'+':'')+x.toFixed(2)+'%';
  const clock=t=>new Date(t).toLocaleString('zh-HK',{timeZone:'Asia/Hong_Kong',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})+' 香港';
  const benchmarkNames={SPY:'S&P 500 · 標普500',QQQ:'Nasdaq-100 · 納指100',DIA:'Dow Jones · 道指',IWM:'Russell 2000 · 小型股',SOXX:'Semiconductors · 半導體',RSP:'S&P 500 · 等權標普500',QQQE:'Nasdaq-100 · 等權納指100'};
  function node(tag,value,className) {const e=document.createElement(tag);if(value!=null)e.textContent=value;if(className)e.className=className;return e;}
  function message(phase,detail='') {state.phase=phase;state.detail=detail;paint();}
  function overlayMembers(){
    if(!state.latest && state.baseline){
      const b=state.baseline;
      if(b.next_session!==C.day(Date.now())&&b.closing_members)return Object.fromEntries(Object.entries(b.closing_members).map(([g,ts])=>[g,ts.map(t=>({t}))]));
      return Object.fromEntries(Object.entries(b.layers).map(([g,l])=>[g,l.members.map(t=>({t}))]));
    }
    return window.AIDailyMembershipGuard?.overlayMembers(state.latest,state.baseline,C.day(Date.now()))||state.latest?.members||{};}
  function transitionRoster(packet){
    const b=state.baseline;
    if(!packet||packet.date!==state.latest?.date||b?.asof!==packet.date||
       b.next_session!==C.day(Date.now())||!b.next_membership||b.membership?.version===b.next_membership.version)return null;
    return b;
  }
  function rankingRoster(packet){
    const b=transitionRoster(packet);
    return b&&C.analysisView(packet.date,b,state.market,Date.now(),rankingView).live?b:null;
  }
  function symbols() {return [...new Set(Object.values(overlayMembers()).flat().map(m=>m.t).concat(Object.keys(benchmarkNames),'SMH'))].filter(t=>/^[A-Z][A-Z0-9.\-]{0,14}$/.test(t));}
  async function deviceKey() {
    if (typeof KEY==='undefined'||!KEY) throw Error('Unlock');
    return crypto.subtle.importKey('raw',await crypto.subtle.exportKey('raw',KEY),{name:'AES-GCM'},false,['encrypt','decrypt']);
  }
  async function rememberKey(key) {
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const bytes=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},await deviceKey(),new TextEncoder().encode(key)));
    localStorage.setItem(savedName,JSON.stringify({iv:Array.from(iv),data:Array.from(bytes)}));
  }
  async function restoreKey() {
    try {const s=JSON.parse(localStorage.getItem(savedName)||'null');if(!s)return '';
      return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(s.iv)},await deviceKey(),new Uint8Array(s.data)));
    } catch (_) {return '';}
  }
  async function api(path,generation) {
    const url=new URL(path,'https://api.massive.com');
    if(url.origin!=='https://api.massive.com'||url.searchParams.has('apiKey'))throw Error('Origin');
    const ac=new AbortController();state.controllers.add(ac);const timer=setTimeout(()=>ac.abort(),10000);
    try {
      const r=await fetch(url,{headers:{Authorization:'Bearer '+state.key},cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:ac.signal});
      if(generation!==state.generation)throw Error('Cancelled');
      if(!r.ok)throw Error(r.status===401||r.status===403?'Authorization':r.status===429?'Rate limit':'Network');
      const j=await r.json();if(generation!==state.generation)throw Error('Cancelled');
      if(j.status==='NOT_AUTHORIZED')throw Error('Authorization');if(j.status==='ERROR')throw Error('Provider error');return j;
    } finally {clearTimeout(timer);state.controllers.delete(ac);}
  }
  async function loadBaseline(g=state.generation) {
    const ac=new AbortController();state.controllers.add(ac);const timer=setTimeout(()=>ac.abort(),10000);
    try {const r=await fetch('live_baseline.enc?t='+Date.now(),{cache:'no-store',signal:ac.signal});
      if(!r.ok)throw Error('Baseline');const b=await dec(await r.arrayBuffer());
      if(g!==state.generation)return;
      if(!window.AIDailyMembershipGuard)throw Error('Membership guard unavailable');
      const manifest=b.membership_manifest;
      try {
        await window.AIDailyMembershipGuard.baseline(b,manifest,crypto);
        if(state.latest)window.AIDailyMembershipGuard.liveIndex(state.latest,b);state.indexError=null;
      }
      catch(error){state.baseline=null;state.factors=null;state.indexError=error.message;throw error;}
      if(g!==state.generation)return;
      const before=new Set(symbols());
      state.baseline=b;
      const after=symbols();if(state.book)state.book.symbols=new Set(after);
      if(state.ws?.readyState===1&&state.authenticated){
        const added=after.filter(t=>!before.has(t)),removed=[...before].filter(t=>!after.includes(t));
        if(removed.length)state.ws.send(JSON.stringify({action:'unsubscribe',params:removed.map(t=>'A.'+t).join(',')}));
        if(added.length)state.ws.send(JSON.stringify({action:'subscribe',params:added.map(t=>'A.'+t).join(',')}));
      }
    } catch (_) { /* Retain dated baseline; its session checks still apply. */ }
    finally {clearTimeout(timer);state.controllers.delete(ac);}
  }
  async function refresh(g) {
    if(!state.key||g!==state.generation||refreshGeneration===g)return;
    refreshGeneration=g;
    if(!state.latest&&!state.baseline){
      const query=encodeURIComponent(symbols().join(','));
      api('/v2/snapshot/locale/us/markets/stocks/tickers?include_otc=false&tickers='+query,g).then(value=>{
        if(g===state.generation&&Array.isArray(value.tickers)){state.book.snapshot(value.tickers,Date.now());paint();}
      }).catch(()=>{});
    }
    await loadBaseline(g);
    if(g!==state.generation){refreshGeneration=null;return;}
    const ts=symbols();let warnings=[];
    const apply=(index,value)=>{
      if(g!==state.generation)return value;
      if(index===0)state.market=value;
      if(index===1&&Array.isArray(value.tickers)) {
        state.book.snapshot(value.tickers,Date.now());state.snapshotCount=value.tickers.filter(x=>ts.includes(x.ticker)).length;
        state.lastSnapshotAt=Date.now();
      }
      paint();return value;
    };
    const calls=await Promise.allSettled([
      api('/v1/marketstatus/now',g).then(x=>apply(0,x)),
      api('/v2/snapshot/locale/us/markets/stocks/tickers?include_otc=false&tickers='+encodeURIComponent(ts.join(',')),g).then(x=>apply(1,x))
    ]);
    if(g!==state.generation)return;
    // REST endpoint refusal must not kill an independently authenticated stream.
    if(calls[1].status==='rejected'&&calls[1].reason.message==='Authorization')warnings.push('快照驗證未通過；請核對 key／權限，串流獨立運作');
    if(calls[0].status==='fulfilled')state.market=calls[0].value;else {state.market=null;warnings.push('市場狀態未核實');}
    if(calls[1].status==='fulfilled'&&Array.isArray(calls[1].value.tickers)) {
      state.book.snapshot(calls[1].value.tickers,Date.now());state.snapshotCount=calls[1].value.tickers.filter(x=>ts.includes(x.ticker)).length;
      if(state.snapshotCount!==ts.length)warnings.push('行情快照 '+state.snapshotCount+'/'+ts.length);
    } else warnings.push('快照暫未取得；保留已收到嘅報價時間');
    state.factors=null;
    const factorAsOf=state.baseline?.asof;
    if(state.baseline)try {
      const today=C.day(Date.now());
      if(state.baseline.asof===today)state.factors=Object.fromEntries(ts.map(t=>[t,1]));
      else if(state.baseline.asof<today&&Date.parse(today)-Date.parse(state.baseline.asof)<=7*86400000) {
        const sp=await api('/stocks/v1/splits?execution_date.gt='+state.baseline.asof+'&execution_date.lte='+today+'&limit=5000',g);
        if(sp.next_url||!Array.isArray(sp.results))throw Error('Splits');
        state.factors=C.splitFactors(sp.results,state.baseline.asof,today,ts);
      }
      if(state.factors&&state.baseline?.asof===factorAsOf)state.benchmarkFactors={asof:factorAsOf,day:today,values:state.factors};
    } catch(_) {if(g!==state.generation)return;state.benchmarkFactors=null;warnings.push('拆股基準未核實；盤中指數暫停');}
    if(g!==state.generation)return;
    state.dataDetail=warnings.join(' · ');refreshGeneration=null;paint();
  }
  function closeSocket() {
    clearTimeout(reconnectTimer);clearTimeout(handshakeTimer);clearTimeout(stableTimer);
    const old=state.ws;state.ws=null;state.authenticated=false;
    if(old){old.onclose=null;old.onmessage=null;old.onerror=null;old.close();}
  }
  function clearTransport() {
    closeSocket();clearInterval(refreshTimer);clearInterval(watchdogTimer);refreshGeneration=null;
    for(const ac of state.controllers)ac.abort();state.controllers.clear();
  }
  function socketFallback(phase,detail) {
    // A stream refusal must not abort an independently working REST snapshot.
    state.socketFailure={phase,detail};closeSocket();releaseLease();message(phase,detail);
  }
  function releaseLease() {
    if(leaseRelease){leaseRelease();leaseRelease=null;}
    clearInterval(leaseTimer);
    if(leaseFallback)try {const x=JSON.parse(localStorage.getItem('ai-daily.massive.lease')||'null');if(x?.owner===state.owner)localStorage.removeItem('ai-daily.massive.lease');}catch(_){}
    leaseFallback=false;
  }
  function stop(phase='已暫停',detail='') {state.generation++;clearTransport();releaseLease();state.dataDetail='';message(phase,detail);}
  async function acquireLease(g) {
    if(navigator.locks) {
      return new Promise(resolve=>{
        navigator.locks.request('ai-daily-massive-stocks',{ifAvailable:true},async lock=>{
          if(!lock||g!==state.generation){resolve(false);return;}
          await new Promise(release=>{leaseRelease=release;resolve(true);});
        }).catch(()=>resolve(false));
      });
    }
    try {
      const name='ai-daily.massive.lease';let x=JSON.parse(localStorage.getItem(name)||'null');
      if(x&&x.owner!==state.owner&&x.until>Date.now())return false;
      const write=()=>localStorage.setItem(name,JSON.stringify({owner:state.owner,until:Date.now()+30000}));write();
      await new Promise(r=>setTimeout(r,150));x=JSON.parse(localStorage.getItem(name)||'null');
      if(x?.owner!==state.owner)return false;
      leaseFallback=true;leaseTimer=setInterval(()=>{
        const other=JSON.parse(localStorage.getItem(name)||'null');
        if(other?.owner!==state.owner)stop('另一分頁使用實時連線');else write();
      },10000);return true;
    }catch(_) {return false;}
  }
  function selectedQuotes() {
    const picks=[...(state.latest?.picks?.picks||[]),...(state.latest?.picks?.alt?.picks||[])].map(x=>x.t);
    const det=document.querySelector('#det');
    const open=det&&det.style.display!=='none'?det.querySelector('[data-live-symbol]')?.dataset.liveSymbol:null;
    return [...new Set((open?[open]:[]).concat(picks))].slice(0,10);
  }
  function updateQuotes() {
    if(state.ws?.readyState!==WebSocket.OPEN||!state.authenticated)return;
    const next=selectedQuotes(),old=state.quotes;
    const removed=old.filter(t=>!next.includes(t)),added=next.filter(t=>!old.includes(t));
    const channels=ts=>ts.flatMap(t=>['T.','Q.','AM.'].map(c=>c+t)).join(',');
    if(removed.length)state.ws.send(JSON.stringify({action:'unsubscribe',params:channels(removed)}));
    if(added.length)state.ws.send(JSON.stringify({action:'subscribe',params:channels(added)}));
    state.quotes=next;
  }
  function connectSocket(g) {
    if(g!==state.generation||!state.key||document.hidden)return;
    state.authenticated=false;state.lastReceivedAt=0;state.quotes=[];
    let ws;
    try {ws=new WebSocket('wss://socket.massive.com/stocks');}catch(_){socketFallback('串流連線未能建立','價格快照繼續每分鐘更新；按重新連線再試。');return;}
    state.ws=ws;
    message('連線中');
    handshakeTimer=setTimeout(()=>{if(state.ws===ws){state.detail='連線驗證逾時';ws.close();}},20000);
    ws.onopen=()=>{if(g===state.generation)ws.send(JSON.stringify({action:'auth',params:state.key}));};
    ws.onmessage=ev=>{
      if(g!==state.generation||state.ws!==ws)return;
      let xs;try{xs=JSON.parse(ev.data);}catch(_){return;}if(!Array.isArray(xs))return;
      for(const x of xs) {
        if(x.ev==='status') {
          const failure=C.classifyStatus(x,state.key);
          if(['connection_limit','auth','entitlement','protocol'].includes(failure.kind)) {
            const phases={connection_limit:'串流連線數已滿',auth:'串流驗證未通過',entitlement:'串流行情權限未通過',protocol:'串流請求未通過'};
            const hints={connection_limit:'關閉其他使用同一帳戶嘅實時連線，等 30 秒後按重新連線。',auth:'Massive 拒絕串流驗證；快照權限另行核實。',entitlement:'Massive 拒絕呢個串流頻道；請核對 Stocks 實時權限及已簽協議。',protocol:'Massive 拒絕串流請求；價格快照繼續更新。'};
            socketFallback(phases[failure.kind],`Massive [${failure.code}]${failure.reason?' '+failure.reason:''} · ${hints[failure.kind]}`);return;
          }
          if(x.status==='auth_success') {
            clearTimeout(handshakeTimer);state.authenticated=true;state.socketFailure=null;state.connectedAt=Date.now();
            ws.send(JSON.stringify({action:'subscribe',params:symbols().map(t=>'A.'+t).join(',')}));
            updateQuotes();message('已連線 · 等候行情');
            stableTimer=setTimeout(()=>{if(state.ws===ws&&state.lastReceivedAt)state.failures=0;},60000);
          }
        }else if(state.authenticated) {
          const now=Date.now(),priceAccepted=state.book.event(x,now);
          const chartAccepted=state.charts.get(x.sym)?.minutes.event(x,now);
          if(priceAccepted||chartAccepted){state.lastReceivedAt=now;state.phase='已連線 · 串流收到';}
        }
      }
    };
    ws.onerror=()=>{state.detail='網絡連線中斷';};
    ws.onclose=()=>{
      if(g!==state.generation||state.ws!==ws)return;
      clearTimeout(handshakeTimer);clearTimeout(stableTimer);state.ws=null;state.authenticated=false;
      if(++state.failures>5){
        message('網絡重連冷卻中','價格快照繼續更新；5 分鐘後自動再試。');
        reconnectTimer=setTimeout(()=>{if(g===state.generation){state.failures=0;connectSocket(g);}},300000);return;
      }
      // Massive may take 10–30 seconds to release a dropped account slot.
      const delay=30000+Math.floor(Math.random()*500);
      message('斷線 · 自動重連 '+state.failures+'/5');
      reconnectTimer=setTimeout(()=>{connectSocket(g);refresh(g);},delay);
    };
  }
  async function start(resetSocket=false) {
    if(!state.key)return;
    state.enabled=true;
    if(document.hidden){message('背景暫停','返回 App 後自動重新連線。');return;}
    if(resetSocket)state.socketFailure=null;
    stop('準備實時連線');const g=state.generation;
    refresh(g);refreshTimer=setInterval(()=>refresh(g),60000);
    watchdogTimer=setInterval(()=>{
      if(g!==state.generation||document.hidden||!state.enabled||!state.authenticated||state.socketFailure)return;
      const active=state.market&&(state.market.market==='open'||state.market.earlyHours||state.market.afterHours);
      if(active&&state.lastSnapshotAt&&Date.now()-state.lastSnapshotAt<120000&&Date.now()-(state.lastReceivedAt||state.connectedAt)>120000) {
        state.detail='串流停滯；保留快照並自動重連';state.ws?.close();
      }
    },15000);
    if(state.socketFailure){message(state.socketFailure.phase,state.socketFailure.detail);return;}
    if(!await acquireLease(g)){if(g===state.generation)message('另一分頁使用實時連線','呢個分頁每分鐘查詢價格快照。');return;}
    if(g!==state.generation){releaseLease();return;}
    state.failures=0;connectSocket(g);
  }
  function priceLine(t,now) {
    const r=C.displayed(state.book?.rows.get(t));
    if(!r?.price)return !state.key?'未連接：請在上方輸入本機 Massive key':!state.enabled?'已暫停：按重新連線':`等候報價 · ${state.phase}${state.dataDetail?' · '+state.dataDetail:''}`;
    const base=state.baseline?.closes?.[t],factor=state.factors?.[t];
    const change=base&&factor?` · ${pct((r.price/(base*factor)-1)*100)} vs ${state.baseline.asof} 收市`:'';
    const age=now-r.priceAt;
    return `${money(r.price)}${change} · ${clock(r.priceAt)} · ${r.source}${age>120000?' · 資料過時／最後可用價':''}`;
  }
  async function chartData(t) {
    if(!state.key||!state.enabled||document.hidden)return;
    const now=Date.now(),session=C.day(now),g=state.generation;
    let entry=state.charts.get(t);
    if(!entry||entry.minutes.session!==session) {
      entry={minutes:new C.FiveMinutes(session),attempt:0,pending:false};state.charts.set(t,entry);
      if(state.charts.size>10)state.charts.delete(state.charts.keys().next().value);
    }
    if(entry.pending||now-entry.attempt<60000)return;
    entry.pending=true;entry.attempt=now;
    try {
      const j=await api('/v2/aggs/ticker/'+encodeURIComponent(t)+'/range/1/minute/'+session+'/'+session+'?adjusted=false&sort=asc&limit=2000',g);
      if(g!==state.generation)return;
      if(j.next_url||!Array.isArray(j.results))throw Error('Incomplete chart');
      entry.minutes.seed(j.results,Date.now());entry.error='';
    }catch(_){if(g===state.generation)entry.error='分鐘歷史未取得；保留已收到行情';}
    finally{entry.pending=false;}
  }
  function paintDetail(now,historical) {
    const det=document.querySelector('#det'),t=det?.querySelector('[data-live-symbol]')?.dataset.liveSymbol;
    if(!t||det.style.display==='none')return;
    let box=det.querySelector('[data-intraday]');
    if(!box){box=node('section');box.dataset.intraday='';det.querySelector('[data-live-symbol]').after(box);}
    box.hidden=historical;if(historical)return;
    chartData(t);
    const r=state.book.rows.get(t),p=C.displayed(r),entry=state.charts.get(t),bars=entry?.minutes.values(now)||[];
    const signature=JSON.stringify([p,r?.bid,r?.ask,r?.quoteAt,bars,entry?.selected,entry?.error,Math.floor(now/1000),state.enabled]);
    if(box.dataset.signature===signature)return;box.dataset.signature=signature;box.replaceChildren();
    const base=state.baseline?.closes?.[t],factor=state.factors?.[t];
    const validBase=base&&factor&&state.baseline?.next_session===C.day(now);
    box.append(node('b','今日 '+C.day(now)+' · '+(p&&validBase?pct((p.price/(base*factor)-1)*100):'基準待核實')));
    box.append(node('div',r?.bid&&r?.ask?`買 ${money(r.bid)} / 賣 ${money(r.ask)} · ${clock(r.quoteAt)}${now-r.quoteAt>120000?' · 買賣盤過時':''}`:'等候即時買賣盤','lab'));
    if(bars.length) {
      const selected=bars.find(b=>b.t===entry.selected)||bars.at(-1);
      const time=t=>new Date(t).toLocaleTimeString('en-GB',{timeZone:'Asia/Hong_Kong',hour:'2-digit',minute:'2-digit',hour12:false});
      const heading=node('div','5 分鐘 OHLC + 成交量 · 香港時間','lab');heading.style.marginTop='8px';box.append(heading);
      const W=536,H=334,left=10,right=66,top=14,bottom=30,priceBottom=206,volumeTop=242,volumeBottom=H-bottom;
      const volumeFormat=new Intl.NumberFormat('en-US',{maximumFractionDigits:6});
      const volumeText=b=>b.v==null?'—（成交量未提供）':volumeFormat.format(b.v)+' 股'+(b.partial?' · 暫計，待完整分鐘資料':!b.complete?' · 累積中':'');
      const compactVolume=v=>v>=1e9?(v/1e9).toFixed(1)+'B':v>=1e6?(v/1e6).toFixed(1)+'M':v>=1e3?(v/1e3).toFixed(1)+'K':String(Math.round(v*100)/100);
      const lo=Math.min(...bars.map(b=>b.l)),hi=Math.max(...bars.map(b=>b.h)),margin=Math.max((hi-lo)*.06,.01),low=lo-margin,high=hi+margin;
      const start=bars[0].t,end=bars.at(-1).end,span=Math.max(300000,end-start);
      const x=t=>left+(t-start)/span*(W-left-right),y=p=>top+(high-p)/(high-low)*(priceBottom-top);
      const tick=Math.min(3.5,(W-left-right)/(span/300000)*.3);
      const volumeMax=Math.max(1,...bars.filter(b=>b.v!=null).map(b=>b.v)),volumeWidth=Math.max(.6,Math.min(8,(W-left-right)/(span/300000)*.68));
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox',`0 0 ${W} ${H}`);svg.setAttribute('aria-label','今日五分鐘 OHLC 及成交量圖');svg.setAttribute('role','img');svg.style.cssText='width:100%;background:#10151f;border-radius:8px;margin-top:6px;cursor:crosshair';
      const add=(tag,attrs,text)=>{const el=document.createElementNS(svg.namespaceURI,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);if(text!=null)el.textContent=text;svg.append(el);return el;};
      for(let i=0;i<4;i++) {
        const p=low+(high-low)*i/3,py=y(p);
        add('line',{x1:left,x2:W-right,y1:py,y2:py,stroke:'#283145','stroke-width':.6});
        add('text',{x:W-right+5,y:py+4,fill:'#9da7b9','font-size':12},money(p));
      }
      add('text',{x:left,y:volumeTop-10,fill:'#9da7b9','font-size':12},'成交量（股）');
      for(const v of [0,volumeMax]) {
        const vy=volumeBottom-v/volumeMax*(volumeBottom-volumeTop);
        add('line',{x1:left,x2:W-right,y1:vy,y2:vy,stroke:'#283145','stroke-width':.6});
        add('text',{x:W-right+5,y:vy+4,fill:'#9da7b9','font-size':12},compactVolume(v));
      }
      for(let i=0;i<4;i++) {
        const at=start+span*i/3;
        add('text',{x:x(at),y:H-9,fill:'#9da7b9','font-size':12,'text-anchor':i===0?'start':i===3?'end':'middle'},time(at));
      }
      const markerX=x(selected.t+150000);
      add('line',{x1:markerX,x2:markerX,y1:top,y2:H-bottom,stroke:'#687b9a','stroke-width':1,'stroke-dasharray':'2 3'});
      for(const b of bars) {
        const px=x(b.t+150000),color=b.o==null?'#83bae9':b.c>=b.o?'#4cc38a':'#ff7a6b';
        const d=`M${px},${y(b.h)}V${y(b.l)}`+(b.o==null?'':`M${px-tick},${y(b.o)}H${px}`)+`M${px},${y(b.c)}H${px+tick}`;
        const path=add('path',{d,fill:'none',stroke:color,'stroke-width':b.t===selected.t?1.9:1.2,'data-ohlc':b.t,'data-center-x':px,'data-open':b.o??'','data-high':b.h,'data-low':b.l,'data-close':b.c,'data-complete':b.complete});
        const title=document.createElementNS(svg.namespaceURI,'title');title.textContent=`${time(b.t)}–${time(b.end)} 開 ${money(b.o)} 高 ${money(b.h)} 低 ${money(b.l)} 收 ${money(b.c)} · 量 ${volumeText(b)}`;path.append(title);
        if(b.v!=null) {
          const height=b.v/volumeMax*(volumeBottom-volumeTop);
          const rect=add('rect',{x:px-volumeWidth/2,y:volumeBottom-height,width:volumeWidth,height,fill:color,opacity:b.t===selected.t?1:.65,
            'data-volume-bar':b.t,'data-volume':b.v,'data-volume-partial':b.partial||!b.complete});
          const vt=document.createElementNS(svg.namespaceURI,'title');vt.textContent=`${time(b.t)}–${time(b.end)} · 成交量 ${volumeText(b)}`;rect.append(vt);
        } else add('text',{x:px,y:volumeBottom-3,fill:'#9da7b9','font-size':10,'text-anchor':'middle','data-volume-missing':b.t},'—');
      }
      svg.onclick=e=>{
        const rect=svg.getBoundingClientRect(),px=(e.clientX-rect.left)*W/rect.width;
        entry.selected=bars.reduce((a,b)=>Math.abs(x(b.t+150000)-px)<Math.abs(x(a.t+150000)-px)?b:a).t;paint();
      };box.append(svg);
      const readout=node('div',`${time(selected.t)}–${time(selected.end)} · 開 ${money(selected.o)}　高 ${money(selected.h)}　低 ${money(selected.l)}　收 ${money(selected.c)}${selected.complete?' · 已完成':selected.end>now?' · 形成中':' · 待分鐘補齊'}${selected.o==null?' · 開價待完整分鐘資料':''}`,'lab');readout.dataset.barReadout='';box.append(readout);
      const volumeReadout=node('div','五分鐘成交量 '+volumeText(selected),'lab');volumeReadout.dataset.volumeReadout='';box.append(volumeReadout);
      const legend=node('div','上圖：左開／右收／直線高低；下圖：同時段成交量 · 點選價或量查看','lab');box.append(legend);
      if(entry.selected!=null){const latest=node('button','返回最新一條');latest.type='button';latest.onclick=()=>{entry.selected=null;paint();};box.append(latest);}
      if(now-bars.at(-1).at>120000)box.append(node('div','最後有成交區間 '+time(bars.at(-1).t)+'–'+time(bars.at(-1).end)+' · 尚未有較新合資格彙總','lab'));
    }else box.append(node('div','今日五分鐘圖：等候 OHLC 行情／載入歷史','lab'));
    if(entry?.error)box.append(node('div',entry.error,'lab'));
    box.append(node('div','五分鐘 bars 包括盤前、盤中及盤後合資格成交；無成交時段留空。逐筆最新價可能與彙總收價不同。','lab'));
  }
  function paintRankings() {
    if(!started||!state.latest||typeof D==='undefined'||!D)return;
    const now=Date.now(),historical=D.date!==state.latest.date;
    const view=C.analysisView(D.date,state.baseline,state.market,now,rankingView),live=!historical&&view.live;
    const title=document.getElementById('group-title'),topTitle=document.getElementById('top-title'),container=document.getElementById('grows'),tb=document.getElementById('tb');
    if(!title||!container||!tb)return;
    if((container.dataset.rosterKey||'')!==(rankingRoster(D)?.next_membership.manifest_sha256||'')){
      renderRows();
      return;
    }
    const result=C.rankings(state.baseline,state.book,state.factors,now),byTicker=new Map(result.rows.map(x=>[x.t,x]));
    const market=state.market,marketFresh=market&&Math.abs(now-Date.parse(market.serverTime))<180000;
    const session=marketFresh?(market.earlyHours?'盤前':market.afterHours?'盤後':market.market==='open'?'盤中':'休市最後行情'):'市場狀態待核實';
    const phase=state.enabled?C.transport(state,now):'已暫停／未連接';
    title.textContent='Group strength · '+(live?'今日 '+session:'收市 '+D.date);
    topTitle.textContent='Top 5 ↑ / Bottom 5 ↓ · '+(live?'今日 '+session:'收市 '+D.date);
    const toggle=document.getElementById('ranking-view');toggle.hidden=historical;toggle.disabled=!view.eligible;toggle.textContent=live?'顯示收市分析':view.eligible?'顯示今日排行':'已顯示最新收市分析';
    document.getElementById('group-status').textContent=live?
      '成員升跌幅中位數 · 對比上個交易日收市 · '+phase+' · 每秒更新排序；指數頁籤保留收市歷史。':
      '收市數字、五日走勢及排序 · '+D.date;
    const ordered=[...D.groups].sort((a,b)=>{
      const x=live?result.groups[a.g]:a,y=live?result.groups[b.g]:b,k=mode==='med'?'med':'sig';
      if(live&&!!x?.ready!==!!y?.ready)return x?.ready?-1:1;
      return (Number.isFinite(y?.[k])?y[k]:-Infinity)-(Number.isFinite(x?.[k])?x[k]:-Infinity)||a.g.localeCompare(b.g);
    });
    for(const g of ordered) {
      const el=container.querySelector('[data-g="'+g.g+'"]');if(!el)continue;
      const x=live?result.groups[g.g]:g,ready=live?x?.ready:true,med=el.querySelector('.gmed'),sub=el.querySelector('.gsub');
      med.textContent=ready?pct(x.med):'—';med.className='gmed '+(ready?cls(x.med):'neu');
      sub.textContent=ready?(live?'上漲 '+x.up.toFixed(1)+'% · σ '+x.sig.toFixed(1):'adv '+g.up+'% · pos '+g.rp.toFixed(2)+' · σ '+g.sig.toFixed(1)):'今日 '+(x?.covered||0)+'/'+(x?.total||D.members[g.g].length);
      const spark=el.querySelector('.spark');if(spark)spark.style.display=live?'none':'';
      el.querySelector('.gname').style.flex=live?'1':'';
      const caption=el.querySelector('[data-group-caption]');
      caption.textContent=live?(ready?'今日 '+C.day(now)+' · '+x.covered+'/'+x.total+' · 最新成交 '+clock(x.at)+(x.old?' · '+x.old+' 隻超過兩分鐘未成交':''):(result.reason||'等候全部成員今日成交及前收驗證')):'收市分析 · '+D.date+' · 五日走勢';
      el.querySelectorAll('[data-member-return]').forEach(b=>{
        const t=b.dataset.memberReturn,m=live?byTicker.get(t):D.members[g.g].find(m=>m.t===t);
        b.textContent=m?pct(m.c):'等候今日成交';b.className=m?cls(m.c):'neu';
        b.title=live&&m?'合資格成交 '+clock(m.at)+(m.old?' · 超過兩分鐘':''):live?'今日行情／前收基準未齊':'收市 '+D.date;
      });
    }
    // Move existing rows only when order changes: expanded members / index charts survive ticks.
    ordered.forEach((g,i)=>{const el=container.querySelector('[data-g="'+g.g+'"]');if(el&&container.children[i]!==el)container.insertBefore(el,container.children[i]||null);});
    const status=document.getElementById('top-status');
    status.textContent=live?(result.ready?'今日有效成交 '+result.rows.length+'/'+result.total+' · 升／跌各最多五隻 · '+phase+' · 超過兩分鐘嘅最後成交會標示':result.reason):'收市升跌幅 · '+D.date;
    const signature=JSON.stringify([live,D.date,live?result.top:D.top,live?result.bottom:D.bot,result.reason]);
    if(tb.dataset.rankSignature!==signature) {
      tb.dataset.rankSignature=signature;tb.replaceChildren();
      if(live) {
        for(const [label,list] of [['升幅',result.top||[]],['跌幅',result.bottom||[]]]) {
          const heading=node('div',label,'lab');heading.style.width='100%';tb.append(heading);
          for(const x of list) {
            const chip=node('button',null,'tag');chip.type='button';chip.dataset.rankTicker=x.t;
            chip.append(node('b',pct(x.c),cls(x.c)),document.createTextNode(' '+x.t),node('small',short(nm(x.t),14)+' · '+x.g),node('small',clock(x.at)+(x.old?' · 最後成交／超過兩分鐘':'')));
            chip.onclick=()=>showT(x.t);tb.append(chip);
          }
          if(!list.length)tb.append(node('span',result.ready?'暫無合資格'+label+'股票':'等候今日行情','lab'));
        }
      } else tb.innerHTML=D.top.map(x=>tagHtml(x,'pos')).join('')+D.bot.map(x=>tagHtml(x,'neg')).join('');
    }
  }
  function paintMetrics(now,historical) {
    const view=C.analysisView(D.date,state.baseline,state.market,now,statsView);
    const live=!historical&&view.live,m=C.metrics({...state.latest,members:overlayMembers()},state.book,now);
    const mode=C.transport(state,now),gap=m.gap,bursts=m.bursts;
    document.getElementById('closing-label').textContent=live?'今日市場統計 · '+m.session+' · 盤中暫算':'收市分析 · '+D.date+'（已完成交易日）';
    const toggle=document.getElementById('stats-view');toggle.hidden=historical;toggle.disabled=!view.eligible;toggle.textContent=live?'顯示收市分析':view.eligible?'返回今日盤中':'已顯示最新收市分析';
    document.getElementById('stats-status').textContent=live?`${mode} · 今日有效行情 ${m.covered}/${m.total}${m.at?' · 最新成員成交 '+clock(m.at):''}${m.old?' · '+m.old+' 隻超過兩分鐘未成交':''} · 合資格成交價對比上日收市；未作收市確認`:'歷史統計，不混入今日行情。';
    const missing=`等候全部成員今日報價 ${m.covered}/${m.total}`;
    const values=live?[
      ['Capex − Software',m.capdiff==null?'—':m.capdiff.toFixed(2)+' pp',m.capdiff,m.ready?'兩組成員升跌幅中位數之差':missing],
      ['Advancers (of '+m.total+')',m.adv==null?'—':m.adv.toFixed(1)+'%',m.adv==null?null:m.adv-50,m.ready?'最新價高於前收比例':missing],
      ['Gap >5% · 開市→現在',gap.ready?(gap.n?gap.win.toFixed(1)+'% ('+gap.n+' names)':'無 >5% 高開'):'—',gap.ready?gap.win-50:null,gap.ready?'目前高於開市價比例；未確認收市勝率':'開市／報價資料 '+gap.covered+'/'+m.total+'；盤前不計'],
      ['4% bursts · 盤中暫算',bursts.ready?bursts.up+'↑ / '+bursts.down+'↓':'—',bursts.ready?bursts.up-bursts.down:null,bursts.ready?'±4% 且今日累積量 > 上日全日量；未作收市確認'+(bursts.old?' · '+bursts.old+' 隻量資料超過兩分鐘':''):'價量資料 '+bursts.covered+'/'+m.total]
    ]:[
      ['Capex − Software',fp(D.bloc.cap-D.bloc.sw)+'pp',D.bloc.cap-D.bloc.sw,'收市 '+D.date],
      ['Advancers (of '+(D.usize||Object.values(D.members||{}).flat().length)+')',D.stats.up+'%',D.stats.up-50,'收市 '+D.date],
      ['Gap win rate (>5% gap-ups)',D.gapmon.n?D.gapmon.win+'% ('+D.gapmon.n+' names)':'none',D.gapmon.win-50,'收市 '+D.date],
      ['4% bursts (Pradeep)',D.up4+'↑ / '+D.dn4+'↓',D.up4-D.dn4,'收市 '+D.date]
    ];
    const explanations=[
      '硬件 L1+L2+L3+Q+SP+M 成員升跌中位數，減軟件 L4+L5+L6 成員升跌中位數。單位為百分點，唔係兩組指數之差。',
      '原有股票池中，今日合資格最新成交價高於上個交易日收市價嘅比例。缺資料唔會當作零升跌。',
      '只計正式開市價較前收高 >5% 嘅成員。勝率暫算＝最新合資格成交價高於開市價嘅比例，唔係最終收市勝率。',
      '沿用原公式：升跌 ≥+4%／≤−4%，而且今日累積成交量大於上日全日量。盤中數字會增減；唔用推算全日量，唔當成已確認收市訊號。'
    ];
    document.querySelectorAll('[data-stat]').forEach(el=>{
      const i=Number(el.dataset.stat),[label,value,sign,detail]=values[i];
      el.querySelector('[data-stat-label]').textContent=label+' ⓘ';
      const v=el.querySelector('[data-stat-value]');v.textContent=value;v.className='val '+(sign>0?'pos':sign<0?'neg':'neu');
      el.querySelector('[data-stat-status]').textContent=detail;
      el.onclick=live?()=>panel('<b>'+label+' · '+m.session+' · 盤中暫算</b><div style="margin:8px 0">'+value+'</div><div class="lab">'+explanations[i]+'</div><div class="lab" style="margin-top:8px">收市歷史請使用「顯示收市分析」。</div>'):[showCapSw,showAdv,showGap,showBurst][i];
    });
    document.querySelectorAll('[data-theme]').forEach(el=>{
      const i=Number(el.dataset.theme),x=live?m.themes[i]:D.tags[i],ready=live?x?.ready:true,v=el.querySelector('[data-theme-value]');
      v.textContent=ready?pct(x.med)+' median · advancers '+Number(x.up).toFixed(1)+'%':'— 等候成員行情';v.className='val '+(ready?cls(x.med):'neu');
      el.querySelector('[data-theme-status]').textContent=live?`今日 ${m.session} · ${x?.covered||0}/${x?.total||0} · ${mode}${x?.old?' · '+x.old+' 隻超過兩分鐘未成交':''} · 展開圖表保留收市歷史`:'收市 '+D.date;
    });
    const gapEl=document.getElementById('gap');
    gapEl.textContent=live?(gap.ready?(gap.n?`${gap.n} 隻高開 >5% · 開市→現在中位 ${pct(gap.med)} · 暫算勝率 ${gap.win.toFixed(1)}%`:'今日暫無 >5% 高開'):`今日開市／行情資料 ${gap.covered}/${m.total} · 未齊，不沿用昨日勝率`)+(m.old?' · 包含超過兩分鐘嘅最後成交':'')+' · '+mode:
      D.gapmon.n?`${D.gapmon.n} names gapped up >5% | open→close median ${pct(D.gapmon.med)} | win rate ${D.gapmon.win}% · 收市 ${D.date}`:'No >5% gap-ups · 收市 '+D.date;
    gapEl.onclick=live?()=>document.querySelector('[data-stat="2"]').click():showGap;
  }
  function benchmarkRows(t,date) {
    const packet=state.baseline?.benchmarks;
    if(packet?.schema!==1||!/^\d{4}-\d{2}-\d{2}$/.test(packet.asof||''))return [];
    const cutoff=[date,packet.asof,state.baseline.asof].sort()[0];
    const rows=packet.symbols?.[t]?.rows;
    if(!Array.isArray(rows))return [];
    return rows.filter(r=>r&&/^\d{4}-\d{2}-\d{2}$/.test(r.date||'')&&r.date<=cutoff&&Number.isFinite(r.close)&&r.close>0)
      .slice().sort((a,b)=>a.date.localeCompare(b.date));
  }
  function benchmarkClose(t,date,allowOlder=false) {
    const rows=benchmarkRows(t,date),own=rows.find(r=>r.date===date);
    if(own)return {...own,stale:false};
    // A legacy packet has only its own SPY / QQQ fields. Never reuse QQQ for another ETF.
    if(D?.date===date&&t==='SPY'&&D.spy) {
      const close=Number.isFinite(D.spy.px)&&D.spy.px>0?D.spy.px:null;
      const distance=Number.isFinite(D.spy.ma200)?D.spy.ma200:null;
      if(close!==null||Number.isFinite(D.spy.chg)||distance!==null)return {date,close,
        change_pct:Number.isFinite(D.spy.chg)?D.spy.chg:null,distance_pct:distance,
        ma200:close!==null&&distance!==null&&distance>-100?close/(1+distance/100):null,stale:false,legacy:true};
    }
    if(D?.date===date&&t==='QQQ'&&Number.isFinite(D.qqq))return {date,close:null,change_pct:D.qqq,ma200:null,distance_pct:null,stale:false,legacy:true};
    return allowOlder&&rows.length?{...rows[rows.length-1],stale:true}:null;
  }
  function benchmarkDate(historical,today) {
    const selected=D?.date,asof=state.baseline?.benchmarks?.asof;
    if(!historical&&asof===state.baseline?.asof&&asof<=today&&(!selected||asof>selected))return asof;
    return selected||today;
  }
  function benchmarkView(t,now,historical,session,active) {
    const today=C.day(now),baseline=state.baseline,packet=baseline?.benchmarks;
    const closeDate=benchmarkDate(historical,today);
    const closeTime=packet?.asof===today?Date.parse(packet.session_close_utc):NaN;
    const closing=benchmarkClose(t,closeDate,!historical);
    const row=state.book.rows.get(t),quote=C.displayed(row);
    const current=!historical&&Number.isFinite(quote?.price)&&quote.price>0&&Number.isFinite(quote.priceAt)&&
      quote.priceAt<=now&&C.day(quote.priceAt)===today&&
      !(closing?.date===today&&Number.isFinite(closeTime)&&quote.priceAt<=closeTime);
    const pending=!historical&&active&&!current&&closing?.date!==today;
    const fresh=current&&active&&state.enabled&&now-quote.priceAt<=120000;
    const returnReady=current&&Number.isFinite(row?.previousClose)&&row.previousClose>0&&row.previousCloseSession===today;
    const change=current?(returnReady?(quote.price/row.previousClose-1)*100:null):pending?null:closing?.change_pct;
    const price=current?quote.price:pending?null:closing?.close;
    const factors=state.benchmarkFactors;
    const factor=factors?.day===today&&factors.asof===baseline?.asof?factors.values[t]:null;
    const ma=current?C.liveBenchmarkMA(baseline,t,today,price,factor):pending?null:closing?.ma200;
    const distance=Number.isFinite(ma)&&ma>0&&Number.isFinite(price)?(price/ma-1)*100:
      !current&&!pending?closing?.distance_pct:null;
    const timing=current?(fresh?'即時':'最後成交'):pending?'即時待價':'收市';
    const trend=Number.isFinite(distance)?(distance>0?'Bull':'Bear'):null;
    const comparison=trend?`${timing} ${trend} · 距200DMA ${pct(distance)}`:
      pending?'等候即時成交':`${timing} · 200DMA 資料待核實`;
    const status=current?
      `${session} · ${clock(quote.priceAt)}${now-quote.priceAt>120000?' · 成交已逾兩分鐘':''} · ${returnReady?'日變幅 vs 上日收市':'日變幅基準待核實'}`:
      pending?`${session} · 等候本交易日成交`:closing?
      `${closing.stale?'最後可用收市':'收市'} ${closing.date} · 日變幅 vs 上日收市${historical?' · 歷史資料':''}`:
      `${closeDate} 收市資料未取得`;
    return {price,change,trend,comparison,status,closeDate:!current&&!pending?closing?.date:null};
  }
  function paintBenchmarks(now,historical,session,active) {
    if(!D?.date)return;
    const title=document.getElementById('benchmark-label');
    title.textContent=historical?'主要市場 · 收市歷史 '+D.date:'主要市場 · 最新行情 '+C.day(now);
    document.querySelectorAll('[data-benchmark]').forEach(el=>{
      const t=el.dataset.benchmark,v=benchmarkView(t,now,historical,session,active);
      const value=el.querySelector('[data-benchmark-return]');
      value.textContent=Number.isFinite(v.change)?pct(v.change):'—';value.className='val '+cls(v.change);
      el.querySelector('[data-benchmark-price]').textContent=money(v.price);
      const indicator=el.querySelector('[data-benchmark-ma]');
      indicator.className='lab '+(v.trend?(v.trend==='Bull'?'pos':'neg'):'neu');
      indicator.textContent=v.comparison;
      el.querySelector('[data-benchmark-status]').textContent=v.status;
      if(t==='SPY'){
        const chip=document.querySelector('[data-spy-regime]');
        if(chip)chip.textContent='SPY 長線 · '+v.comparison+(v.closeDate?' · '+v.closeDate:'');
      }
      const detail=document.querySelector(`[data-benchmark-inspect="${t}"]`);
      if(detail)detail.textContent=money(v.price)+' · '+v.comparison+' · '+v.status;
    });
  }
  function benchmarkChart(rows) {
    const points=rows.slice(-60).filter(r=>Number.isFinite(r.distance_pct));
    if(points.length<2)return '<div class="lab" style="margin:9px 0">可用均線歷史不足，暫未繪圖。</div>';
    const w=520,h=150,pad=18,lo=Math.min(0,...points.map(r=>r.distance_pct)),hi=Math.max(0,...points.map(r=>r.distance_pct)),range=hi-lo||1;
    const x=i=>pad+i*(w-pad*2)/(points.length-1),y=v=>h-pad-(v-lo)*(h-pad*2)/range;
    const line=points.map((r,i)=>x(i).toFixed(1)+','+y(r.distance_pct).toFixed(1)).join(' ');
    return `<div class="lab" style="margin:9px 0 4px">距200天線 · 最近${points.length}個有完整資料的交易日</div>`+
      `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="距200天平均線歷史，虛線為零" style="width:100%;height:auto;background:#10151f;border-radius:8px"><line x1="${pad}" x2="${w-pad}" y1="${y(0)}" y2="${y(0)}" stroke="#5c6577" stroke-dasharray="4 4"/><polyline points="${line}" fill="none" stroke="#83bae9" stroke-width="2"/>${points.map((r,i)=>`<circle cx="${x(i)}" cy="${y(r.distance_pct)}" r="2" fill="#83bae9"><title>${r.date} · ${pct(r.distance_pct)}</title></circle>`).join('')}</svg>`+
      `<div class="lab" style="display:flex;justify-content:space-between"><span>${points[0].date}</span><span>${points[points.length-1].date}</span></div>`;
  }
  function showBenchmark(t) {
    if(!benchmarkNames[t]||!D?.date)return;
    const historical=D.date!==state.latest.date,date=benchmarkDate(historical,C.day(Date.now()));
    const rows=benchmarkRows(t,date),exact=benchmarkClose(t,date,false);
    const visible=rows.slice(-10),selected=exact||(!historical?benchmarkClose(t,date,true):null);
    if(!visible.length&&exact)visible.push(exact);
    const descriptions={SPY:'追蹤標普500的大型股 ETF。原有長線 regime 仍由 SPY 的正式收市與200天線判斷。',
      QQQ:'追蹤 Nasdaq-100 的 ETF；這是納指100，與 Nasdaq Composite 綜合指數不同。QQQ 派貨日短線檔位另行顯示。',
      DIA:'追蹤 Dow Jones Industrial Average 的 ETF；道指由30隻藍籌股組成，按股價加權。',
      IWM:'追蹤 Russell 2000 的小型股 ETF，用來對照大型股以外的市場表現。',
      SOXX:'半導體行業 ETF，追蹤 NYSE Semiconductor Index；這個報價不是費城 SOX 指數點數。',
      QQQE:'追蹤 Nasdaq-100 Equal Weighted Index 的 ETF，與 QQQ 對照可觀察納指100的權重集中效果。',
      RSP:'等權標普500 ETF。與 SPY 比較可觀察權重集中情況；它並非升跌家數或完整市場寬度。'};
    const summary=selected?`<div style="margin:8px 0;font-size:13px">${selected.date} 收市 <b>${money(selected.close)}</b> · 日變幅 <b class="${cls(selected.change_pct)}">${Number.isFinite(selected.change_pct)?pct(selected.change_pct):'—'}</b><br>200DMA ${money(selected.ma200)} · 距離 <b class="${cls(selected.distance_pct)}">${Number.isFinite(selected.distance_pct)?pct(selected.distance_pct):'—'}</b>${selected.stale?'<br><span class="neg">資料過期，顯示最後可用收市。</span>':''}</div>`:
      `<div class="lab" style="margin:9px 0">${date} 收市資料未取得；未以其他日期補代。</div>`;
    const table=visible.length?`<table class="benchmark-detail-table"><thead><tr><th>收市日期</th><th>ETF 股價</th><th>日變幅</th><th>距200DMA</th></tr></thead><tbody>${visible.slice().reverse().map(r=>`<tr><td>${r.date}</td><td>${money(r.close)}</td><td class="${cls(r.change_pct)}">${Number.isFinite(r.change_pct)?pct(r.change_pct):'—'}</td><td class="${cls(r.distance_pct)}">${Number.isFinite(r.distance_pct)?pct(r.distance_pct):'—'}</td></tr>`).join('')}</tbody></table>`:'';
    const legacyChart=!historical&&(t==='SPY'||t==='QQQ')?`<button type="button" style="margin-top:9px" onclick="show${t}()">原有完整日線圖</button>`:'';
    panel(`<div data-benchmark-detail="${t}"><b>${benchmarkNames[t]} · ${t}</b><div class="lab" style="margin-top:6px">${descriptions[t]} 價格單位為美元／ETF 股。</div>${historical?'':'<div style="margin-top:8px" data-benchmark-inspect="'+t+'"></div>'}${summary}${benchmarkChart(rows)}${table}<div class="lab" style="margin-top:8px">均線與距離使用各日正式收市資料；少於200個交易日或資料未齊時顯示「—」。歷史只顯示至所選日期 ${date}。</div>${legacyChart}</div>`);
    if(!historical)paint();
  }
  function paint() {
    if(!started)return;
    const now=Date.now(),market=state.market;
    const marketFresh=market&&Math.abs(now-Date.parse(market.serverTime))<180000;
    const active=marketFresh&&(market.market==='open'||market.earlyHours||market.afterHours);
    const session=marketFresh?(market.earlyHours?'盤前':market.afterHours?'盤後':market.market==='open'?'正常交易時段':'休市'):'市場狀態未核實';
    const detail=[state.detail,state.dataDetail].filter(Boolean).join(' · ');
    const status=`${session} · ${state.phase}${detail?' · '+detail:''}`;
    if(statusEl.textContent!==status)statusEl.textContent=status;
    const rows=[...state.book.rows.values()],fresh=rows.filter(r=>r.priceAt&&now-r.priceAt<120000&&C.day(r.priceAt)===C.day(now)).length;
    feedEl.textContent=`${rows.filter(r=>C.displayed(r)?.price).length}/${state.book.symbols.size} 價格 · ${C.transport(state,now)}${state.lastReceivedAt?' · 最後收數 '+clock(state.lastReceivedAt):''} · ${active?fresh+' 個近兩分鐘有合資格成交':'顯示最後可用行情'} · 每秒自動更新畫面，毋須手動刷新`;
    if(!state.latest){
      const box=cardEl.querySelector('[data-live-benchmarks]');
      const query=cardEl.querySelector('[data-live-search]').value.trim().toUpperCase();
      const list=cardEl.querySelector('[data-price-details]').open?symbols().filter(t=>t.includes(query)):Object.keys(benchmarkNames);
      const target=cardEl.querySelector('[data-price-details]').open?tableEl:box;
      if(target!==box)box.textContent="";
      target.replaceChildren(...list.map(t=>{
        if(!benchmarkNames[t])return node('div',t+' · '+priceLine(t,now),'lab');
        const v=benchmarkView(t,now,false,session,active);
        return node('div',t+' · '+money(v.price)+' · '+v.comparison+' · '+v.status,'lab');
      }));
      cardEl.querySelector('[data-layer-details]').hidden=true;
      return;
    }
    cardEl.querySelector('[data-layer-details]').hidden=false;
    const historical=typeof D!=='undefined'&&D&&D.date!==state.latest.date;
    const hk=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Hong_Kong',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
    document.getElementById('session-clock').textContent=`香港日期 ${hk} · 美東日期 ${C.day(now)} · ${session} · 最新收市資料 ${state.latest.date}（收市歷史不等於今日盤中）`;
    paintBenchmarks(now,historical,session,active);
    const benchmarks=cardEl.querySelector('[data-live-benchmarks]');
    benchmarks.textContent='主要市場、日變幅及200天線比較見下方「主要市場」。';
    document.querySelectorAll('[data-live-symbol]').forEach(el=>{
      el.hidden=historical;
      if(!historical) {
        const r=C.displayed(state.book.rows.get(el.dataset.liveSymbol));el.title=priceLine(el.dataset.liveSymbol,now);
        if(r?.price&&el.dataset.price&&Number(el.dataset.price)!==r.price){el.classList.remove('tick-up','tick-down');void el.offsetWidth;el.classList.add(r.price>Number(el.dataset.price)?'tick-up':'tick-down');}
        if(r?.price)el.dataset.price=String(r.price);
        el.textContent=el.closest('.mchip')?(r?.price?'最新價 '+money(r.price)+' · '+clock(r.priceAt)+(now-r.priceAt>120000?' · 最後價':''):'最新價 等候報價'):'最新價 '+priceLine(el.dataset.liveSymbol,now);
      }
    });
    const warning=cardEl.querySelector('[data-history-warning]');warning.textContent=historical?'你正查閱歷史日；下方實時區獨立顯示今日行情。':'';
    const pickBox=cardEl.querySelector('[data-live-picks]');pickBox.replaceChildren();
    for(const p of [...(state.latest.picks?.picks||[]),...(state.latest.picks?.alt?.picks||[])]) {
      const r=C.displayed(state.book.rows.get(p.t)),comparison=state.factors?C.card(p,r?.price,state.factors[p.t]):'拆股基準待核實；只顯示價格';
      const el=node('div',`${p.t} ${money(r?.price)} · ${comparison}`,'lab');
      if(r?.priceAt&&now-r.priceAt>120000)el.append(node('span',' · 最後可用價，時間 '+clock(r.priceAt)));
      if(C.day(r?.priceAt||0)!==C.day(now))el.append(node('span',' · 未有今日成交確認'));
      pickBox.append(el);
    }
    {
      layerEl.replaceChildren();
      const layerLive=C.analysisView(state.latest.date,state.baseline,market,now).live;
      cardEl.querySelector('[data-layer-details] summary').textContent=layerLive?'九層盤中指數 · 試算 · '+C.day(now):'九層收市指數 · '+state.latest.date;
      cardEl.querySelector('[data-layer-note]').textContent=layerLive?
        '沿用原來成員及等權日鏈，使用合資格彙總價。試算未寫入收市歷史，未觸發接棒、FTD 或派貨裁決。':
        '顯示最近已發布交易日的正式收市指數及 21EMA；休市不影響已完成的收市結果。下一個有效交易時段自動恢復盤中試算。';
      for(const [g,spec] of Object.entries(state.baseline?.layers||{})) {
        const v=C.layerView(state.latest.date,state.baseline,g,state.book,market,state.factors,now);
        const text=v.mode==='close'?`${g} 正式收市 ${v.index.toFixed(2)}（${v.asof}） · 21EMA ${v.ema21.toFixed(2)}`:
          v.ready?`${g} ${v.index.toFixed(2)} · ${pct(v.change)} · 21EMA 試算 ${v.ema21.toFixed(2)} · 上漲 ${v.adv.toFixed(1)}%${v.carried?' · '+v.carried+' 隻沿用前收':''}${v.old?' · '+v.old+' 隻成交超過兩分鐘':''}`:
          `${g} · ${v.reason}${v.total?' '+v.covered+'/'+v.total:''} · 最近收市基準 ${spec.close.toFixed(2)}（${state.baseline.asof}）`;
        layerEl.append(node('div',text,'lab'));
        const inline=document.querySelector('[data-live-layer="'+g+'"]');
        if(inline){
          const live=!historical&&C.analysisView(D.date,state.baseline,market,now,rankingView).live;
          const closing=state.baseline.asof===D.date;
          inline.hidden=historical||(!live&&!closing);
          inline.textContent=live?((market?.earlyHours?'盤前':market?.afterHours?'盤後':'盤中')+'試算 · '+text):
            '正式收市 · '+D.date+' · '+g+' '+spec.close.toFixed(2)+' · 21EMA '+spec.ema21.toFixed(2);
        }
      }
      if(!state.baseline)layerEl.append(node('div',state.indexError?'指數基準與正式資料版本未能配對；暫停指數試算。實時價仍可使用。':'收市基準未載入；實時價仍可使用。','lab'));
    }
    paintMetrics(now,historical);paintRankings();paintDetail(now,historical);
    if(cardEl.querySelector('[data-price-details]').open) {
      tableEl.replaceChildren();const search=cardEl.querySelector('[data-live-search]').value.trim().toUpperCase();
      for(const t of symbols().filter(t=>!search||t.includes(search)||(nm(t)||'').toUpperCase().includes(search)).sort()) {
        const r=state.book.rows.get(t),row=node('div',null,'massive-price-row');row.dataset.ticker=t;
        const title=node('button',t);title.type='button';title.addEventListener('click',()=>{if(typeof showT==='function'&&findM(t))showT(t);});
        row.append(title,node('span',priceLine(t,now)));
        if(r?.bid&&r?.ask)row.append(node('small',`買 ${money(r.bid)} / 賣 ${money(r.ask)} · ${clock(r.quoteAt)}${now-r.quoteAt>120000?' · 最後買賣盤':''}`));
        tableEl.append(row);
      }
    }
    updateQuotes();
  }
  async function packetChanged(packet) {
    if(!packet||packet.date<lastPacketDate)return;
    if(lastPacketDate===packet.date&&lastPacketRevision===(packet.indexRevision||'')){paint();return;}
    lastPacketDate=packet.date;lastPacketRevision=packet.indexRevision||'';state.latest=packet;
    try {if(state.baseline)window.AIDailyMembershipGuard.liveIndex(packet,state.baseline);}
    catch(error){state.baseline=null;state.factors=null;state.indexError=error.message;}
    const previous=state.book;state.book=new C.Book(symbols());
    for(const [t,r] of previous?.rows||[])if(state.book.symbols.has(t))state.book.rows.set(t,r);
    if(started&&state.key&&state.enabled)await start();
    else if(started){await loadBaseline();paint();}
  }
  async function mount() {
    if(started||typeof KEY==='undefined'||!KEY)return;
    started=true;state.latest=D||null;lastPacketDate=D?.date||'';lastPacketRevision=D?.indexRevision||'';state.book=new C.Book(symbols());
    const css=node('style','.massive-price-row{display:grid;grid-template-columns:70px minmax(0,1fr);gap:3px 8px;padding:7px 0;border-bottom:1px solid #2a3448;font-size:12px}.massive-price-row small{grid-column:2;overflow-wrap:anywhere;color:#8a93a6}.massive-price-row button{align-self:start}.massive-live{min-width:0;max-width:100%;overflow-wrap:anywhere}.massive-live .lab{overflow-wrap:anywhere;min-width:0}.massive-live summary{cursor:pointer;padding:7px 0}.massive-live input{max-width:100%;box-sizing:border-box;font-size:16px}.live-quote,.mchip .live-quote{display:block;color:#83bae9;font-size:13px;font-weight:600;margin-top:3px}.massive-live-controls{display:flex;flex-wrap:wrap;gap:7px;margin:7px 0}');document.head.append(css);
    cardEl=node('section',null,'card massive-live');cardEl.id='massive-live';
    document.head.append(node('style','@keyframes tickUp{from{background:#19653e}to{background:transparent}}@keyframes tickDown{from{background:#7d2828}to{background:transparent}}.tick-up{animation:tickUp .8s}.tick-down{animation:tickDown .8s}[data-intraday]{border:1px solid #32415a;border-radius:8px;padding:10px;margin:10px 0;overflow-wrap:anywhere}[data-live-layer]{padding:4px 12px;font-size:12px}'));
    cardEl.append(node('b','Massive · 實時行情'));
    statusEl=node('div','未連接','lab');statusEl.setAttribute('role','status');cardEl.append(statusEl);
    feedEl=node('div',null,'lab');cardEl.append(feedEl);
    const benchmarks=node('div',null,'lab');benchmarks.dataset.liveBenchmarks='';cardEl.append(benchmarks);
    const controls=node('div',null,'massive-live-controls');
    const retry=node('button','重新連線');retry.type='button';retry.onclick=()=>state.key?start(true):setup.open=true;
    const pause=node('button','暫停');pause.type='button';pause.onclick=()=>{state.enabled=false;stop('已暫停');};
    const forget=node('button','清除本機 key');forget.type='button';forget.onclick=()=>{state.enabled=false;stop('未連接');state.key='';localStorage.removeItem(savedName);setup.open=true;};
    controls.append(retry,pause,forget);cardEl.append(controls);
    const setup=node('details');const summary=node('summary','連接／更換 Massive key');setup.append(summary);
    const form=node('form');const label=node('label','Massive API key ');keyEl=node('input');keyEl.type='password';keyEl.autocomplete='off';keyEl.spellcheck=false;keyEl.setAttribute('aria-label','Massive API key');label.append(keyEl);
    rememberEl=node('input');rememberEl.type='checkbox';rememberEl.checked=true;
    const rememberLabel=node('label',' 儲存喺呢部裝置 ');rememberLabel.prepend(rememberEl);
    const submit=node('button','連接實時行情');submit.type='submit';form.append(label,rememberLabel,submit);
    form.onsubmit=async e=>{
      e.preventDefault();const key=keyEl.value.trim();keyEl.value='';if(!key){message('請輸入 Massive API key');return;}
      state.key=key;
      try {if(rememberEl.checked)await rememberKey(key);else localStorage.removeItem(savedName);}catch(_){message('本機未能儲存；今次連線仍可使用。');}
      setup.open=false;await start(true);
    };
    setup.append(form,node('div','Key 只供呢部裝置向 Massive 連線，唔會上傳到 GitHub。唔好喺對話貼 key。','lab'));
    const dashboard=node('a','前往 Massive Dashboard 取得 API key');dashboard.href='https://massive.com/dashboard';dashboard.target='_blank';dashboard.rel='noopener noreferrer';setup.append(dashboard);cardEl.append(setup);
    cardEl.append(node('div','收市選股卡維持原價位；盤中價位比較只作監察，突破仍需成交量、承接仍需收市確認。','lab'));
    const historical=node('div',null,'lab');historical.dataset.historyWarning='';cardEl.append(historical);
    const picks=node('div');picks.dataset.livePicks='';cardEl.append(picks);
    const ld=node('details');ld.dataset.layerDetails='';ld.append(node('summary','九層指數'));
    const layerNote=node('div',null,'lab');layerNote.dataset.layerNote='';
    layerEl=node('div');ld.append(layerEl,layerNote);ld.ontoggle=paint;cardEl.append(ld);
    const pd=node('details');pd.dataset.priceDetails='';pd.append(node('summary','全部股票／基準 · 價格及買賣盤'));
    const search=node('input');search.type='search';search.placeholder='Search ticker or name';search.dataset.liveSearch='';search.setAttribute('aria-label','搜尋實時股票');search.oninput=paint;tableEl=node('div');pd.append(search,tableEl);pd.ontoggle=paint;cardEl.append(pd);
    document.getElementById('feed-slot').append(cardEl);
    paintTimer=setInterval(paint,1000);state.key=await restoreKey();setup.open=!state.key;
    if(state.key)await start();else {message('未連接','呢部裝置未載入 Massive key；請在下方連接，唔使重新訂閱。');await loadBaseline();paint();}
  }
  window.MassiveLive={startDevice:mount,packetChanged:packet=>{mount().then(()=>packetChanged(packet));},paint,stop,paintRankings,showBenchmark,transitionRoster,rankingRoster,
    toggleStats:()=>{statsView=statsView==='live'?'close':'live';paint();},
    toggleRankings:()=>{rankingView=rankingView==='live'?'close':'live';paint();}};
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&state.enabled)stop('背景暫停','返回 App 後自動重新連線。');else if(!document.hidden&&state.key&&state.enabled)start();});
  window.addEventListener('pagehide',()=>stop('已暫停'));
  window.addEventListener('pageshow',e=>{if(e.persisted&&state.key&&state.enabled)start();});
  window.addEventListener('offline',()=>stop('離線','保留最後報價及時間。'));
  window.addEventListener('online',()=>{if(state.key&&state.enabled)start();});
  const probe=setInterval(()=>{if(typeof KEY!=='undefined'&&KEY){clearInterval(probe);mount();}},500);
})();







