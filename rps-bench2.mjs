const TOKEN = "dd";
async function bench(name, url, total, conc){
  let ok=0,fail=0; const lat=[];
  const start=performance.now();
  for(let i=0;i<total;i+=conc){
    const batch=Math.min(conc,total-i);
    await Promise.all(Array.from({length:batch}, async()=>{
      const s=performance.now();
      try{
        const ctrl=new AbortController(); const t=setTimeout(()=>ctrl.abort(),5000);
        const r=await fetch(url,{headers:{"x-admin-token":TOKEN}, signal:ctrl.signal});
        clearTimeout(t);
        lat.push(performance.now()-s);
        if(r.status===200) ok++; else fail++;
        await r.text().catch(()=>{});
      }catch(e){ lat.push(performance.now()-s); fail++; }
    }));
  }
  const dt=(performance.now()-start)/1000;
  lat.sort((a,b)=>a-b);
  const p50=lat[Math.floor(lat.length*0.5)]?.toFixed(0)??0;
  const p95=lat[Math.floor(lat.length*0.95)]?.toFixed(0)??0;
  console.log(`${name.padEnd(22)} total=${total} conc=${conc} ok=${ok} fail=${fail} time=${dt.toFixed(2)}s RPS=${(total/dt).toFixed(1)} p50=${p50}ms p95=${p95}ms`);
}
console.log("--- RPS bench (real Supabase, t3.nano) ---");
await bench("health 100", "http://localhost:8080/health", 100, 20);
await bench("metrics 100", "http://localhost:8080/api/admin/metrics", 100, 20);
await bench("metrics 100 proxy", "http://localhost:3100/api/admin/metrics", 100, 20);
await bench("health 500", "http://localhost:8080/health", 500, 50);
console.log("done");
