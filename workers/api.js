// 基金实时看板 - 全功能 Worker v2

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

// ============================================================
// 数据源
// ============================================================

async function fetchFundInfo(code) {
  try {
    const r = await fetch(`https://fundgz.1234567.com.cn/js/${code}.js`, { headers: { Referer: 'https://fund.eastmoney.com/' } });
    const t = await r.text(), m = t.match(/jsonpgz\((.+)\)/);
    if (!m) return null;
    const d = JSON.parse(m[1]);
    return { code: d.fundcode, name: d.name, nav: +d.dwjz, navDate: d.jzrq, estNav: +d.gsz, estChange: +d.gszzl, estTime: d.gztime, currentNav: +d.gsz, currentChange: +d.gszzl };
  } catch { return null; }
}

async function fetchFundHistory(code, days = 365) {
  try {
    const results = [];
    const perPage = 20;
    const pages = Math.ceil(days / perPage);
    for (let p = 1; p <= pages; p++) {
      const r = await fetch(`https://api.fund.eastmoney.com/f10/lsjz?callback=jQuery&fundCode=${code}&pageIndex=${p}&pageSize=${perPage}&startDate=&endDate=`, { headers: { Referer: 'https://fund.eastmoney.com/' } });
      const d = JSON.parse((await r.text()).replace(/^jQuery\(/, '').replace(/\)$/, ''));
      const list = d.Data?.LSJZList || [];
      if (!list.length) break;
      results.push(...list.map(i => ({ date: i.FSRQ, nav: +i.DWJZ })));
      if (list.length < perPage) break;
    }
    return results.reverse();
  } catch (e) { console.error('fetchFundHistory error:', e); return []; }
}

async function fetchIndexHistory(secid, days = 365) {
  // 用 ETF 基金代替指数（指数 API 不稳定）
  const etfMap = {
    '1.000300': '510300',  // 沪深300 ETF
    '1.000001': '510050',  // 上证50 ETF
    '0.399006': '159915',  // 创业板 ETF
    '0.399001': '159902',  // 深成指 ETF
    '1.000012': '511010',  // 国债 ETF
  };
  const fundCode = etfMap[secid];
  if (!fundCode) return [];
  try {
    const results = [];
    const perPage = 20;
    const pages = Math.ceil(days / perPage);
    for (let p = 1; p <= pages; p++) {
      const r = await fetch(`https://api.fund.eastmoney.com/f10/lsjz?callback=jQuery&fundCode=${fundCode}&pageIndex=${p}&pageSize=${perPage}&startDate=&endDate=`, { headers: { Referer: 'https://fund.eastmoney.com/' } });
      const d = JSON.parse((await r.text()).replace(/^jQuery\(/, '').replace(/\)$/, ''));
      const list = d.Data?.LSJZList || [];
      if (!list.length) break;
      results.push(...list.map(i => ({ date: i.FSRQ, nav: +i.DWJZ })));
      if (list.length < perPage) break;
    }
    return results.reverse();
  } catch (e) { console.error('fetchIndexHistory error:', e); return []; }
}

async function searchFund(keyword) {
  try {
    const r = await fetch(`https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=${encodeURIComponent(keyword)}`, { headers: { Referer: 'https://fund.eastmoney.com/' } });
    const d = await r.json();
    return (d.Datas || []).slice(0, 10).map(i => ({ code: i.CODE, name: i.NAME }));
  } catch { return []; }
}

// ============================================================
// KV
// ============================================================
const K = { PORT: 'portfolio', WATCH: 'watchlist', HIST: 'history' };
const getK = async (kv, k) => (await kv.get(k, 'json')) || null;
const setK = async (kv, k, v) => await kv.put(k, JSON.stringify(v));

async function updateAll(kv) {
  const port = (await getK(kv, K.PORT)) || [];
  const watch = (await getK(kv, K.WATCH)) || [];
  const quotes = {};
  await Promise.all([...port, ...watch].map(async f => { const i = await fetchFundInfo(f.code); if (i) quotes[f.code] = i; }));
  // 收盘后从历史 API 获取官方净值
  const now = new Date(); const h = (now.getUTCHours() + 8) % 24; const isClosed = h > 15 || (h === 15 && now.getUTCMinutes() >= 1);
  if (isClosed) {
    for (const f of [...port, ...watch]) {
      const q = quotes[f.code]; if (!q) continue;
      try {
        const r = await fetch(`https://api.fund.eastmoney.com/f10/lsjz?callback=jQuery&fundCode=${f.code}&pageIndex=1&pageSize=1&startDate=&endDate=`, { headers: { Referer: 'https://fund.eastmoney.com/' } });
        const d = JSON.parse((await r.text()).replace(/^jQuery\(/, '').replace(/\)$/, ''));
        const latest = d.Data?.LSJZList?.[0];
        if (latest) { q.currentNav = +latest.DWJZ; q.nav = +latest.DWJZ; q.navDate = latest.FSRQ; q.currentChange = +latest.JZZZL; q.estChange = +latest.JZZZL; }
      } catch {}
    }
  }
  const portPnl = port.map(f => {
    const q = quotes[f.code]; if (!q) return { ...f, currentNav: null, pnl: null };
    const cur = q.currentNav || q.estNav || q.nav;
    return { ...f, currentNav: cur, nav: q.nav, estNav: q.estNav, estChange: q.estChange, name: q.name || f.name, pnl: +((cur - f.buyNav) * f.shares).toFixed(2), pnlPercent: +((cur - f.buyNav) / f.buyNav * 100).toFixed(2) };
  });
  const ta = portPnl.reduce((s, f) => s + (f.currentNav || f.buyNav) * f.shares, 0);
  const tc = portPnl.reduce((s, f) => s + f.buyNav * f.shares, 0);
  const today = new Date().toISOString().slice(0, 10);
  const hist = (await getK(kv, K.HIST)) || [];
  const rec = { date: today, totalAsset: +ta.toFixed(2), totalPnl: +(ta - tc).toFixed(2), pnlPercent: tc > 0 ? +((ta - tc) / tc * 100).toFixed(2) : 0 };
  const idx = hist.findIndex(h => h.date === today);
  if (idx >= 0) hist[idx] = rec; else hist.push(rec);
  await setK(kv, 'quotes_cache', quotes);
  await setK(kv, 'portfolio_data', portPnl);
  await setK(kv, K.HIST, hist.slice(-365));
  return { success: true, updated: new Date().toISOString(), funds: Object.keys(quotes).length, totalAsset: rec.totalAsset, totalPnl: rec.totalPnl };
}

