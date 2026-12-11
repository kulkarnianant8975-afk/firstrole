// Public policy pages: Privacy, Terms, Refunds and Contact. Students accept
// POLICY_VERSION before using 1St-Role; change it whenever the Privacy Policy
// or Terms change in substance, and everyone is asked to accept again.
// Operator details come from env so they can be corrected without a
// code change.

import { foundingCutoff, monthlyPrice } from "./billing.mjs";

export const POLICY_VERSION = "2026-12-11.1";
export const BACKUP_DAYS = 30;
const UPDATED = "11 December 2026";

const escape = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function operator(env = {}) {
  return {
    name: env.FIRSTROLE_OPERATOR_NAME || "Devansh Computer Education",
    place: env.FIRSTROLE_OPERATOR_ADDRESS || "Parbhani, Maharashtra, India",
    email: env.FIRSTROLE_CONTACT_EMAIL || "kulkarnianant8975@gmail.com",
    grievance: env.FIRSTROLE_GRIEVANCE_OFFICER || "",
    price: monthlyPrice(env),
    foundingBefore: foundingCutoff(env),
  };
}

const PAGES = {
  "/privacy": ["Privacy Policy", (o) => `
<p class="lead">This policy explains what 1St-Role stores about you, why, who can see it, and how you can download or delete it.
It is written to meet India's Digital Personal Data Protection Act, 2023.</p>

<h2>Who we are</h2>
<p>1St-Role is run by ${escape(o.name)}, ${escape(o.place)} (“we”). We decide how your data is used, and we are
responsible for it. Contact: <a href="mailto:${escape(o.email)}">${escape(o.email)}</a>.</p>

<h2>What we store</h2>
<ul>
  <li><b>From Google Sign-In:</b> your name, email address and Google account ID. We never see your Google password.</li>
  <li><b>What you add:</b> your profile (role, city, education, college, graduation year, skills, project links), your resume
    PDF if you upload one, jobs you save or track, and notes you write in the tracker.</li>
  <li><b>Activity:</b> when you first and last signed in, how many times you visited, and when you accepted this policy.</li>
  <li><b>Notifications:</b> the notes we show you in 1St-Role and which kinds you turned off. If you turn on browser
    notifications, also the push address your browser gives us for that device.</li>
  <li><b>Payments:</b> your subscription status and paid-until date. Card, UPI and bank details go only to Razorpay; we never see them.</li>
  <li><b>Security logs:</b> our hosting may record your IP address and browser type to keep the service safe.</li>
</ul>
<p>We use one cookie, which keeps you signed in. There are no advertising cookies, no analytics, and no trackers.</p>

<h2>Why we use it</h2>
<ul>
  <li>To sign you in and keep your account separate from everyone else's.</li>
  <li>To show jobs that match your profile, and run your tracker and resume.</li>
  <li>To send the daily job email, only if you turn it on.</li>
  <li>To let the 1St-Role team help you with your job search.</li>
  <li>To take the subscription payment, if you subscribe.</li>
</ul>
<p>We use your data only for these purposes, and only with your consent, which you give by accepting this policy.</p>

<h2>Notifications</h2>
<p>We only notify you about four things: new jobs that match your profile (at most once a day), a job you saved that is no
longer listed, notices from the 1St-Role team, and problems with a payment. You can turn off each kind except payment problems
in your profile. Notifications are deleted after 30 days.</p>
<p>Browser notifications are off until you turn them on for a device. They are encrypted from our server to your browser, so the push
service that delivers them (Google, Apple, Mozilla or Microsoft, depending on your browser) cannot read them. They contain only a
title, one line and a link into 1St-Role, never your name, email or profile. We send none between 9 pm and 8 am, and at most three a day.
1St-Role never asks for passwords, OTPs or payment details in a notification.</p>

<h2>Who can see it</h2>
<ul>
  <li><b>You.</b> Only you can download your resume.</li>
  <li><b>The 1St-Role team at ${escape(o.name)}:</b> they see your name, email, profile, when you signed in, and how many jobs you
    applied to. They use this only to help with your job search.</li>
  <li><b>Service providers that work for us:</b> Google (sign-in), Hostinger (the server that stores the data), Resend
    (sends emails, only when email is turned on), Razorpay (payments), and your browser's push service (only if you turn on
    browser notifications). They may use your data only to provide their service to us.</li>
</ul>
<p>We never sell your data and never show you ads. Employers do not see your profile: you apply to them yourself, on their own website.
The AI tools we use read public job pages, never your personal data.</p>

<h2>How long we keep it</h2>
<p>We keep your data while your account exists. When you delete your account, it is removed from the live system at once and
from our backups within ${BACKUP_DAYS} days. Razorpay keeps its own payment records for as long as the law requires.</p>

<h2>Your rights</h2>
<ul>
  <li><b>See your data:</b> Profile → “Download my data” gives you everything we hold about you.</li>
  <li><b>Correct it:</b> edit your profile at any time.</li>
  <li><b>Delete it, and withdraw consent:</b> Profile → “Delete my account” erases your account and data. This also cancels any subscription.</li>
  <li><b>Complain:</b> write to the contact below. We reply within 7 days and resolve your complaint within 30 days. If you are not satisfied,
    you can complain to the Data Protection Board of India.</li>
  <li><b>Nominate someone:</b> you can name a person who may use these rights if you die or cannot act for yourself. Write to us to do this.</li>
</ul>

<h2>Security</h2>
<p>All traffic uses HTTPS. Sign-in sessions are signed and expire. Only approved 1St-Role staff accounts can see the staff
pages. Each student can open only their own resume, tracker and notes. Daily backups are kept on the same server. No system is
perfectly secure. If a breach affects your data, we will tell you and the Data Protection Board as the law requires.</p>

<h2>Age</h2>
<p>1St-Role is for people aged 18 or older. If you are under 18, please do not use it.</p>

<h2>Changes</h2>
<p>If this policy changes in a way that matters, we will ask you to read and accept the new version before you continue.</p>

<h2>Contact and grievances</h2>
<p>${o.grievance ? `Grievance Officer: ${escape(o.grievance)}<br>` : ""}${escape(o.name)}, ${escape(o.place)}<br>
<a href="mailto:${escape(o.email)}">${escape(o.email)}</a></p>`],

  "/terms": ["Terms of Use", (o) => `
<p class="lead">These terms are the agreement between you and ${escape(o.name)} for using 1St-Role. By accepting them,
you agree to follow them.</p>

<h2>What 1St-Role does</h2>
<p>1St-Role lists jobs for freshers and checks each one on the company's own website, or has a member of the 1St-Role team check it.
We show you the sentence we checked. We do not apply for you, and we do not post anything for you.</p>

<h2>No job guarantee</h2>
<p>We work hard to remove jobs that actually ask for experience, but companies can change or remove a job at any time.
Before you apply, read the job on the company's own page. 1St-Role does not promise interviews, offers or placement.</p>

<h2>Never pay for a job</h2>
<p>Real employers do not charge you to apply, to interview, or for “training” or a “security deposit” before joining.
If anyone asks you for money for a job, don't pay, and tell us at <a href="mailto:${escape(o.email)}">${escape(o.email)}</a>.</p>

<h2>Your account</h2>
<ul>
  <li>Each account is for one person. Sign in with your own Google account and don't share it.</li>
  <li>You must be 18 or older.</li>
  <li>Keep your profile honest. Upload only a resume that is yours.</li>
</ul>

<h2>Fair use</h2>
<ul>
  <li>Don't copy, scrape or resell the job list or the people suggestions.</li>
  <li>When you contact people 1St-Role suggests, be polite and brief, and don't spam them.</li>
  <li>Don't try to get into other students' data or the staff pages, or to disrupt the service.</li>
</ul>
<p>We may suspend accounts that break these rules.</p>

<h2>Subscription</h2>
<p>1St-Role costs ₹${o.price} per month, paid through Razorpay, and it renews every month until you cancel.
${o.foundingBefore ? `If you joined before ${escape(new Date(o.foundingBefore).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" }))}, you are a founding member: you keep full access free and never pay. ` : ""}While a free trial is running, you get full access without paying. Cancelling and refunds are explained in the
<a href="/refunds">Refund &amp; Cancellation Policy</a>.</p>

<h2>Your content</h2>
<p>Your profile, resume and notes remain yours. You let us store and show them only as the
<a href="/privacy">Privacy Policy</a> describes. You can delete them at any time.</p>

<h2>Limits of liability</h2>
<p>1St-Role is provided as it is. To the extent the law allows, we are not responsible for any employer's decisions or actions,
or for losses that come from relying on a job listing. If we are found responsible for anything, our total liability is limited to the
fees you paid us in the last three months.</p>

<h2>Ending</h2>
<p>You can stop at any time by deleting your account from your profile. We may close the service with 30 days' notice. If we do,
we will refund any unused part of a paid month.</p>

<h2>Law</h2>
<p>These terms are governed by the laws of India, and the courts at Parbhani, Maharashtra, have jurisdiction.
If these terms change, we will ask you to accept the new version.</p>`],

  "/refunds": ["Refund & Cancellation Policy", (o) => `
<p class="lead">Simple rules for the ₹${o.price} per month 1St-Role subscription.</p>
<h2>Cancelling</h2>
<p>You can cancel at any time from your 1St-Role account, or by writing to <a href="mailto:${escape(o.email)}">${escape(o.email)}</a>.
After you cancel, you will not be charged again, and you keep access until the end of the month you have already paid for.
Deleting your account cancels the subscription too.</p>
<h2>Refunds</h2>
<ul>
  <li>Months already paid for are not refunded, partly or fully, except in the cases below.</li>
  <li>If you were charged twice, or money left your account but the payment failed, we refund it in full.</li>
  <li>If we close 1St-Role, we refund the unused part of your paid month.</li>
</ul>
<p>To ask for a refund, write to <a href="mailto:${escape(o.email)}">${escape(o.email)}</a> within 30 days of the charge. Include the
email you sign in with and the payment ID from Razorpay. Approved refunds go back to the way you paid, within 5–7 working days.</p>`],

  "/contact": ["Contact us", (o) => `
<p class="lead">Questions, problems with a job listing, privacy requests or refunds. Write to us and we will reply within 7 days.</p>
<p><b>${escape(o.name)}</b><br>${escape(o.place)}<br>
Email: <a href="mailto:${escape(o.email)}">${escape(o.email)}</a></p>
${o.grievance ? `<p>Grievance Officer: ${escape(o.grievance)}</p>` : ""}
<p>To download or delete your data, sign in and go to Profile. You can also email us, and we will act within 30 days.</p>`],
};

export function legalPage(pathname, env) {
  const page = PAGES[pathname];
  if (!page) return null;
  const [title, body] = page;
  const o = operator(env);
  const nav = Object.entries(PAGES).map(([path, [label]]) =>
    `<a href="${path}"${path === pathname ? ' aria-current="page"' : ""}>${escape(label.replace(" & Cancellation Policy", "s").replace(" Policy", "").replace("Contact us", "Contact"))}</a>`).join("");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · 1St-Role</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>
:root{--bg:#f6f4ee;--ink:#1d2722;--muted:#5d6b64;--line:#e3e0d6;--accent:#1f6b55}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif}
header{border-bottom:1px solid var(--line);background:#fbfaf6}
.bar{max-width:760px;margin:auto;padding:14px 16px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
.brand{font-weight:700;color:var(--ink);text-decoration:none;margin-right:auto}
nav{display:flex;gap:14px;flex-wrap:wrap}nav a{color:var(--muted);text-decoration:none;font-size:14px}
nav a[aria-current]{color:var(--accent);font-weight:600}
main{max-width:760px;margin:auto;padding:32px 16px 64px}h1{font-size:30px;line-height:1.2;margin:0 0 4px;letter-spacing:-.01em}
.updated{color:var(--muted);font-size:14px;margin:0 0 24px}.lead{font-size:18px}
h2{font-size:19px;margin:32px 0 8px}ul{padding-left:20px}li{margin:6px 0}a{color:var(--accent)}
</style></head><body>
<header><div class="bar"><a class="brand" href="/">1st-role</a><nav>${nav}</nav></div></header>
<main><h1>${escape(title)}</h1><p class="updated">Last updated ${UPDATED}${pathname === "/privacy" || pathname === "/terms" ? ` · version ${POLICY_VERSION}` : ""}</p>
${body(o)}</main></body></html>`;
  return new Response(html, { headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'",
  } });
}
