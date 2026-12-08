import React, { useState } from "react";
import { Database, Eye, ShieldCheck, ArrowUpRight, Loader2 } from "lucide-react";

const ICON = { size: 18, strokeWidth: 1.75 };

// Shown after sign-in until the student accepts the current Terms and Privacy Policy.
export default function ConsentPage({ live, api, onAccepted, signOut }) {
  const [agree, setAgree] = useState(false);
  const [adult, setAdult] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const again = Boolean(live.consent?.acceptedVersion);
  const first = (live.user?.name || "").split(/\s+/)[0];

  async function accept() {
    setBusy("accept");
    setError("");
    try {
      await api("/consent", { version: live.consent.version, agree, adult });
      await onAccepted();
    } catch (e) {
      setError(e.message);
      setBusy("");
    }
  }
  async function decline() {
    setBusy("decline");
    try {
      await api("/account/delete", { confirm: "DELETE" });
    } catch {
      // Signing out still happens; nothing else is stored before acceptance.
    }
    await signOut();
  }

  return (
    <div className="lp">
      <main className="lp-consent" aria-labelledby="consent-title">
        <div className="lp-brand">
          <span className="lp-mark">f</span>
          firstrole
        </div>
        <h1 id="consent-title">{again ? "We updated our policies." : `Welcome${first ? `, ${first}` : ""}. One step before you start.`}</h1>
        <p className="lp-lead">
          {again
            ? "Please read what changed and accept to keep using FirstRole."
            : "Here is what FirstRole keeps about you and what you can do with it. The full text is in the Terms and Privacy Policy."}
        </p>
        <ul className="lp-points">
          <li>
            <Database {...ICON} />
            <div>
              <b>What we keep</b>
              <span>Your Google name and email, and anything you add: profile, resume, tracker and notes. We never see passwords or card details.</span>
            </div>
          </li>
          <li>
            <Eye {...ICON} />
            <div>
              <b>Who sees it</b>
              <span>You, and the institute's placement staff, so they can help you. Never sold, no ads, no tracking. Only you can open your resume.</span>
            </div>
          </li>
          <li>
            <ShieldCheck {...ICON} />
            <div>
              <b>You stay in control</b>
              <span>Download your data or delete your account at any time from your profile. Deleting removes everything.</span>
            </div>
          </li>
        </ul>
        <p className="lp-read">
          Read the full <a href="/terms" target="_blank" rel="noreferrer">Terms of Use <ArrowUpRight size={13} /></a>{" "}
          and <a href="/privacy" target="_blank" rel="noreferrer">Privacy Policy <ArrowUpRight size={13} /></a>.
        </p>
        <label className="lp-check">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span>I have read and agree to the Terms of Use and the Privacy Policy.</span>
        </label>
        <label className="lp-check">
          <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} />
          <span>I am 18 years or older.</span>
        </label>
        {error && <p className="lp-error" role="alert">{error}</p>}
        <div className="lp-actions">
          <button className="lp-accept" disabled={!agree || !adult || Boolean(busy)} onClick={accept}>
            {busy === "accept" && <Loader2 size={16} className="sa-spin" />} Accept and continue
          </button>
          <button className="lp-decline" disabled={Boolean(busy)} onClick={decline}>
            {busy === "decline" ? "Removing…" : "Decline and sign out"}
          </button>
        </div>
        <p className="lp-small">If you decline, we remove your sign-in record and you are signed out.</p>
      </main>
    </div>
  );
}