// ============================================================
// API 路由
// ============================================================
async function handleAPI(req, env, path) {
  const kv = env.FUND_KV, method = req.method;
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (path === '/api/portfolio') {
    if (method === 'GET') return json((await getK(kv, K.PORT)) || []);
    if (method === 'POST') { const b = await req.json(); const p = (await getK(kv, K.PORT)) || []; const fund = { code: b.code, name: b.name || '', buyNav: +b.buyNav, shares: +b.shares, buyDate: b.buyDate || new Date().toISOString().slice(0, 10) }; const i = p.findIndex(f => f.code === fund.code); if (i >= 0) p[i] = { ...p[i], ...fund }; else p.push(fund); await setK(kv, K.PORT, p); return json({ success: true, portfolio: p }); }
    if (method === 'PUT') { const b = await req.json(); const p = (await getK(kv, K.PORT)) || []; const i = p.findIndex(f => f.code === b.code); if (i >= 0) { p[i] = { ...p[i], ...b }; await setK(kv, K.PORT, p); return json({ success: true, portfolio: p }); } return json({ error: 'Not found' }, 404); }
    if (method === 'DELETE') { const b = await req.json(); let p = (await getK(kv, K.PORT)) || []; p = p.filter(f => f.code !== b.code); await setK(kv, K.PORT, p); return json({ success: true, portfolio: p }); }
  }
  if (path === '/api/watchlist') {
    if (method === 'GET') return json((await getK(kv, K.WATCH)) || []);
    if (method === 'POST') { const b = await req.json(); const w = (await getK(kv, K.WATCH)) || []; if (w.find(f => f.code === b.code)) return json({ error: 'Already exists' }); w.push({ code: b.code, name: b.name || '', addedDate: new Date().toISOString().slice(0, 10) }); await setK(kv, K.WATCH, w); return json({ success: true, watchlist: w }); }
    if (method === 'DELETE') { const b = await req.json(); let w = (await getK(kv, K.WATCH)) || []; w = w.filter(f => f.code !== b.code); await setK(kv, K.WATCH, w); return json({ success: true, watchlist: w }); }
  }
  if (path.startsWith('/api/fund/')) { const code = path.split('/api/fund/')[1]; const info = await fetchFundInfo(code); return info ? json(info) : json({ error: 'Not found' }, 404); }
  if (path.startsWith('/api/history/')) { const code = path.split('/api/history/')[1]; return json(await fetchFundHistory(code)); }
  if (path.startsWith('/api/index/')) { const secid = path.split('/api/index/')[1]; return json(await fetchIndexHistory(secid)); }
  if (path === '/api/quotes') { const port = (await getK(kv, K.PORT)) || []; const watch = (await getK(kv, K.WATCH)) || []; const q = {}; await Promise.all([...port, ...watch].map(async f => { const i = await fetchFundInfo(f.code); if (i) q[f.code] = i; })); const now = new Date(); const h = (now.getUTCHours() + 8) % 24; const isClosed = h > 15 || (h === 15 && now.getUTCMinutes() >= 1); if (isClosed) { for (const f of [...port, ...watch]) { const qq = q[f.code]; if (!qq) continue; try { const r = await fetch(`https://api.fund.eastmoney.com/f10/lsjz?callback=jQuery&fundCode=${f.code}&pageIndex=1&pageSize=1&startDate=&endDate=`, { headers: { Referer: 'https://fund.eastmoney.com/' } }); const d = JSON.parse((await r.text()).replace(/^jQuery\(/, '').replace(/\)$/, '')); const latest = d.Data?.LSJZList?.[0]; if (latest) { qq.currentNav = +latest.DWJZ; qq.nav = +latest.DWJZ; qq.navDate = latest.FSRQ; qq.currentChange = +latest.JZZZL; qq.estChange = +latest.JZZZL; } } catch {} } } return json(q); }
  if (path === '/api/update' && method === 'POST') return json(await updateAll(kv));
  if (path === '/api/history-data') return json((await getK(kv, K.HIST)) || []);
  if (path.startsWith('/api/search')) { const kw = new URL(req.url).searchParams.get('q'); return kw ? json(await searchFund(kw)) : json([]); }
  if (path.startsWith('/api/intraday/')) { const code = path.split('/api/intraday/')[1]; const today = new Date().toISOString().slice(0, 10); const data = await getK(kv, 'intraday_' + today); return json((data && data[code]) || []); }
  if (path === '/api/debug') { try { const r = await fetch('https://api.fund.eastmoney.com/f10/lsjz?callback=jQuery&fundCode=110027&pageIndex=1&pageSize=1&startDate=&endDate=', { headers: { Referer: 'https://fund.eastmoney.com/' } }); const t = await r.text(); return json({ status: r.status, body: t.substring(0, 300) }); } catch (e) { return json({ error: e.message }); } }
  if (path === '/__raw_html') return new Response(getHTML(), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  return json({ error: 'Not found' }, 404);
}

// ============================================================
// 前端 HTML
// ============================================================
function getHTML() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#f5f5f7">
<title>基金实时看板</title>
<style>
:root{--bg:#f5f5f7;--card:#fff;--hover:#f0f0f2;--text:#1d1d1f;--text2:#86868b;--text3:#aeaeb2;--border:#e5e5ea;--accent:#007aff;--accent-l:#e8f2ff;--green:#34c759;--green-bg:#e8faf0;--red:#ff3b30;--red-bg:#ffeaea;--orange:#ff9500;--sh1:0 1px 3px rgba(0,0,0,.06);--sh2:0 4px 12px rgba(0,0,0,.08);--r1:10px;--r2:14px;--r3:20px;--tr:all .2s ease;--font:Inter,-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',sans-serif}
@media(prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--hover:#2c2c2e;--text:#f5f5f7;--text2:#98989d;--text3:#636366;--border:#38383a;--accent:#0a84ff;--accent-l:#0a84ff20;--green:#30d158;--green-bg:#30d15820;--red:#ff453a;--red-bg:#ff453a20;--orange:#ff9f0a;--sh1:0 1px 3px rgba(0,0,0,.3);--sh2:0 4px 12px rgba(0,0,0,.4)}}
*{margin:0;padding:0;box-sizing:border-box}html{font-size:16px;-webkit-text-size-adjust:100%}body{font-family:var(--font);background:var(--bg);color:var(--text);line-height:1.5;min-height:100vh;-webkit-font-smoothing:antialiased;overflow-x:hidden}
#app{max-width:480px;margin:0 auto;padding-bottom:80px}
.hdr{position:sticky;top:0;z-index:100;background:var(--bg);backdrop-filter:blur(20px);border-bottom:.5px solid var(--border)}.hdr-c{display:flex;align-items:center;justify-content:space-between;padding:12px 20px}.logo{display:flex;align-items:center;gap:8px;font-size:20px;font-weight:700;letter-spacing:-.5px}.logo i{font-size:24px;font-style:normal}.hdr-a{display:flex;gap:8px}
.bi{width:36px;height:36px;border-radius:50%;border:none;background:var(--card);color:var(--text);cursor:pointer;display:flex;align-items:center;justify-content:center;transition:var(--tr);box-shadow:var(--sh1)}.bi:hover{background:var(--hover);transform:scale(1.05)}.bi:active{transform:scale(.95)}
.sc{margin:16px;padding:24px;background:var(--card);border-radius:var(--r3);box-shadow:var(--sh2)}.sm{display:flex;flex-direction:column;margin-bottom:16px}.sl{font-size:13px;color:var(--text2);font-weight:500}.sv{font-size:36px;font-weight:700;letter-spacing:-1px;margin-top:4px}.sr{display:flex;gap:16px;padding-top:16px;border-top:.5px solid var(--border)}.si{flex:1;display:flex;flex-direction:column;gap:4px}.ss{font-size:18px;font-weight:600;letter-spacing:-.3px}.st{display:flex;align-items:center;gap:6px;margin-top:12px;font-size:12px;color:var(--text3)}.dot{width:6px;height:6px;border-radius:50%;background:var(--green);animation:pulse 2s infinite}@keyframes pulse{0%,100%{opacity:1}50%{opacity:.4}}
.tabs{display:flex;margin:0 16px;background:var(--card);border-radius:var(--r2);padding:4px;box-shadow:var(--sh1)}.tab{flex:1;padding:10px 16px;border:none;background:0;color:var(--text2);font-size:14px;font-weight:600;cursor:pointer;border-radius:var(--r1);transition:var(--tr)}.tab.a{background:var(--accent);color:#fff;box-shadow:0 2px 8px rgba(0,122,255,.3)}.tab:not(.a):hover{background:var(--hover)}
.tc{display:none;padding:16px;min-height:300px}.tc.a{display:block}.fl{display:flex;flex-direction:column;gap:10px}
.fc{background:var(--card);border-radius:var(--r2);padding:16px;box-shadow:var(--sh1);cursor:pointer;transition:var(--tr);animation:si .3s ease forwards}.fc:hover{transform:translateY(-1px);box-shadow:var(--sh2)}.fc:active{transform:scale(.99)}@keyframes si{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}
.fch{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:8px}.fi{display:flex;flex-direction:column;gap:2px}.fn{font-size:15px;font-weight:600}.fc2{font-size:12px;color:var(--text3);font-family:'SF Mono',monospace}.fg{text-align:right}.fgv{font-size:20px;font-weight:700;letter-spacing:-.5px}.fgl{font-size:11px;color:var(--text3)}
.fcb{display:flex;justify-content:space-between;align-items:center;padding-top:10px;border-top:.5px solid var(--border)}.fnl{display:flex;flex-direction:column;gap:2px}.fnl2{font-size:11px;color:var(--text3)}.fnv{font-size:14px;font-weight:600;font-family:'SF Mono',monospace}.fp{text-align:right;display:flex;flex-direction:column;gap:2px}.fpa{font-size:16px;font-weight:700}.fpp{font-size:12px;font-weight:600}
.up{color:var(--red)}.dn{color:var(--green)}.fl2{color:var(--text2)}
.es{text-align:center;padding:60px 20px}.ei{font-size:48px;margin-bottom:16px}.es p{color:var(--text2);margin-bottom:20px}
.fab{position:fixed;bottom:90px;right:20px;width:56px;height:56px;border-radius:50%;background:var(--accent);color:#fff;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 16px rgba(0,122,255,.4);transition:var(--tr);z-index:50}.fab:hover{transform:scale(1.1)}.fab:active{transform:scale(.95)}
.btn{padding:12px 24px;border-radius:var(--r1);border:none;font-size:15px;font-weight:600;cursor:pointer;transition:var(--tr);display:inline-flex;align-items:center;justify-content:center;gap:6px}.bp{background:var(--accent);color:#fff}.bp:hover{background:#0066d6}.bp:active{transform:scale(.98)}.bd{background:var(--red);color:#fff}.bb{width:100%}
.mo{position:fixed;inset:0;background:rgba(0,0,0,.4);backdrop-filter:blur(10px);z-index:200;display:none;align-items:flex-end;justify-content:center}.mo.s{display:flex}.md{background:var(--card);border-radius:var(--r3) var(--r3) 0 0;width:100%;max-width:480px;max-height:85vh;overflow-y:auto;padding:24px;animation:su .3s ease}.mdf{border-radius:0;max-height:100vh;height:100vh}@keyframes su{from{transform:translateY(100%)}to{transform:translateY(0)}}
.mh{display:flex;align-items:center;justify-content:space-between;margin-bottom:20px}.mh h2{font-size:20px;font-weight:700}.x{width:32px;height:32px;border-radius:50%;border:none;background:var(--hover);color:var(--text2);font-size:20px;cursor:pointer;display:flex;align-items:center;justify-content:center}.x:hover{background:var(--border)}.bk{background:0;border:none;color:var(--accent);font-size:15px;font-weight:600;cursor:pointer;display:flex;align-items:center;gap:4px}
.sb{position:relative;margin-bottom:16px}.sb input{width:100%;padding:14px 16px;border-radius:var(--r1);border:1.5px solid var(--border);background:var(--bg);color:var(--text);font-size:15px;font-family:var(--font);outline:none;transition:var(--tr)}.sb input:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-l)}.sr2{position:absolute;top:100%;left:0;right:0;background:var(--card);border-radius:0 0 var(--r1) var(--r1);box-shadow:var(--sh2);max-height:200px;overflow-y:auto;z-index:10;display:none}.sr2.s{display:block}.sri{padding:12px 16px;cursor:pointer;transition:var(--tr);border-bottom:.5px solid var(--border)}.sri:hover{background:var(--hover)}.sri:last-child{border-bottom:none}.srn{font-size:14px;font-weight:600}.src{font-size:12px;color:var(--text3);font-family:'SF Mono',monospace}
.dv{text-align:center;color:var(--text3);font-size:13px;margin:20px 0;position:relative}.dv::before,.dv::after{content:'';position:absolute;top:50%;width:35%;height:.5px;background:var(--border)}.dv::before{left:0}.dv::after{right:0}
.fg2{margin-bottom:16px}.fg2 label{display:block;font-size:13px;font-weight:600;color:var(--text2);margin-bottom:6px}.fg2 input,.fg2 select{width:100%;padding:12px 14px;border-radius:var(--r1);border:1.5px solid var(--border);background:var(--bg);color:var(--text);font-size:15px;font-family:var(--font);outline:none;transition:var(--tr)}.fg2 input:focus,.fg2 select:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-l)}
.fa{display:flex;gap:12px;margin-top:24px}.fa .btn{flex:1}.trade-btns{display:flex;gap:8px;margin-top:16px}.trade-btns .btn{flex:1;font-size:14px;padding:10px}
.fih{display:flex;align-items:center;gap:12px;padding:12px 16px;background:var(--bg);border-radius:var(--r1);margin-bottom:20px}.fih .fc2{font-size:14px;font-weight:600;color:var(--accent)}.fih .fn{font-size:14px;color:var(--text2)}
.cc{background:var(--card);border-radius:var(--r3);padding:20px;box-shadow:var(--sh2)}.ch{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px}.ch h3{font-size:17px;font-weight:700}.cfs{display:flex;gap:6px}.cf{padding:6px 12px;border-radius:20px;border:none;background:var(--bg);color:var(--text2);font-size:12px;font-weight:600;cursor:pointer;transition:var(--tr)}.cf.a{background:var(--accent);color:#fff}
.cw{height:200px;margin-bottom:16px;position:relative}.cw canvas{width:100%!important;height:100%!important}
.cs{display:flex;gap:12px;padding-top:16px;border-top:.5px solid var(--border)}.sti{flex:1;text-align:center}.stl{font-size:11px;color:var(--text3);display:block;margin-bottom:4px}.stv{font-size:15px;font-weight:700}
.dc{padding:0 4px}.dn2{text-align:center;padding:20px 0}.dnv{font-size:40px;font-weight:700;letter-spacing:-1px;display:block}.dnc{font-size:18px;font-weight:600;margin-top:4px;display:inline-block;padding:4px 12px;border-radius:20px}.di{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:20px}.dii{background:var(--bg);padding:14px;border-radius:var(--r1)}.dil{font-size:12px;color:var(--text3);display:block;margin-bottom:4px}.div2{font-size:16px;font-weight:700}
.lo{display:none!important}@keyframes spin{to{transform:rotate(360deg)}}.sp svg{animation:spin 1s linear infinite}
.chart-ctl{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;align-items:center}.chart-range-btns{display:flex;gap:4px;flex:1}.chart-range-btns .cf{font-size:11px;padding:5px 10px}.bench-sel{padding:6px 10px;border-radius:var(--r1);border:1.5px solid var(--border);background:var(--bg);color:var(--text);font-size:12px;font-family:var(--font);outline:none;cursor:pointer;min-width:90px}
.chart-tip{position:absolute;background:rgba(0,0,0,.85);color:#fff;padding:8px 12px;border-radius:8px;font-size:12px;pointer-events:none;z-index:10;white-space:nowrap;display:none;backdrop-filter:blur(8px)}.chart-tip .tip-date{color:#aaa;font-size:11px;margin-bottom:2px}.chart-tip .tip-val{font-weight:700;font-size:13px}.chart-tip .tip-bench{color:#ffcc02;font-size:12px;margin-top:2px}
.dtl-tabs{display:flex;gap:4px;margin-bottom:12px}.dtl-tabs .cf{flex:1;text-align:center}
@media(max-width:375px){.sv{font-size:30px}.ss{font-size:15px}.fgv{font-size:17px}}
@media(min-width:768px){#app{max-width:800px;padding:20px 40px}.sv{font-size:42px}.ss{font-size:20px}.sr{gap:24px}.sc{padding:32px}.tabs{margin:0 40px}.tc{padding:16px 40px}.fl{gap:12px}.fc{padding:20px}.cw{height:300px}.dc2{height:300px}.fab{right:40px}.md{max-width:600px;padding:32px;border-radius:var(--r3);margin:auto}.mo.s{align-items:center}.mh h2{font-size:24px}.dnv{font-size:48px}.dnc{font-size:20px}.di{grid-template-columns:1fr 1fr;gap:16px}.dii{padding:18px}.div2{font-size:20px}.btn{padding:14px 28px;font-size:16px}.fg2 input,.fg2 select{padding:14px 16px;font-size:16px}.sb input{padding:16px 18px;font-size:16px}}
@media(min-width:1200px){#app{max-width:1000px;padding:20px 60px}.fl{display:grid;grid-template-columns:1fr 1fr;gap:14px}.tabs{margin:0 60px}.tc{padding:16px 60px}.md{max-width:700px}}
::-webkit-scrollbar{width:4px}::-webkit-scrollbar-track{background:0 0}::-webkit-scrollbar-thumb{background:var(--border);border-radius:2px}
.dc2{height:220px;margin:16px 0}
</style>
</head>
<body>
<div id="app">
<header class="hdr"><div class="hdr-c"><h1 class="logo"><i>📈</i><span>基金看板</span></h1><div class="hdr-a"><button class="bi" id="btnRefresh" title="刷新"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg></button></div></div></header>
<section class="sc"><div class="sm"><span class="sl">总资产</span><span class="sv" id="totalAsset">--</span></div><div class="sr"><div class="si"><span class="sl">今日盈亏</span><span class="ss" id="todayPnl">--</span></div><div class="si"><span class="sl">累计盈亏</span><span class="ss" id="totalPnl">--</span></div><div class="si"><span class="sl">收益率</span><span class="ss" id="totalReturn">--</span></div></div><div class="st"><span id="updateTime">等待更新...</span><span class="dot"></span></div></section>
<nav class="tabs"><button class="tab a" data-tab="portfolio">持仓</button><button class="tab" data-tab="watchlist">自选</button><button class="tab" data-tab="chart">收益</button></nav>
<div class="tc a" id="tab-portfolio"><div class="fl" id="portfolioList"><div class="es"><div class="ei">📊</div><p>还没有持仓</p><button class="btn bp" onclick="openAdd('portfolio')">添加基金</button></div></div><button class="fab" onclick="openAdd('portfolio')"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></button></div>
<div class="tc" id="tab-watchlist"><div class="fl" id="watchlistList"><div class="es"><div class="ei">⭐</div><p>还没有自选</p><button class="btn bp" onclick="openAdd('watchlist')">添加自选</button></div></div><button class="fab" onclick="openAdd('watchlist')"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></button></div>
<div class="tc" id="tab-chart"><div class="cc"><div class="ch"><h3>收益曲线</h3><div class="cfs"><button class="cf a" data-range="7">7天</button><button class="cf" data-range="30">30天</button><button class="cf" data-range="90">90天</button><button class="cf" data-range="all">全部</button></div></div><div class="cw"><canvas id="historyChart"></canvas></div><div class="cs"><div class="sti"><span class="stl">最高资产</span><span class="stv" id="statHigh">--</span></div><div class="sti"><span class="stl">最低资产</span><span class="stv" id="statLow">--</span></div><div class="sti"><span class="stl">波动幅度</span><span class="stv" id="statVol">--</span></div></div></div></div>
<div class="mo" id="searchModal"><div class="md"><div class="mh"><h2 id="sTitle">添加基金</h2><button class="x" onclick="closeSearch()">&times;</button></div><div class="sb"><input type="text" id="searchInput" placeholder="输入基金代码或名称搜索..." autocomplete="off"><div class="sr2" id="searchResults"></div></div><div class="manual"><p class="dv">或手动输入</p><div class="fg2"><label>基金代码</label><input type="text" id="manualCode" placeholder="如 110027"></div><div class="fg2" id="buyNavG"><label>持仓成本</label><input type="number" id="manualBuyNav" step="0.0001" placeholder="如 2.1777"></div><div class="fg2" id="sharesG"><label>持有份额</label><input type="number" id="manualShares" step="0.01" placeholder="如 1000"></div><button class="btn bp bb" onclick="manualAdd()">添加到<span id="addTarget">持仓</span></button></div></div></div>
<div class="mo" id="editModal"><div class="md"><div class="mh"><h2>编辑持仓</h2><button class="x" onclick="closeEdit()">&times;</button></div><div class="fih"><span class="fc2" id="editCode"></span><span class="fn" id="editName"></span></div><div class="fg2"><label>持仓成本</label><input type="number" id="editBuyNav" step="0.0001"></div><div class="fg2"><label>持有份额</label><input type="number" id="editShares" step="0.01"></div><div class="fa"><button class="btn bd" onclick="deleteFund()">删除</button><button class="btn bp" onclick="saveEdit()">保存</button></div><div class="trade-btns"><button class="btn bp" onclick="openTrade('buy')">加仓</button><button class="btn" style="background:var(--orange);color:#fff" onclick="openTrade('sell')">减仓</button></div></div></div>
<div class="mo" id="detailModal"><div class="md mdf"><div class="mh"><button class="bk" onclick="closeDetail()"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>返回</button><h2 id="dTitle">基金详情</h2><div></div></div><div class="dc"><div class="dn2"><span class="dnv" id="dNav">--</span><span class="dnc" id="dChange">--</span></div>
<div class="dtl-tabs"><button class="cf a" data-dtab="intraday">日内走势</button><button class="cf" data-dtab="history">历史净值</button></div>
<div id="dtl-intraday"><div class="dc2" style="position:relative"><canvas id="intradayChart"></canvas><div class="chart-tip" id="intradayTip"><div class="tip-date" id="iTipDate"></div><div class="tip-val" id="iTipVal"></div></div></div><p style="text-align:center;font-size:12px;color:var(--text3);margin-top:8px" id="intradayStatus">交易时段自动更新</p></div>
<div id="dtl-history" style="display:none">
<div class="chart-ctl"><div class="chart-range-btns"><button class="cf a" data-dr="30">1月</button><button class="cf" data-dr="90">3月</button><button class="cf" data-dr="180">6月</button><button class="cf" data-dr="365">1年</button><button class="cf" data-dr="0">全部</button></div><select class="bench-sel" id="benchSel"><option value="">对比大盘</option><option value="1.000300">沪深300</option><option value="1.000001">上证指数</option><option value="0.399006">创业板指</option><option value="0.399001">深证成指</option><option value="1.000012">国债指数</option></select></div>
<div class="dc2" style="position:relative"><canvas id="detailChart"></canvas><div class="chart-tip" id="chartTip"><div class="tip-date" id="tipDate"></div><div class="tip-val" id="tipVal"></div><div class="tip-bench" id="tipBench"></div></div></div></div>
<div class="di" id="dInfo"></div></div></div></div>

</div>
<script>
// === 状态 ===
const S={port:[],watch:[],quotes:{},hist:[],tab:'portfolio',edit:null,mode:'portfolio',dCode:'',dFund:null,dRange:30,dBench:'',dFundData:[],dBenchData:[],dBuyNav:0,intraday:[],intradayTimer:null,detailTab:'intraday',historyLoaded:false};
const G=id=>document.getElementById(id);
const API=location.hostname.includes('pages.dev')?'https://fund-tracker.2786890160.workers.dev':'';
const J=(u,o)=>fetch(API+u,{headers:{'Content-Type':'application/json'},...o}).then(r=>r.json());
const JG=u=>J(u);const JP=(u,d)=>J(u,{method:'POST',body:JSON.stringify(d)});const JPU=(u,d)=>J(u,{method:'PUT',body:JSON.stringify(d)});const JD=(u,d)=>J(u,{method:'DELETE',body:JSON.stringify(d)});
const today=()=>new Date().toISOString().slice(0,10);
const intradayKey=code=>'intraday_'+code+'_'+today();
const loadIntraday=code=>{try{return JSON.parse(localStorage.getItem(intradayKey(code)))||[]}catch{return[]}};
const saveIntraday=(code,data)=>{try{localStorage.setItem(intradayKey(code),JSON.stringify(data))}catch{}};

// === 初始化 ===
document.addEventListener('DOMContentLoaded',async()=>{bind();await load();setInterval(refresh,60000)});

async function load(){try{const[p,w,q,h]=await Promise.allSettled([JG('/api/portfolio'),JG('/api/watchlist'),JG('/api/quotes'),JG('/api/history-data')]);S.port=p.status==='fulfilled'?p.value||[]:[];S.watch=w.status==='fulfilled'?w.value||[]:[];S.quotes=q.status==='fulfilled'?q.value||{}:{};S.hist=h.status==='fulfilled'?h.value||[]:[];renderAll()}catch(e){console.error('load error:',e)}}
async function refresh(){try{S.quotes=await JG('/api/quotes');renderPort();renderWatch();updateSum();updateTime()}catch(e){console.error('refresh error:',e)}}
function renderAll(){renderPort();renderWatch();renderChart();updateSum();updateTime()}
function updateSum(){const q=S.quotes;let a=0,c=0,tp=0;S.port.forEach(f=>{const Q=q[f.code];const co=f.buyNav*f.shares;c+=co;if(Q){const n=Q.currentNav||Q.estNav||Q.nav;a+=n*f.shares;if(Q.estChange)tp+=n*f.shares*(Q.estChange/100)}else a+=co});const pnl=a-c;const ret=c>0?pnl/c*100:0;G('totalAsset').textContent=money(a);G('todayPnl').textContent=pnl2(tp);G('totalPnl').textContent=pnl2(pnl);G('totalReturn').textContent=pct(ret);setColor(G('todayPnl'),tp);setColor(G('totalPnl'),pnl);setColor(G('totalReturn'),ret)}
function renderPort(){const c=G('portfolioList'),q=S.quotes;if(!S.port.length){c.innerHTML='<div class="es"><div class="ei">📊</div><p>还没有持仓</p><button class="btn bp" onclick="openAdd(\'portfolio\')">添加基金</button></div>';return}
c.innerHTML=S.port.map(f=>{const Q=q[f.code];const cn=Q?(Q.currentNav||Q.estNav||Q.nav):null;const pnl=cn?(cn-f.buyNav)*f.shares:0;const pp=cn?(cn-f.buyNav)/f.buyNav*100:0;const ec=Q?(Q.currentChange||Q.estChange):0;const nm=Q?Q.name:f.name;const updated=Q&&Q.currentNav&&Q.estNav&&Math.abs(Q.currentNav-Q.estNav)>0.0001;return'<div class="fc" onclick="openDetail(\''+f.code+'\')"><div class="fch"><div class="fi"><span class="fn">'+(nm||f.code)+'</span>'+(updated?'<span style="font-size:10px;color:var(--green);font-weight:700">已更新</span>':'')+'<span class="fc2">'+f.code+'</span></div><div class="fg"><span class="fgv '+(ec>=0?'up':'dn')+'">'+(ec>=0?'+':'')+ec.toFixed(2)+'%</span><span class="fgl">估算涨跌</span></div></div><div class="fcb"><div class="fnl"><span class="fnl2">当前净值 / 持仓成本</span><span class="fnv">'+(cn?cn.toFixed(4):'--')+' / '+f.buyNav.toFixed(4)+'</span></div><div class="fp"><span class="fpa '+(pnl>=0?'up':'dn')+'">'+(pnl>=0?'+':'')+money(Math.abs(pnl))+'</span><span class="fpp '+(pp>=0?'up':'dn')+'">'+(pp>=0?'+':'')+pp.toFixed(2)+'%</span></div></div></div>'}).join('')}
function renderWatch(){const c=G('watchlistList'),q=S.quotes;if(!S.watch.length){c.innerHTML='<div class="es"><div class="ei">⭐</div><p>还没有自选</p><button class="btn bp" onclick="openAdd(\'watchlist\')">添加自选</button></div>';return}
c.innerHTML=S.watch.map(f=>{const Q=q[f.code];const nav=Q?Q.nav:null;const en=Q?(Q.currentNav||Q.estNav):null;const ec=Q?(Q.currentChange||Q.estChange):0;const nm=Q?Q.name:f.name;return'<div class="fc" onclick="openDetail(\''+f.code+'\')"><div class="fch"><div class="fi"><span class="fn">'+(nm||f.code)+'</span><span class="fc2">'+f.code+'</span></div><div class="fg"><span class="fgv '+(ec>=0?'up':'dn')+'">'+(ec>=0?'+':'')+ec.toFixed(2)+'%</span><span class="fgl">估算涨跌</span></div></div><div class="fcb"><div class="fnl"><span class="fnl2">最新净值</span><span class="fnv">'+(nav?nav.toFixed(4):'--')+'</span></div><div class="fp"><span class="fnl2">估算净值</span><span class="fnv '+(ec>=0?'up':'dn')+'">'+(en?en.toFixed(4):'--')+'</span></div></div></div>'}).join('')}

// === 绑定 ===
function bind(){
document.querySelectorAll('.tab').forEach(t=>t.addEventListener('click',()=>{document.querySelectorAll('.tab').forEach(x=>x.classList.remove('a'));document.querySelectorAll('.tc').forEach(x=>x.classList.remove('a'));t.classList.add('a');G('tab-'+t.dataset.tab).classList.add('a');S.tab=t.dataset.tab;if(t.dataset.tab==='chart')renderChart()}));
G('btnRefresh').addEventListener('click',async()=>{G('btnRefresh').classList.add('sp');await load();G('btnRefresh').classList.remove('sp');toast('已刷新')});
G('searchInput').addEventListener('input',e=>{clearTimeout(window._st);const k=e.target.value.trim();if(k.length<1){G('searchResults').classList.remove('s');return}window._st=setTimeout(()=>doSearch(k),300)});
document.querySelectorAll('.cfs .cf').forEach(b=>b.addEventListener('click',()=>{document.querySelectorAll('.cfs .cf').forEach(x=>x.classList.remove('a'));b.classList.add('a');renderChart(+b.dataset.range)}));
G('searchModal').addEventListener('click',e=>{if(e.target===e.currentTarget)closeSearch()});
G('editModal').addEventListener('click',e=>{if(e.target===e.currentTarget)closeEdit()});
G('detailModal').addEventListener('click',e=>{if(e.target===e.currentTarget)closeDetail()});
// 详情页 tab 切换
document.querySelectorAll('.dtl-tabs .cf').forEach(b=>b.addEventListener('click',()=>{
  document.querySelectorAll('.dtl-tabs .cf').forEach(x=>x.classList.remove('a'));b.classList.add('a');
  S.detailTab=b.dataset.dtab;G('dtl-intraday').style.display=b.dataset.dtab==='intraday'?'':'none';
  G('dtl-history').style.display=b.dataset.dtab==='history'?'':'none';
  if(b.dataset.dtab==='history')drawDetailChart();
}));
// 历史图表时间范围
document.addEventListener('click',e=>{if(e.target.matches('.chart-range-btns .cf')){document.querySelectorAll('.chart-range-btns .cf').forEach(b=>b.classList.remove('a'));e.target.classList.add('a');S.dRange=+e.target.dataset.dr;drawDetailChart()}});
// 大盘选择
G('benchSel').addEventListener('change',async e=>{S.dBench=e.target.value;if(S.dBench){try{S.dBenchData=await JG('/api/index/'+S.dBench)}catch{}}drawDetailChart()});
}

// === 搜索 ===
async function doSearch(kw){try{const r=await JG('/api/search?q='+encodeURIComponent(kw));const c=G('searchResults');if(!r||!r.length){c.innerHTML='<div class="sri"><span class="srn">未找到</span></div>';c.classList.add('s');return}c.innerHTML=r.map(i=>'<div class="sri" onclick="pickFund(\''+i.code+'\',\''+i.name.replace(/'/g,"\\'")+'\')"><span class="srn">'+i.name+'</span><span class="src">'+i.code+'</span></div>').join('');c.classList.add('s')}catch(e){console.error('search error:',e)}}
function pickFund(code,name){G('manualCode').value=code;G('searchResults').classList.remove('s');G('searchInput').value=name;if(S.mode==='watchlist'){G('buyNavG').style.display='none';G('sharesG').style.display='none'}else{G('buyNavG').style.display='block';G('sharesG').style.display='block'}}
function openAdd(mode){S.mode=mode;G('sTitle').textContent=mode==='portfolio'?'添加持仓':'添加自选';G('addTarget').textContent=mode==='portfolio'?'持仓':'自选';G('searchInput').value='';G('manualCode').value='';G('manualBuyNav').value='';G('manualShares').value='';G('searchResults').classList.remove('s');if(mode==='watchlist'){G('buyNavG').style.display='none';G('sharesG').style.display='none'}else{G('buyNavG').style.display='block';G('sharesG').style.display='block'}G('searchModal').classList.add('s');setTimeout(()=>G('searchInput').focus(),100)}
function closeSearch(){G('searchModal').classList.remove('s')}
async function manualAdd(){const code=G('manualCode').value.trim();if(!code){toast('请输入基金代码');return}
if(S.mode==='portfolio'){const bn=+G('manualBuyNav').value;const sh=+G('manualShares').value;if(!bn||!sh){toast('请输入持仓成本和份额');return}await JP('/api/portfolio',{code,buyNav:bn,shares:sh});toast('已添加到持仓')}else{await JP('/api/watchlist',{code});toast('已添加到自选')}closeSearch();await load()}

// === 编辑 ===
function openEdit(code){const f=S.port.find(x=>x.code===code);if(!f)return;const q=S.quotes[code];S.edit=code;G('editCode').textContent=code;G('editName').textContent=q?q.name:f.name;G('editBuyNav').value=f.buyNav;G('editShares').value=f.shares;G('editModal').classList.add('s')}
function closeEdit(){G('editModal').classList.remove('s')}
async function saveEdit(){const code=S.edit;const bn=+G('editBuyNav').value;const sh=+G('editShares').value;if(!bn||!sh){toast('请输入有效数值');return}await JPU('/api/portfolio',{code,buyNav:bn,shares:sh});closeEdit();await load();toast('已保存')}
async function deleteFund(){if(!confirm('确定删除？'))return;await JD('/api/portfolio',{code:S.edit});closeEdit();await load();toast('已删除')}

// === 详情 ===
function openDetail(code){
  const q=S.quotes[code];const f=S.port.find(x=>x.code===code)||S.watch.find(x=>x.code===code);if(!q&&!f)return;
  S.dCode=code;S.dFund=f;S.dBuyNav=f?f.buyNav:0;S.dRange=30;S.dBench='';S.dBenchData=[];S.detailTab='intraday';S.historyLoaded=false;
  G('benchSel').value='';document.querySelectorAll('.chart-range-btns .cf').forEach(b=>{b.classList.toggle('a',+b.dataset.dr===30)});
  document.querySelectorAll('.dtl-tabs .cf').forEach(b=>{b.classList.toggle('a',b.dataset.dtab==='intraday')});
  G('dtl-intraday').style.display='';G('dtl-history').style.display='none';
  const nm=q?q.name:(f?f.name:code);const nav=q?q.nav:null;const ec=q?(q.currentChange||q.estChange):0;
  G('dTitle').textContent=nm;G('dNav').textContent=q?(q.currentNav||q.estNav||q.nav).toFixed(4):(nav?nav.toFixed(4):'--');
  const ce=G('dChange');ce.textContent=(ec>=0?'+':'')+ec.toFixed(2)+'%';ce.className='dnc '+(ec>=0?'up':'dn')+(ec>=0?' up-bg':' dn-bg');
  const isP=S.port.some(x=>x.code===code);let h='';
  if(isP&&f){const cn=q?(q.currentNav||q.estNav||q.nav):f.buyNav;const pnl=(cn-f.buyNav)*f.shares;const pp=(cn-f.buyNav)/f.buyNav*100;h='<div class="dii"><span class="dil">持仓成本</span><span class="div2">'+f.buyNav.toFixed(4)+'</span></div><div class="dii"><span class="dil">持有份额</span><span class="div2">'+f.shares.toFixed(2)+'</span></div><div class="dii"><span class="dil">持仓市值</span><span class="div2">'+money(cn*f.shares)+'</span></div><div class="dii"><span class="dil">累计盈亏</span><span class="div2 '+(pnl>=0?'up':'dn')+'">'+pnl2(pnl)+'</span></div><div class="dii"><span class="dil">累计收益率</span><span class="div2 '+(pp>=0?'up':'dn')+'">'+(pp>=0?'+':'')+pp.toFixed(2)+'%</span></div>'}
  else{h='<div class="dii"><span class="dil">最新净值</span><span class="div2">'+(nav?nav.toFixed(4):'--')+'</span></div><div class="dii"><span class="dil">估算净值</span><span class="div2">'+(q?q.estNav.toFixed(4):'--')+'</span></div>'}
  G('dInfo').innerHTML=h;G('detailModal').classList.add('s');
  startIntraday(code);loadServerIntraday(code);
  JG('/api/history/'+code).then(d=>{console.log('history data:',d);S.dFundData=d||[];S.historyLoaded=true;if(S.detailTab==='history')drawDetailChart();}).catch(e=>{console.error('history error:',e);S.dFundData=[];S.historyLoaded=true;});
}
function closeDetail(){G('detailModal').classList.remove('s');stopIntraday()}

// === 服务端日内数据 ===
async function loadServerIntraday(code){try{const d=await JG('/api/intraday/'+code);if(d&&d.length){S.intraday=d;saveIntraday(code,d);drawIntraday(code)}}catch(e){console.error('loadServerIntraday:',e)}}

// === 日内走势 ===
function startIntraday(code){
  stopIntraday();S.intraday=[];
  const tick=async()=>{try{const info=await JG('/api/fund/'+code);if(info&&info.estNav){const now=new Date();const t=now.getHours().toString().padStart(2,'0')+':'+now.getMinutes().toString().padStart(2,'0');const last=S.intraday[S.intraday.length-1];if(!last||last.time!==t)S.intraday.push({time:t,nav:info.estNav,change:info.estChange});drawIntraday(code)}}catch(e){console.error('intraday tick error:',e)}};
  tick();S.intradayTimer=setInterval(tick,30000);
  // 检查交易时段
  const h=new Date().getHours();const m=new Date().getMinutes();const isTrading=(h===9&&m>=30)||(h===10)||(h===11&&m<=30)||(h===13)||(h===14)||(h===15&&m===0);
  G('intradayStatus').textContent=isTrading?'交易时段，每30秒更新':'非交易时段，显示缓存数据';
}
function stopIntraday(){if(S.intradayTimer){clearInterval(S.intradayTimer);S.intradayTimer=null}}

function drawIntraday(code){
  const canvas=G('intradayChart'),ctx=canvas.getContext('2d'),dpr=window.devicePixelRatio||1,rect=canvas.parentElement.getBoundingClientRect();
  const W=rect.width,H=rect.height||220;canvas.width=W*dpr;canvas.height=H*dpr;canvas.style.width=W+'px';canvas.style.height=H+'px';ctx.scale(dpr,dpr);ctx.clearRect(0,0,W,H);
  const data=S.intraday;if(!data||data.length<1){ctx.fillStyle='#aeaeb2';ctx.font='14px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('暂无日内数据（需盘中打开页面采集）',W/2,H/2);return}
  const pad={t:20,r:16,b:36,l:52},cw=W-pad.l-pad.r,ch=H-pad.t-pad.b;
  const navs=data.map(d=>d.nav);const minV=Math.min(...navs),maxV=Math.max(...navs);
  const vr=maxV-minV||0.001,vp=vr*.15,aMin=minV-vp,aMax=maxV+vp,aR=aMax-aMin;
  const getX=i=>pad.l+(i/(data.length-1))*cw;const getY=v=>pad.t+(1-(v-aMin)/aR)*ch;
  // 网格
  ctx.strokeStyle=getComputedStyle(document.documentElement).getPropertyValue('--border').trim()||'#e5e5ea';ctx.lineWidth=.5;ctx.setLineDash([4,4]);
  for(let i=0;i<=4;i++){const y=pad.t+(i/4)*ch;ctx.beginPath();ctx.moveTo(pad.l,y);ctx.lineTo(W-pad.r,y);ctx.stroke();ctx.fillStyle='#aeaeb2';ctx.font='11px Inter,sans-serif';ctx.textAlign='right';ctx.fillText((aMax-(i/4)*aR).toFixed(4),pad.l-6,y+4)}
  ctx.setLineDash([]);
  // X轴标签
  ctx.fillStyle='#aeaeb2';ctx.font='11px Inter,sans-serif';ctx.textAlign='center';
  ctx.fillText(data[0].time,pad.l,H-8);if(data.length>2)ctx.fillText(data[Math.floor(data.length/2)].time,getX(Math.floor(data.length/2)),H-8);ctx.fillText(data[data.length-1].time,getX(data.length-1),H-8);
  // 昨收线
  const q=S.quotes[code];if(q&&q.nav){const y0=getY(q.nav);ctx.setLineDash([6,4]);ctx.strokeStyle='#aaa';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(pad.l,y0);ctx.lineTo(W-pad.r,y0);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#aaa';ctx.font='10px Inter,sans-serif';ctx.textAlign='left';ctx.fillText('昨收 '+q.nav.toFixed(4),pad.l+4,y0-5)}
  // 曲线
  const first=data[0].nav,last=data[data.length-1].nav;const lineColor=last>=first?'#ff3b30':'#34c759';
  const grad=ctx.createLinearGradient(0,pad.t,0,pad.t+ch);grad.addColorStop(0,lineColor+'20');grad.addColorStop(1,lineColor+'05');
  ctx.beginPath();ctx.moveTo(getX(0),getY(data[0].nav));for(let i=1;i<data.length;i++)ctx.lineTo(getX(i),getY(data[i].nav));ctx.lineTo(getX(data.length-1),pad.t+ch);ctx.lineTo(getX(0),pad.t+ch);ctx.closePath();ctx.fillStyle=grad;ctx.fill();
  ctx.beginPath();ctx.moveTo(getX(0),getY(data[0].nav));for(let i=1;i<data.length;i++)ctx.lineTo(getX(i),getY(data[i].nav));ctx.strokeStyle=lineColor;ctx.lineWidth=2;ctx.stroke();
  // 最新点
  const lx=getX(data.length-1),ly=getY(last);ctx.beginPath();ctx.arc(lx,ly,6,0,Math.PI*2);ctx.fillStyle=lineColor;ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.stroke();
  // 涨跌幅标签
  const chg=((last-q.nav)/q.nav*100);ctx.fillStyle=lineColor;ctx.font='bold 12px Inter,sans-serif';ctx.textAlign='right';ctx.fillText((chg>=0?'+':'')+chg.toFixed(2)+'%',lx-12,ly-10);
  // 触摸交互
  const tip=G('intradayTip'),tipDate=G('iTipDate'),tipVal=G('iTipVal');
  function showTip(mx){const r=canvas.getBoundingClientRect();const x=mx-r.left;const idx=Math.round((x-pad.l)/cw*(data.length-1));if(idx<0||idx>=data.length){tip.style.display='none';return}const d=data[idx];tipDate.textContent=d.time;tipVal.textContent='净值: '+d.nav.toFixed(4)+' ('+d.change.toFixed(2)+'%)';const px=getX(idx),py=getY(d.nav);let tx=px+12;if(tx+100>W)tx=px-112;tip.style.left=tx+'px';tip.style.top=(py-40)+'px';tip.style.display='block'}
  canvas.onmousemove=e=>showTip(e.clientX);canvas.onmouseleave=()=>{tip.style.display='none'};canvas.ontouchstart=canvas.ontouchmove=e=>{e.preventDefault();if(e.touches.length)showTip(e.touches[0].clientX)};
}

// === 历史图表 ===
async function loadDetailChart(){if(!S.historyLoaded){try{S.dFundData=await JG('/api/history/'+S.dCode);S.historyLoaded=true}catch{S.dFundData=[];S.historyLoaded=true}}if(S.dBench&&!S.dBenchData.length){try{S.dBenchData=await JG('/api/index/'+S.dBench)}catch{}}drawDetailChart()}

function drawDetailChart(){
  const canvas=G('detailChart'),ctx=canvas.getContext('2d'),dpr=window.devicePixelRatio||1,rect=canvas.parentElement.getBoundingClientRect();
  const W=rect.width,H=rect.height||220;canvas.width=W*dpr;canvas.height=H*dpr;canvas.style.width=W+'px';canvas.style.height=H+'px';ctx.scale(dpr,dpr);ctx.clearRect(0,0,W,H);
  let fd=S.dFundData.slice();if(S.dRange>0){const cutoff=new Date();cutoff.setDate(cutoff.getDate()-S.dRange);const cs=cutoff.toISOString().slice(0,10);fd=fd.filter(d=>d.date>=cs);}
  if(fd.length<2){ctx.fillStyle='#aeaeb2';ctx.font='14px Inter,sans-serif';ctx.textAlign='center';ctx.fillText(S.historyLoaded?'暂无历史数据（'+S.dFundData.length+'条）':'数据加载中...',W/2,H/2);return}
  const pad={t:20,r:16,b:36,l:52},cw=W-pad.l-pad.r,ch=H-pad.t-pad.b;
  let bd=[];if(S.dBench&&S.dBenchData.length>1){const fdSet=new Set(fd.map(d=>d.date));bd=S.dBenchData.filter(d=>fdSet.has(d.date));if(bd.length>1){const bf=bd[0].nav,bv=fd[0].nav;bd=bd.map(d=>({...d,nav:bv*d.nav/bf}))}}
  const allVals=[...fd.map(d=>d.nav)];if(bd.length)allVals.push(...bd.map(d=>d.nav));if(S.dBuyNav>0)allVals.push(S.dBuyNav);
  const minV=Math.min(...allVals),maxV=Math.max(...allVals),vr=maxV-minV||1,vp=vr*.1,aMin=minV-vp,aMax=maxV+vp,aR=aMax-aMin;
  const getX=i=>pad.l+(i/(fd.length-1))*cw;const getY=v=>pad.t+(1-(v-aMin)/aR)*ch;
  ctx.strokeStyle=getComputedStyle(document.documentElement).getPropertyValue('--border').trim()||'#e5e5ea';ctx.lineWidth=.5;ctx.setLineDash([4,4]);
  for(let i=0;i<=4;i++){const y=pad.t+(i/4)*ch;ctx.beginPath();ctx.moveTo(pad.l,y);ctx.lineTo(W-pad.r,y);ctx.stroke();ctx.fillStyle='#aeaeb2';ctx.font='11px Inter,sans-serif';ctx.textAlign='right';ctx.fillText((aMax-(i/4)*aR).toFixed(4),pad.l-6,y+4)}
  ctx.setLineDash([]);
  ctx.fillStyle='#aeaeb2';ctx.font='11px Inter,sans-serif';ctx.textAlign='center';
  const labels=fd.map(d=>d.date.slice(5));ctx.fillText(labels[0],getX(0),H-8);if(labels.length>2)ctx.fillText(labels[Math.floor(labels.length/2)],getX(Math.floor(labels.length/2)),H-8);ctx.fillText(labels[labels.length-1],getX(labels.length-1),H-8);
  if(S.dBuyNav>0&&S.dBuyNav>=aMin&&S.dBuyNav<=aMax){const cy=getY(S.dBuyNav);ctx.setLineDash([6,4]);ctx.strokeStyle='#ff9500';ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(pad.l,cy);ctx.lineTo(W-pad.r,cy);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#ff9500';ctx.font='bold 11px Inter,sans-serif';ctx.textAlign='left';ctx.fillText('成本 '+S.dBuyNav.toFixed(4),pad.l+4,cy-6)}
  if(bd.length>1){ctx.beginPath();ctx.moveTo(getX(0),getY(bd[0].nav));for(let i=1;i<bd.length;i++)ctx.lineTo(getX(i),getY(bd[i].nav));ctx.strokeStyle='#ffcc02';ctx.lineWidth=1.5;ctx.stroke()}
  const last=fd[fd.length-1].nav,first=fd[0].nav,lineColor=last>=first?'#ff3b30':'#34c759';
  const grad=ctx.createLinearGradient(0,pad.t,0,pad.t+ch);grad.addColorStop(0,lineColor+'25');grad.addColorStop(1,lineColor+'05');
  ctx.beginPath();ctx.moveTo(getX(0),getY(fd[0].nav));for(let i=1;i<fd.length;i++)ctx.lineTo(getX(i),getY(fd[i].nav));ctx.lineTo(getX(fd.length-1),pad.t+ch);ctx.lineTo(getX(0),pad.t+ch);ctx.closePath();ctx.fillStyle=grad;ctx.fill();
  ctx.beginPath();ctx.moveTo(getX(0),getY(fd[0].nav));for(let i=1;i<fd.length;i++)ctx.lineTo(getX(i),getY(fd[i].nav));ctx.strokeStyle=lineColor;ctx.lineWidth=2;ctx.stroke();
  const lx=getX(fd.length-1),ly=getY(last);ctx.beginPath();ctx.arc(lx,ly,6,0,Math.PI*2);ctx.fillStyle=lineColor;ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.stroke();
  const tip=G('chartTip'),tipDate=G('tipDate'),tipVal=G('tipVal'),tipBench=G('tipBench');
  function showTip(mx){const r=canvas.getBoundingClientRect();const x=mx-r.left;const idx=Math.round((x-pad.l)/cw*(fd.length-1));if(idx<0||idx>=fd.length){tip.style.display='none';return}const d=fd[idx];tipDate.textContent=d.date;tipVal.textContent='净值: '+d.nav.toFixed(4);if(bd.length>idx){tipBench.textContent='大盘: '+bd[idx].nav.toFixed(4);tipBench.style.display='block'}else{tipBench.style.display='none'}const px=getX(idx),py=getY(d.nav);let tx=px+12;if(tx+120>W)tx=px-132;tip.style.left=tx+'px';tip.style.top=(py-50)+'px';tip.style.display='block'}
  canvas.onmousemove=e=>showTip(e.clientX);canvas.onmouseleave=()=>{tip.style.display='none'};canvas.ontouchstart=canvas.ontouchmove=e=>{e.preventDefault();if(e.touches.length)showTip(e.touches[0].clientX)};
}

// === 收益曲线 ===
function renderChart(range){const h=[...S.hist].sort((a,b)=>a.date.localeCompare(b.date));if(!h||!h.length){const ctx=G('historyChart').getContext('2d');ctx.clearRect(0,0,G('historyChart').width,G('historyChart').height);ctx.fillStyle='#aeaeb2';ctx.font='14px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('暂无收益数据',G('historyChart').width/2,G('historyChart').height/2);return}
let f=h;if(range&&range>0)f=h.slice(-range);drawLine(G('historyChart'),f.map(x=>x.date.slice(5)),f.map(x=>x.totalAsset),false);const vals=f.map(x=>x.totalAsset);const hi=Math.max(...vals);const lo=Math.min(...vals);const vol=lo>0?(hi-lo)/lo*100:0;G('statHigh').textContent=money(hi);G('statLow').textContent=money(lo);G('statVol').textContent=vol.toFixed(2)+'%'}

function drawLine(canvas,labels,data,compact){const ctx=canvas.getContext('2d');const dpr=window.devicePixelRatio||1;const rect=canvas.parentElement.getBoundingClientRect();const w=rect.width,h=rect.height||200;canvas.width=w*dpr;canvas.height=h*dpr;canvas.style.width=w+'px';canvas.style.height=h+'px';ctx.scale(dpr,dpr);ctx.clearRect(0,0,w,h);if(data.length<2){ctx.fillStyle='#aeaeb2';ctx.font='14px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('数据不足',w/2,h/2);return}
const first=data[0],last=data[data.length-1];const lineColor=last>=first?'#ff3b30':'#34c759';const pad=compact?{t:24,r:16,b:34,l:16}:{t:24,r:16,b:40,l:60};const cw=w-pad.l-pad.r,ch=h-pad.t-pad.b;const minV=Math.min(...data),maxV=Math.max(...data);const vr=maxV-minV||1,vp=vr*.1;const aMin=minV-vp,aMax=maxV+vp,aR=aMax-aMin;
const getX=i=>pad.l+(i/(data.length-1))*cw;const getY=v=>pad.t+(1-(v-aMin)/aR)*ch;
ctx.strokeStyle='#e5e5ea';ctx.lineWidth=.5;ctx.setLineDash([4,4]);for(let i=0;i<=4;i++){const y=pad.t+(i/4)*ch;ctx.beginPath();ctx.moveTo(pad.l,y);ctx.lineTo(w-pad.r,y);ctx.stroke();if(!compact){const v=aMax-(i/4)*aR;ctx.fillStyle='#aeaeb2';ctx.font='11px Inter,sans-serif';ctx.textAlign='right';ctx.fillText(v.toFixed(2),pad.l-8,y+4)}}ctx.setLineDash([]);
ctx.fillStyle='#aeaeb2';const fs=compact?9:11;ctx.font=fs+'px Inter,sans-serif';ctx.textAlign='center';const minGap=compact?45:55;const maxL=Math.max(2,Math.floor(cw/minGap));const ls=Math.max(1,Math.ceil(labels.length/maxL));for(let i=0;i<labels.length;i+=ls)ctx.fillText(labels[i],getX(i),h-8);const li=labels.length-1;if(li%ls!==0)ctx.fillText(labels[li],getX(li),h-8);
const grad=ctx.createLinearGradient(0,pad.t,0,pad.t+ch);grad.addColorStop(0,lineColor+'30');grad.addColorStop(1,lineColor+'05');ctx.beginPath();ctx.moveTo(getX(0),getY(data[0]));for(let i=1;i<data.length;i++)ctx.lineTo(getX(i),getY(data[i]));ctx.lineTo(getX(data.length-1),pad.t+ch);ctx.lineTo(getX(0),pad.t+ch);ctx.closePath();ctx.fillStyle=grad;ctx.fill();
ctx.beginPath();ctx.moveTo(getX(0),getY(data[0]));for(let i=1;i<data.length;i++)ctx.lineTo(getX(i),getY(data[i]));ctx.strokeStyle=lineColor;ctx.lineWidth=2;ctx.stroke();
const lx=getX(data.length-1),ly=getY(data[data.length-1]);ctx.beginPath();ctx.arc(lx,ly,8,0,Math.PI*2);ctx.fillStyle=lineColor+'20';ctx.fill();ctx.beginPath();ctx.arc(lx,ly,4,0,Math.PI*2);ctx.fillStyle=lineColor;ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.stroke();ctx.fillStyle=lineColor;ctx.font='bold 12px Inter,sans-serif';ctx.textAlign='right';ctx.fillText(compact?data[data.length-1].toFixed(4):'¥'+data[data.length-1].toFixed(2),lx-12,ly-8)}

// === 工具 ===
function money(v){return v==null||isNaN(v)?'¥--':'¥'+v.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})}
function pnl2(v){if(v==null||isNaN(v))return'--';return(v>=0?'+':'-')+'¥'+Math.abs(v).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})}
function pct(v){if(v==null||isNaN(v))return'--';return(v>=0?'+':'')+v.toFixed(2)+'%'}
function setColor(el,v){el.className='ss '+(v>0?'up':v<0?'dn':'fl2')}
function updateTime(){G('updateTime').textContent='更新于 '+new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}
let tradeMode='buy';function openTrade(mode){tradeMode=mode;const f=S.port.find(x=>x.code===S.edit);if(!f)return;const q=S.quotes[S.edit];G('tradeTitle').textContent=mode==='buy'?'加仓':'减仓';G('tradeCode').textContent=S.edit;G('tradeName').textContent=q?q.name:f.name;G('tradeLabel').textContent=mode==='buy'?'买入金额（元）':'卖出份额';G('tradeAmount').value='';G('tradeAmount').placeholder=mode==='buy'?'如 1000':'如 500';G('btnTrade').textContent='确认'+(mode==='buy'?'加仓':'减仓');G('tradeModal').classList.add('s')}
function closeTrade(){G('tradeModal').classList.remove('s')}
async function doTrade(){const f=S.port.find(x=>x.code===S.edit);if(!f)return;const q=S.quotes[S.edit];const nav=q?(q.currentNav||q.estNav||q.nav):f.buyNav;const val=+G('tradeAmount').value;if(!val||val<=0){toast('请输入有效数值');return}
if(tradeMode==='buy'){const shares=val/nav;const newShares=f.shares+shares;const newCost=(f.buyNav*f.shares+val)/newShares;await JPU('/api/portfolio',{code:S.edit,buyNav:+newCost.toFixed(4),shares:+newShares.toFixed(2)});toast('加仓成功：+'+shares.toFixed(2)+'份')}else{const sellShares=val;if(sellShares>f.shares){toast('卖出份额超过持有份额');return}const newShares=f.shares-sellShares;if(newShares<0.01){await JD('/api/portfolio',{code:S.edit});toast('已清仓')}else{await JPU('/api/portfolio',{code:S.edit,shares:+newShares.toFixed(2)});toast('减仓成功：-'+sellShares.toFixed(2)+'份')}}closeTrade();closeEdit();await load()}
function toast(m){let t=document.createElement('div');t.textContent=m;t.style.cssText='position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:rgba(0,0,0,.8);color:#fff;padding:12px 24px;border-radius:10px;font-size:14px;font-weight:600;z-index:999;pointer-events:none';document.body.appendChild(t);setTimeout(()=>t.remove(),2000)}
</script>
</body>
</html>
`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path.startsWith('/api/')) return handleAPI(request, env, path);
    if (path === '/__raw_html') return new Response(getHTML(), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    return new Response(getHTML(), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  },
  async scheduled(event, env) {
    const kv = env.FUND_KV;
    const now = new Date();
    const h = now.getHours();
    const m = now.getMinutes();
    const wd = now.getDay();
    const isTrading = wd >= 1 && wd <= 5 && ((h === 9 && m >= 30) || h === 10 || (h === 11 && m <= 30) || h === 13 || h === 14 || (h === 15 && m === 0));
    if (!isTrading) return;
    // 采集日内数据
    const port = (await getK(kv, K.PORT)) || [];
    const today = now.toISOString().slice(0, 10);
    const timeStr = h.toString().padStart(2, '0') + ':' + m.toString().padStart(2, '0');
    let intraData = (await getK(kv, 'intraday_' + today)) || {};
    for (const fund of port) {
      const info = await fetchFundInfo(fund.code);
      if (info && info.estNav) {
        if (!intraData[fund.code]) intraData[fund.code] = [];
        const last = intraData[fund.code][intraData[fund.code].length - 1];
        if (!last || last.time !== timeStr) {
          intraData[fund.code].push({ time: timeStr, nav: info.estNav, change: info.estChange });
        }
      }
    }
    await setK(kv, 'intraday_' + today, intraData);
    // 也更新收益历史
    await updateAll(kv);
  },
};
