// Razorpay Subscriptions for the student plan. Access is granted only from
// Razorpay-signed data: the checkout signature for the first payment and signed
// webhooks for renewals. Cancelling stops renewals; paid time is kept.
import { notifyPaymentProblem } from "./notifications.mjs";

const RAZORPAY_API = "https://api.razorpay.com/v1";
const FIRST_PERIOD_MS = 31 * 24 * 60 * 60 * 1000;
const BILLING_CYCLES = 60;
const RENEWING = ["authenticated", "active", "pending"];
const PAYMENT_PROBLEM = ["pending", "halted"];
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]{6,40}$/;
const PAYMENT_ID = /^pay_[A-Za-z0-9]{6,40}$/;

const json = (body, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const err = (message, status = 400) =>
  Object.assign(new Error(message), { status });

export function billingConfigured(env) {
  return Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && env.RAZORPAY_PLAN_ID);
}

export function monthlyPrice(env) {
  const price = Number(env.FIRSTROLE_MONTHLY_PRICE_INR);
  return Number.isFinite(price) && price > 0 ? price : 49;
}

// Students who joined before FIRSTROLE_FREE_JOINED_BEFORE (an ISO time) are
// founding members and never pay. FIRSTROLE_FREE_TRIAL=1 opens everything to
// everyone else only until payments are configured.
export function foundingCutoff(env) {
  const at = Date.parse(env.FIRSTROLE_FREE_JOINED_BEFORE || "");
  return Number.isFinite(at) ? at : 0;
}
export function openTrial(env) {
  return env.FIRSTROLE_FREE_TRIAL === "1" && !billingConfigured(env);
}
export async function freeAccess(db, env, owner) {
  const cutoff = foundingCutoff(env);
  const row = cutoff ? await db.prepare("SELECT first_seen FROM students WHERE owner=?").bind(owner).first() : null;
  const founding = Boolean(row && row.first_seen < cutoff);
  return { founding, trial: !founding && openTrial(env) };
}

export async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(signature)].map((n) => n.toString(16).padStart(2, "0")).join("");
}

function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

