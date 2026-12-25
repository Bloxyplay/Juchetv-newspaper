import { Readable } from "node:stream";

// Vercel function: put this file at api/recodings.js
// Endpoint: https://YOUR-PROJECT.vercel.app/api/recordings

const REPO = "Bloxyplay/Juchetv-newspaper";
const VIDEO = /\.(ts|mp4|mkv|webm|mov|m4v|flv)$/i;

const BASE = `https://github.com/${REPO}/releases/download/`;
const TYPES = { ts: "video/mp2t", mp4: "video/mp4", webm: "video/webm" };

// ?play=<video_url>&start=<byte> streams one release file so the page can play it
async function stream(req, res, url) {
  const start = Math.max(0, Number(url.searchParams.get("start")) || 0);
  let target = "";
  try { target = new URL(url.searchParams.get("play")).href; } catch {}
  if (!target.startsWith(BASE)) return res.status(400).json({ error: "Not a recording" });

  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
  const from = start + (range ? Number(range[1]) : 0);
  const to = range && range[2] ? start + Number(range[2]) : "";
  const abort = new AbortController();
  res.on("close", () => abort.abort());

  try {
    const up = await fetch(target, {
      headers: from || to ? { Range: `bytes=${from}-${to}` } : {},
      signal: abort.signal,
    });
    if (!up.ok) return res.status(up.status).end();

    const out = {
      "Content-Type": TYPES[target.split(".").pop().toLowerCase()] || "application/octet-stream",
      "Content-Length": up.headers.get("content-length"),
      "Accept-Ranges": "bytes",
      "Access-Control-Expose-Headers": "Content-Length, Content-Range",
    };
    const cr = /bytes (\d+)-(\d+)\/(\d+)/.exec(up.headers.get("content-range") || "");
    if (range && cr) out["Content-Range"] = `bytes ${cr[1] - start}-${cr[2] - start}/${cr[3] - start}`;
    res.writeHead(range && cr ? 206 : 200, out);
    Readable.fromWeb(up.body).on("error", () => res.destroy()).pipe(res);
  } catch {
    if (!res.headersSent) res.status(502).end();
  }
}

const botName = (login) =>
  login === "github-actions[bot]" ? "Juche TV Recorder" : login || "unknown";

// Only these workflow files (in .github/workflows) appear in ?progress
const WORKFLOWS = ["record-m3u8.yml", "render-highlight (1).yml"];

// ?progress shows the latest runs of those workflows and how far along they are
async function progress(res, headers) {
  const get = async (path) => {
    const r = await fetch(`https://api.github.com/repos/${REPO}/actions/${path}`, { headers });
    if (!r.ok) throw new Error(`GitHub returned ${r.status}`);
    return r.json();
  };
  try {
    const lists = await Promise.all(WORKFLOWS.map((file) =>
      get(`workflows/${encodeURIComponent(file)}/runs?per_page=10`)
    ));
    const workflow_runs = lists
      .flatMap((list) => list.workflow_runs)
      .sort((a, b) => b.run_started_at.localeCompare(a.run_started_at));
    const runs = await Promise.all(workflow_runs.map(async (run) => {
      const done = run.status === "completed";
      const info = {
        workflow: run.name,
        workflow_file: run.path,
        title: run.display_title,
        status: run.status,
        result: run.conclusion,
        percent: done ? 100 : 0,
        current_step: null,
        started_at: run.run_started_at,
        running_seconds: done ? null : Math.max(0, Math.round((Date.now() - Date.parse(run.run_started_at)) / 1000)),
        url: run.html_url,
      };
      if (done) return info;

      const { jobs } = await get(`runs/${run.id}/jobs?per_page=100`);
      const steps = jobs.flatMap((job) => job.steps || []);
      const finished = steps.filter((s) => s.status === "completed").length;
      info.percent = steps.length ? Math.round((finished / steps.length) * 100) : 0;
      info.current_step = steps.find((s) => s.status === "in_progress")?.name || null;
      info.jobs = jobs.map((job) => ({
        name: job.name,
        status: job.status,
        steps: (job.steps || []).map((s) => ({ name: s.name, status: s.status, result: s.conclusion })),
      }));
      return info;
    }));

    // Cache longer without a token: GitHub then allows only 60 requests an hour
    res.setHeader("Cache-Control", `s-maxage=${process.env.GITHUB_TOKEN ? 15 : 180}`);
    return res.status(200).json({ running: runs.filter((r) => r.status !== "completed").length, runs });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Headers", "Range");
    return res.status(204).end();
  }
  const url = new URL(req.url, "http://localhost");
  if (url.searchParams.has("play")) return stream(req, res, url);

  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "juchetv-recordings",
  };
  // Optional: raises GitHub's rate limit. Required if the repo is private.
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  if (url.searchParams.has("progress")) return progress(res, headers);

  try {
    const videos = [];

    for (let page = 1; page <= 100; page++) {
      const r = await fetch(
        `https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`,
        { headers }
      );
      if (!r.ok) {
        return res.status(502).json({ error: `GitHub returned ${r.status}` });
      }
      const releases = await r.json();

      for (const release of releases) {
        if (release.draft) continue;
        for (const asset of release.assets) {
          if (!VIDEO.test(asset.name)) continue;
          videos.push({
            name: release.name || release.tag_name,
            file: asset.name,
            description: release.body || "",
            added_by: botName(asset.uploader?.login || release.author?.login),
            is_bot: (asset.uploader || release.author)?.type === "Bot",
            added_at: asset.created_at,
            size_bytes: asset.size,
            video_url: asset.browser_download_url,
            release_url: release.html_url,
          });
        }
      }

      if (releases.length < 100) break;
    }

    videos.sort((a, b) => b.added_at.localeCompare(a.added_at));

    // Cache on Vercel for 5 minutes to avoid hitting GitHub's limit
    res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
    return res.status(200).json({ total: videos.length, videos });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
