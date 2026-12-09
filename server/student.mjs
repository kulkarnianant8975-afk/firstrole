// Student-side records: the application tracker and the resume file. Every
// record belongs to the signed-in student and is never shown to anyone else.
import { visible } from "./policy.mjs";

export const STAGES = ["saved", "applied", "interview", "offer", "rejected"];
export const MAX_RESUME_BYTES = 2 * 1024 * 1024;

const json = (body, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
const err = (message, status = 400) => Object.assign(new Error(message), { status });

const decodeApplication = (row) => ({ ...JSON.parse(row.payload), jobId: row.job_id, stage: row.stage, updatedAt: row.updated_at });

export async function applicationsFor(db, owner) {
  return (await db.prepare("SELECT * FROM applications WHERE owner=? ORDER BY updated_at DESC LIMIT 300")
    .bind(owner).all()).results.map(decodeApplication);
}

export async function resumeInfo(db, owner) {
  const row = await db.prepare("SELECT file_name, size, uploaded_at FROM resumes WHERE owner=?").bind(owner).first();
  return row ? { fileName: row.file_name, size: row.size, uploadedAt: row.uploaded_at } : null;
}

const safeFileName = (name) =>
  String(name || "resume.pdf").replace(/[^\w.\- ]+/g, "").trim().slice(0, 80).replace(/(\.pdf)?$/i, ".pdf");

export async function handleStudent(request, env, { db, owner, path }) {
  if (path === "/api/applications" && request.method === "GET")
    return json({ applications: await applicationsFor(db, owner) });

  if (path === "/api/applications" && request.method === "POST") {
    const body = await request.json();
    if (typeof body.jobId !== "string" || body.jobId.length > 250) throw err("Choose a job.");
    const id = owner + ":" + body.jobId;
    const existing = await db.prepare("SELECT * FROM applications WHERE id=?").bind(id).first();
    if (body.stage === null) {
      await db.prepare("DELETE FROM applications WHERE id=? AND owner=?").bind(id, owner).run();
      return json({ removed: true });
    }
    if (!STAGES.includes(body.stage)) throw err("Choose a valid stage.");
    const notes = typeof body.notes === "string" ? body.notes.slice(0, 1000) : undefined;
    const now = Date.now();
    let record;
    if (existing) {
      record = JSON.parse(existing.payload);
    } else {
      // A new entry needs a job the student can currently see; the snapshot keeps
      // the tracker readable after the job closes.
      const row = await db.prepare("SELECT * FROM jobs WHERE id=?").bind(body.jobId).first();
      const job = row && { ...JSON.parse(row.payload), status: row.status };
      if (!job || !visible(job)) throw err("Only jobs in the feed can be added to the tracker.", 409);
      record = {
        job: {
          title: job.title, company: job.company, location: job.location, track: job.track,
          applyUrl: job.officialUrl || job.companyApplyUrl || null,
        },
        history: [],
      };
    }
    if (!existing || existing.stage !== body.stage) record.history = [...(record.history || []), { stage: body.stage, at: now }].slice(-20);
    if (notes !== undefined) record.notes = notes;
    await db.prepare(`INSERT INTO applications (id,owner,job_id,stage,updated_at,payload) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET stage=excluded.stage,updated_at=excluded.updated_at,payload=excluded.payload`)
      .bind(id, owner, body.jobId, body.stage, now, JSON.stringify(record)).run();
    return json({ ...record, jobId: body.jobId, stage: body.stage, updatedAt: now });
  }

  if (path === "/api/resume" && request.method === "GET") {
    const row = await db.prepare("SELECT * FROM resumes WHERE owner=?").bind(owner).first();
    if (!row) throw err("No resume uploaded yet.", 404);
    return new Response(row.data, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${row.file_name}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (path === "/api/resume" && request.method === "POST") {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (!bytes.length) throw err("Choose a PDF file.");
    if (bytes.length > MAX_RESUME_BYTES) throw err("The resume must be 2 MB or smaller.", 413);
    if (String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") throw err("The resume must be a PDF file.", 415);
    const fileName = safeFileName(new URL(request.url).searchParams.get("name"));
    const now = Date.now();
    await db.prepare(`INSERT INTO resumes (owner,file_name,size,uploaded_at,data) VALUES (?,?,?,?,?)
      ON CONFLICT(owner) DO UPDATE SET file_name=excluded.file_name,size=excluded.size,uploaded_at=excluded.uploaded_at,data=excluded.data`)
      .bind(owner, fileName, bytes.length, now, bytes).run();
    return json({ fileName, size: bytes.length, uploadedAt: now });
  }

  if (path === "/api/resume/delete" && request.method === "POST") {
    await db.prepare("DELETE FROM resumes WHERE owner=?").bind(owner).run();
    return json({ removed: true });
  }

  throw err("Endpoint not found.", 404);
}
