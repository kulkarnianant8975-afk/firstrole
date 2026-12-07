import {verifyDiscoveredLead} from './lead-intake.mjs';
import {digest, validHTTPS} from './policy.mjs';

export async function recordSource(db, jobId, sourceUrl, sourceKind) {
  if (!validHTTPS(sourceUrl)) return;
  const url = new URL(sourceUrl);
  url.hash = "";
  for (const name of [...url.searchParams.keys()]) {
    if (/^(?:utm_|trk|tracking|token|auth|signature|session|gclid|fbclid)/i.test(name))
      url.searchParams.delete(name);
  }
  const clean = url.href;
  const id = await digest(JSON.stringify([jobId, clean]));
  const now = Date.now();
  await db.prepare(`INSERT INTO job_sources
    (id,job_id,source_url,source_kind,first_seen_at,last_seen_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET last_seen_at=excluded.last_seen_at`)
    .bind(id, jobId, clean, String(sourceKind || "indexed-web").slice(0, 40), now, now).run();
}

export async function collectLeads(db, companies, leads) {
  if(!Array.isArray(leads) || !leads.length || leads.length>100)
    throw new Error('Provide between one and 100 job leads.');
  const counts={collected:0,excluded:0,held:0,preserved:0,errors:0};
  const results=[];
  const catalogs = new Map();
  for(const lead of leads) {
    try {
      const job=await verifyDiscoveredLead(lead,companies,catalogs);
      await recordSource(db, job.id, lead.url, lead.sourceKind);
      if (job.official && job.officialUrl) {
        await recordSource(db, job.id, job.officialUrl, "official");
        const originalId = await digest(lead.url);
        if (originalId !== job.id) {
          await db.prepare("DELETE FROM jobs WHERE id=? AND json_extract(payload,'$.official')=0")
            .bind(originalId).run();
          await db.prepare("DELETE FROM job_sources WHERE job_id=?").bind(originalId).run();
        }
      }
      const existing=await db.prepare('SELECT status FROM jobs WHERE id=?').bind(job.id).first();
      if(existing?.status==='verified') {
        counts.preserved++;
        results.push({id:job.id,status:'preserved'});
        continue;
      }
      const written = await db.prepare(`INSERT INTO jobs (id,status,checked_at,payload) VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status,checked_at=excluded.checked_at,payload=excluded.payload
        WHERE jobs.status<>'verified' AND jobs.checked_at<=excluded.checked_at
          AND json_extract(jobs.payload,'$.research') IS NULL`)
        .bind(job.id,job.status,job.checkedAt,JSON.stringify(job)).run();
      if (!written.meta.changes) {
        counts.preserved++;
        results.push({id:job.id,status:'preserved'});
        continue;
      }
      counts.collected++;
      if(job.status==='rejected')counts.excluded++;
      else counts.held++;
      results.push({id:job.id,company:job.company,title:job.title,status:job.status,reason:job.reason});
    }catch(error){counts.errors++;results.push({status:'error',reason:error.message});}
  }
  const now=Date.now();
  const id='collection:'+await digest(JSON.stringify(leads.map(l=>l?.url||'').sort()));
  const sources=[...new Set(leads.map(l=>{try{return new URL(l.url).hostname;}catch{return 'invalid-source';}}))];
  const payload={id,kind:'collection',counts,sources,total:1,tasks:[],events:[{
    label:'Job portal collection',status:counts.errors?'error':'complete',time:now,
    count:counts.collected,
    message:`${counts.collected} collected, ${counts.excluded} excluded, ${counts.held} held for official verification, ${counts.preserved} existing verified records preserved, ${counts.errors} errors.`,
  }]};
  await db.prepare('INSERT INTO runs (id,owner,status,created_at,updated_at,lease_until,step,payload) VALUES (?,?,?,?,?,0,1,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at,payload=excluded.payload').bind(id,'__firstrole_daily__',counts.errors?'partial':'completed',now,now,JSON.stringify(payload)).run();
  return {id,counts,results};
}