async function razorpay(env, path, body) {
  let response;
  try {
    response = await fetch(RAZORPAY_API + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: "Basic " + btoa(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw err("The payment provider could not be reached. Please try again.", 502);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw err(data.error?.description || `The payment provider returned HTTP ${response.status}.`, 502);
  return data;
}

export async function subscriptionFor(db, owner, now = Date.now()) {
  const row = await db
    .prepare("SELECT * FROM subscriptions WHERE owner=? ORDER BY paid_until DESC, updated_at DESC LIMIT 1")
    .bind(owner)
    .first();
  if (!row) return { active: false, status: "none", paidUntil: null, renews: false };
  return {
    active: row.paid_until > now,
    status: row.status,
    paidUntil: row.paid_until || null,
    renews: RENEWING.includes(row.status),
  };
}

// Paid time only grows. A period end counts only while Razorpay reports the
// subscription active; the first payment counts only with a valid checkout signature.
async function applySubscription(db, entity, { owner, firstPayment = false } = {}) {
  const row = await db.prepare("SELECT * FROM subscriptions WHERE id=?").bind(entity.id).first();
  const ownerId = row?.owner || owner;
  if (!ownerId) return false;
  const now = Date.now();
  const previous = row?.paid_until || 0;
  const periodEnd = entity.status === "active" && Number.isInteger(entity.current_end)
    ? entity.current_end * 1000
    : 0;
  const firstPeriod = firstPayment && previous === 0 && !periodEnd ? now + FIRST_PERIOD_MS : 0;
  const paidUntil = Math.max(previous, periodEnd, firstPeriod);
  const status = typeof entity.status === "string" ? entity.status : row?.status || "created";
  const payload = JSON.stringify({
    id: entity.id,
    planId: entity.plan_id ?? null,
    currentStart: entity.current_start ?? null,
    currentEnd: entity.current_end ?? null,
    paidCount: entity.paid_count ?? null,
  });
  if (row)
    await db
      .prepare("UPDATE subscriptions SET status=?,paid_until=?,updated_at=?,payload=? WHERE id=?")
      .bind(status, paidUntil, now, payload, entity.id)
      .run();
  else
    await db
      .prepare("INSERT INTO subscriptions (id,owner,status,paid_until,created_at,updated_at,payload) VALUES (?,?,?,?,?,?,?)")
      .bind(entity.id, ownerId, status, paidUntil, now, now, payload)
      .run();
  // Razorpay retries a failed charge ("pending") and then gives up ("halted").
  if (PAYMENT_PROBLEM.includes(status) && !PAYMENT_PROBLEM.includes(row?.status)) await notifyPaymentProblem(db, ownerId, now);
  return true;
}

// Stops every renewing subscription of this owner at Razorpay. Returns how many.
export async function cancelRenewing(db, env, owner) {
  const rows = (await db
    .prepare(`SELECT id FROM subscriptions WHERE owner=? AND status IN (${RENEWING.map(() => "?").join(",")})`)
    .bind(owner, ...RENEWING)
    .all()).results;
  if (rows.length && !billingConfigured(env)) throw err("Payments are not reachable right now. Try again later.", 503);
  for (const { id } of rows) {
    // Immediate cancellation stops future charges; UPI mandates do not support
    // end-of-cycle cancellation. Paid time is kept by applySubscription.
    const entity = await razorpay(env, `/subscriptions/${id}/cancel`, { cancel_at_cycle_end: 0 });
    await applySubscription(db, { ...entity, id }, { owner });
  }
  return rows.length;
}

export async function handleBilling(request, env, { owner, path }) {
  const db = env.DB;
  if (path === "/api/billing" && request.method === "GET")
    return json({
      ...(await subscriptionFor(db, owner)),
      configured: billingConfigured(env),
      priceInr: monthlyPrice(env),
    });

  if (path === "/api/billing/subscribe" && request.method === "POST") {
    if (!billingConfigured(env))
      throw err("Subscriptions are not open yet. Please check back soon.", 503);
    if ((await subscriptionFor(db, owner)).active)
      throw err("Your subscription is already active.", 409);
    const created = await razorpay(env, "/subscriptions", {
      plan_id: env.RAZORPAY_PLAN_ID,
      total_count: BILLING_CYCLES,
      quantity: 1,
      customer_notify: 1,
      notes: { firstrole_owner: owner },
    });
    if (!SUBSCRIPTION_ID.test(created.id || ""))
      throw err("The payment provider did not return a subscription.", 502);
    const now = Date.now();
    await db
      .prepare("INSERT INTO subscriptions (id,owner,status,paid_until,created_at,updated_at,payload) VALUES (?,?,?,0,?,?,?)")
      .bind(created.id, owner, created.status || "created", now, now,
        JSON.stringify({ id: created.id, planId: env.RAZORPAY_PLAN_ID }))
      .run();
    return json({
      subscriptionId: created.id,
      keyId: env.RAZORPAY_KEY_ID,
      priceInr: monthlyPrice(env),
    });
  }

  if (path === "/api/billing/verify" && request.method === "POST") {
    if (!billingConfigured(env))
      throw err("Subscriptions are not open yet. Please check back soon.", 503);
    const body = await request.json();
    const subscriptionId = body.razorpay_subscription_id;
    const paymentId = body.razorpay_payment_id;
    if (!SUBSCRIPTION_ID.test(subscriptionId || "") || !PAYMENT_ID.test(paymentId || "") ||
        typeof body.razorpay_signature !== "string")
      throw err("Payment details are incomplete.");
    const row = await db
      .prepare("SELECT id FROM subscriptions WHERE id=? AND owner=?")
      .bind(subscriptionId, owner)
      .first();
    if (!row) throw err("Subscription not found.", 404);
    const expected = await hmacHex(env.RAZORPAY_KEY_SECRET, `${paymentId}|${subscriptionId}`);
    if (!sameText(expected, body.razorpay_signature))
      throw err("Payment could not be verified. If money was deducted, write to 1St-Role support.", 400);
    // The signature proves the first payment. The live status is a bonus; webhooks catch up.
    let entity;
    try {
      entity = await razorpay(env, `/subscriptions/${subscriptionId}`);
    } catch {
      entity = { id: subscriptionId, status: "authenticated" };
    }
    if (entity.id !== subscriptionId) entity = { id: subscriptionId, status: "authenticated" };
    await applySubscription(db, entity, { owner, firstPayment: true });
    return json(await subscriptionFor(db, owner));
  }

  if (path === "/api/billing/cancel" && request.method === "POST") {
    if (!billingConfigured(env))
      throw err("Subscriptions are not open yet.", 503);
    if (!(await cancelRenewing(db, env, owner))) throw err("There is no renewing subscription to cancel.", 409);
    return json(await subscriptionFor(db, owner));
  }

  throw err("Endpoint not found.", 404);
}

export async function handleRazorpayWebhook(request, env) {
  if (!env.RAZORPAY_WEBHOOK_SECRET || !env.DB)
    return json({ error: "Payment webhook is not configured." }, 503);
  const body = await request.text();
  const expected = await hmacHex(env.RAZORPAY_WEBHOOK_SECRET, body);
  if (!sameText(expected, request.headers.get("x-razorpay-signature") || ""))
    return json({ error: "Invalid signature." }, 401);
  let event;
  try {
    event = JSON.parse(body);
  } catch {
    return json({ error: "Invalid JSON." }, 400);
  }
  const entity = event?.payload?.subscription?.entity;
  if (!String(event?.event || "").startsWith("subscription.") || !SUBSCRIPTION_ID.test(entity?.id || ""))
    return json({ ok: true, ignored: true });
  const known = await env.DB.prepare("SELECT id FROM subscriptions WHERE id=?").bind(entity.id).first();
  if (!known && entity.plan_id !== env.RAZORPAY_PLAN_ID) return json({ ok: true, ignored: true });
  const owner = typeof entity.notes?.firstrole_owner === "string" ? entity.notes.firstrole_owner : undefined;
  await applySubscription(env.DB, entity, { owner });
  return json({ ok: true });
}
