import tls from "node:tls";
import { extractJobAlerts } from "./email-alerts.mjs";
import { collectLeads } from "./collection.mjs";

// The IMAP reader keeps each raw byte as one character (latin1), so a body is
// turned back into bytes and decoded with the charset its part declares. Without
// this, UTF-8 text such as "–" arrives as "â\x80\x93".
function bytesOf(value) {
  return Buffer.from(String(value || ""), "latin1");
}

function decodeQuotedPrintable(value) {
  const text = String(value || "").replace(/=\r?\n/g, "");
  const bytes = [];
  for (let i = 0; i < text.length; i++) {
    const hex = text[i] === "=" ? text.slice(i + 1, i + 3) : "";
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else bytes.push(text.charCodeAt(i) & 0xff);
  }
  return Buffer.from(bytes);
}

function charsetOf(contentType = "") {
  return contentType.match(/charset\s*=\s*"?([^";\s]+)"?/i)?.[1] || "utf-8";
}

function textFrom(bytes, charset) {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function decodeBody(body, encoding = "", contentType = "") {
  const enc = encoding.toLowerCase().trim();
  const value = String(body || "");
  // Text that is already decoded (characters above one byte) is kept as it is.
  if (/[^\x00-\xff]/.test(value)) return value;
  const charset = charsetOf(contentType);
  if (enc === "base64") return textFrom(Buffer.from(value.replace(/\s+/g, ""), "base64"), charset);
  if (enc === "quoted-printable") return textFrom(decodeQuotedPrintable(value), charset);
  return textFrom(bytesOf(value), charset);
}

function parseHeaders(rawHeaders) {
  const unfolded = rawHeaders.replace(/\r?\n[ \t]+/g, " ");
  const headers = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (!headers[key]) headers[key] = val;
  }
  return headers;
}

export function parseRawEmail(raw, fallbackId = "") {
  const split = raw.search(/\r?\n\r?\n/);
  if (split < 0) return { id: fallbackId, from: "", subject: "", text: raw, html: "" };
  const headers = parseHeaders(raw.slice(0, split));
  const body = raw.slice(split).replace(/^\r?\n\r?\n/, "");
  const ct = headers["content-type"] || "text/plain";
  const boundaryMatch = ct.match(/boundary\s*=\s*"?([^";\r\n]+)"?/i);

  let text = "";
  let html = "";

  function collectPart(partRaw) {
    const pSplit = partRaw.search(/\r?\n\r?\n/);
    if (pSplit < 0) return;
    const pHeaders = parseHeaders(partRaw.slice(0, pSplit));
    const pBody = partRaw.slice(pSplit).replace(/^\r?\n\r?\n/, "");
    const rawCt = pHeaders["content-type"] || "text/plain";
    const pCt = rawCt.toLowerCase();
    // Boundaries are case-sensitive ("----=_Part_1"), so they come from the original header.
    const nestedBoundary = rawCt.match(/boundary\s*=\s*"?([^";\r\n]+)"?/i);
    if (nestedBoundary) {
      for (const sub of pBody.split("--" + nestedBoundary[1])) {
        if (!sub.trim() || sub.trim() === "--") continue;
        collectPart(sub.replace(/^\r?\n/, ""));
      }
      return;
    }
    const decoded = decodeBody(pBody, pHeaders["content-transfer-encoding"], pHeaders["content-type"]);
    if (pCt.includes("text/html")) html += (html ? "\n" : "") + decoded;
    else if (pCt.includes("text/plain")) text += (text ? "\n" : "") + decoded;
  }

  if (boundaryMatch) {
    for (const part of body.split("--" + boundaryMatch[1])) {
      if (!part.trim() || part.trim() === "--") continue;
      collectPart(part.replace(/^\r?\n/, ""));
    }
  } else {
    const decoded = decodeBody(body, headers["content-transfer-encoding"], ct);
    if (ct.toLowerCase().includes("text/html")) html = decoded;
    else text = decoded;
  }

  return {
    id: headers["message-id"] || fallbackId,
    from: headers.from || "",
    subject: headers.subject || "",
    text,
    html,
  };
}

