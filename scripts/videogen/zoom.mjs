#!/usr/bin/env node
// Zoom for a call, through a Server-to-Server OAuth app (no browser step).
//
//   node scripts/videogen/zoom.mjs schedule <NN> [--dry-run]
//     Creates the call's meeting from its markdown date and time, and writes
//     the join URL into the frontmatter as `joinLink`. Refuses when the call
//     already has a joinLink.
//
//   node scripts/videogen/zoom.mjs pull <NN> [--dry-run]
//     Downloads the call's cloud recording (the meeting id comes from
//     `joinLink`): the longest MP4 and its M4A to .cache/videogen/<id>/zoom/,
//     and the transcript to transcripts/<id>.vtt (never overwritten). Zoom
//     can split a call into several recordings; only the longest is taken.
//
// Credentials: ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID and ZOOM_CLIENT_SECRET in .env
// (gitignored). Scopes: meeting:write:meeting:admin,
// meeting:read:meeting:admin, cloud_recording:read:list_recording_files:admin.

import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
let cachedToken;
const API = "https://api.zoom.us/v2";

// The meeting template: topic ({NN} = call number), duration and settings.
// Recording is off by default but available; choose "Record to the Cloud" in
// the meeting so `pull` finds it. The waiting room means the host admits
// everyone.
const TEMPLATE = JSON.parse(
  readFileSync(join(ROOT, "scripts/videogen/zoom-meeting.json"), "utf8"),
);

// ── args ─────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const cmd = args[0];
const nnArg = args.find((a) => /^\d+$/.test(a));
const dryRun = args.includes("--dry-run");
if (!["schedule", "pull"].includes(cmd) || !nnArg) {
  console.error("usage: zoom.mjs schedule|pull <NN> [--dry-run]");
  process.exit(2);
}
const nn = parseInt(nnArg, 10);

// ── the call ─────────────────────────────────────────────────────────────────
const callFile = readdirSync(join(ROOT, "calls")).find((f) =>
  f.endsWith(`_${String(nn).padStart(3, "0")}.md`),
);
if (!callFile) die(`no calls/*_${String(nn).padStart(3, "0")}.md`);
const id = callFile.replace(/\.md$/, "");
const mdPath = join(ROOT, "calls", callFile);
const md = readFileSync(mdPath, "utf8");
const front = /^---\n([\s\S]*?)\n---/.exec(md)?.[1] ?? "";
const field = (k) =>
  new RegExp(`^${k}:\\s*"?([^"\\n]*)"?\\s*$`, "m").exec(front)?.[1]?.trim();

if (cmd === "schedule") await schedule();
else await pull();

// ── schedule ─────────────────────────────────────────────────────────────────
async function schedule() {
  if (field("joinLink"))
    die(`call ${nn} already has joinLink ${field("joinLink")}`);
  const date = field("date");
  const time = /^(\d{2})(\d{2}) UTC$/.exec(field("time") ?? "");
  if (!date || !time) die(`call ${nn}: need date and time ("HHMM UTC")`);
  const body = {
    topic: TEMPLATE.topic.replace("{NN}", String(nn)),
    type: 2,
    start_time: `${date}T${time[1]}:${time[2]}:00Z`,
    timezone: "UTC",
    duration: TEMPLATE.duration,
    default_password: TEMPLATE.default_password ?? false,
    settings: TEMPLATE.settings,
  };
  console.log(`call:    ${callFile} (${field("description") ?? ""})`);
  console.log(
    `meeting: ${body.topic}, ${body.start_time}, ${body.duration} min`,
  );
  console.log(`settings: ${JSON.stringify(TEMPLATE.settings)}`);
  if (dryRun) return console.log("\n--dry-run: nothing changed");

  const m = await api("POST", "/users/me/meetings", body);
  const url = `https://us06web.zoom.us/j/${m.id}`;
  console.log(`✓ created meeting ${m.id}`);
  // Same short form as earlier calls (no pwd= query: these meetings have no passcode).
  const joinLink = m.password ? m.join_url : url;
  const updated = md.replace(
    /^(location:.*\n)/m,
    (l) => `${l}joinLink: ${joinLink}\n`,
  );
  if (updated === md)
    die(`no location: line to put joinLink after; add ${joinLink} by hand`);
  writeFileSync(mdPath, updated);
  console.log(`✓ ${callFile}: joinLink: ${joinLink}`);
}