function imapQuote(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function createImapClient(socket) {
  let buffer = Buffer.alloc(0);
  let seq = 0;
  let pending = null;

  function tryResolve() {
    if (!pending) return;
    const str = buffer.toString("latin1");
    const tagRe = new RegExp(`(?:^|\\r\\n)${pending.tag} (OK|NO|BAD)[^\\r\\n]*\\r\\n`);
    const match = str.match(tagRe);
    if (!match) return;
    const endIdx = match.index + match[0].length;
    const chunk = str.slice(0, endIdx);
    buffer = buffer.subarray(endIdx);
    const { resolve, reject } = pending;
    pending = null;
    if (match[1] === "OK") resolve(chunk);
    else reject(new Error(`IMAP error: ${match[0].trim()}`));
  }

  socket.on("data", (data) => {
    buffer = Buffer.concat([buffer, data]);
    tryResolve();
  });
  socket.on("error", (err) => {
    if (pending) {
      const { reject } = pending;
      pending = null;
      reject(err);
    }
  });

  function waitGreeting() {
    return new Promise((resolve, reject) => {
      const check = () => {
        const str = buffer.toString("latin1");
        const idx = str.indexOf("\r\n");
        if (idx >= 0) {
          const line = str.slice(0, idx);
          buffer = buffer.subarray(idx + 2);
          resolve(line);
          return;
        }
        setTimeout(check, 20);
      };
      socket.once("error", reject);
      check();
    });
  }

  function cmd(command) {
    return new Promise((resolve, reject) => {
      const tag = `A${String(++seq).padStart(3, "0")}`;
      pending = { tag, resolve, reject };
      socket.write(`${tag} ${command}\r\n`);
      tryResolve();
    });
  }

  return { waitGreeting, cmd };
}

function extractLiteralMessages(fetchResponse) {
  const messages = [];
  const regex = /\* \d+ FETCH \([^)]*UID (\d+)[^)]*BODY\[\] \{(\d+)\}\r\n/gi;
  let match;
  while ((match = regex.exec(fetchResponse)) !== null) {
    const uid = match[1];
    const len = Number(match[2]);
    const start = match.index + match[0].length;
    const raw = fetchResponse.slice(start, start + len);
    messages.push({ uid, raw });
    regex.lastIndex = start + len;
  }
  return messages;
}

export async function pollImapAlerts(db, companies, env = {}) {
  if (!env.IMAP_HOST || !env.IMAP_USER || !env.IMAP_PASS) {
    return { skipped: true, reason: "IMAP credentials not configured." };
  }
  const port = Number(env.IMAP_PORT || 993);
  const mailbox = env.IMAP_MAILBOX || "INBOX";
  const socket = tls.connect({
    host: env.IMAP_HOST,
    port,
    servername: env.IMAP_HOST,
    timeout: 15000,
  });

  try {
    await new Promise((resolve, reject) => {
      socket.once("secureConnect", resolve);
      socket.once("error", reject);
      socket.once("timeout", () => reject(new Error("IMAP connection timed out.")));
    });
    const client = createImapClient(socket);
    await client.waitGreeting();
    await client.cmd(`LOGIN ${imapQuote(env.IMAP_USER)} ${imapQuote(env.IMAP_PASS)}`);
    await client.cmd(`SELECT ${imapQuote(mailbox)}`);
    const searchRes = await client.cmd("UID SEARCH UNSEEN");
    const uidLine = searchRes.split(/\r?\n/).find((l) => l.startsWith("* SEARCH")) || "";
    const uids = uidLine.replace(/^\* SEARCH\s*/, "").trim().split(/\s+/).filter((u) => /^\d+$/.test(u)).slice(-25);
    if (!uids.length) {
      await client.cmd("LOGOUT").catch(() => {});
      return { skipped: false, messages: 0, leads: 0, collected: 0 };
    }
    const fetchRes = await client.cmd(`UID FETCH ${uids.join(",")} (UID BODY.PEEK[])`);
    const rawMessages = extractLiteralMessages(fetchRes);
    const parsed = rawMessages.map(({ uid, raw }) => parseRawEmail(raw, `imap:${uid}`));
    const { leads, ignoredMessages } = extractJobAlerts(parsed);
    let collected = 0, excluded = 0, held = 0;
    for (let i = 0; i < leads.length; i += 100) {
      const batch = leads.slice(i, i + 100);
      const res = await collectLeads(db, companies, batch);
      collected += res.counts.collected;
      excluded += res.counts.excluded;
      held += res.counts.held;
    }
    await client.cmd(`UID STORE ${uids.join(",")} +FLAGS.SILENT (\\Seen)`).catch(() => {});
    await client.cmd("LOGOUT").catch(() => {});
    return { skipped: false, messages: parsed.length, ignoredMessages, leads: leads.length, collected, excluded, held };
  } finally {
    socket.destroy();
  }
}