// ── pull ─────────────────────────────────────────────────────────────────────
async function pull() {
  const link = field("joinLink");
  const meetingId = /\/j\/(\d+)/.exec(link ?? "")?.[1];
  if (!meetingId) die(`call ${nn} has no joinLink with a meeting id`);
  const rec = await api("GET", `/meetings/${meetingId}/recordings`);
  const files = rec.recording_files ?? [];
  // The call's recording is the longest one; Zoom splits off short ones when
  // the recording stops and starts again.
  const span = (f) =>
    Date.parse(f.recording_end) - Date.parse(f.recording_start);
  const mp4 = files
    .filter((f) => f.file_type === "MP4")
    .sort((a, b) => span(b) - span(a) || b.file_size - a.file_size)[0];
  if (!mp4) die("no MP4 in the recording (not processed yet?)");
  const same = (f) => f.recording_start === mp4.recording_start;
  const m4a = files.find((f) => f.file_type === "M4A" && same(f));
  const vtt = files.find((f) => f.file_type === "TRANSCRIPT" && same(f));
  const chat = files.find((f) => f.file_type === "CHAT" && same(f));

  const dir = join(ROOT, ".cache/videogen", id, "zoom");
  const stamp = mp4.recording_start.replace(/[-:]/g, "").replace(/\.\d+/, "");
  const plan = [
    [mp4, join(dir, `recording-${stamp}.mp4`)],
    [m4a, join(dir, `audio-${stamp}.m4a`)],
    [chat, join(dir, `chat-${stamp}.txt`)],
    [vtt, join(ROOT, "transcripts", `${id}.vtt`)],
  ].filter(([f]) => f);
  console.log(
    `meeting ${meetingId}: ${files.length} files, taking the ${fmt(span(mp4) / 1000)} recording from ${mp4.recording_start}`,
  );
  for (const [f, out] of plan) {
    const skip = existsSync(out);
    console.log(
      `  ${f.file_type.padEnd(10)} ${(f.file_size / 1e6).toFixed(1).padStart(7)} MB → ${out.replace(ROOT + "/", "")}${skip ? "  (exists, kept)" : ""}`,
    );
  }
  if (!vtt)
    console.log(
      '  (no transcript: is "Create audio transcript" on in the Zoom settings?)',
    );
  if (dryRun) return console.log("\n--dry-run: nothing changed");

  mkdirSync(dir, { recursive: true });
  const token = await accessToken();
  for (const [f, out] of plan) {
    if (existsSync(out)) continue;
    const res = await fetch(f.download_url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok || !res.body)
      die(`download ${f.file_type}: HTTP ${res.status}`);
    await pipeline(
      Readable.fromWeb(res.body),
      createWriteStream(`${out}.part`),
    );
    renameSync(`${out}.part`, out);
    console.log(`✓ ${out.replace(ROOT + "/", "")}`);
  }
}

// ── zoom api ─────────────────────────────────────────────────────────────────
async function accessToken() {
  if (cachedToken) return cachedToken;
  const acct = readEnv("ZOOM_ACCOUNT_ID");
  const cid = readEnv("ZOOM_CLIENT_ID");
  const secret = readEnv("ZOOM_CLIENT_SECRET");
  if (!acct || !cid || !secret)
    die(
      "missing ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET in .env",
    );
  const res = await fetch(
    `https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(acct)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${cid}:${secret}`).toString("base64")}`,
      },
    },
  );
  const j = await res.json();
  if (!j.access_token) die(`zoom token: ${j.reason ?? j.error ?? res.status}`);
  return (cachedToken = j.access_token);
}

async function api(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await accessToken()}`,
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) die(`${method} ${path}: HTTP ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

function readEnv(key) {
  if (process.env[key]) return process.env[key];
  const file = join(ROOT, ".env");
  if (!existsSync(file)) return undefined;
  return new RegExp(`^${key}=(.*)$`, "m")
    .exec(readFileSync(file, "utf8"))?.[1]
    ?.trim();
}

function fmt(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}:${String(m).padStart(2, "0")}:${String(Math.round(s % 60)).padStart(2, "0")}`;
}

function die(msg) {
  console.error(`error: ${msg}`);
  process.exit(1);
}
