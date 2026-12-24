```javascript
import https from "node:https";

const VIDEO_EXTENSIONS = new Set([
  ".ts",
  ".mp4",
  ".mkv",
  ".webm",
  ".mov",
  ".m4v",
  ".avi",
  ".flv",
  ".m3u8",
]);

const PER_PAGE = 100;
const MAX_PAGES = 20;
const REQUEST_TIMEOUT_MS = 7000;
const TOTAL_TIME_BUDGET_MS = 8500;

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(data));
}

function isVideoAsset(asset) {
  if (!asset || typeof asset.name !== "string") return false;
  const lower = asset.name.toLowerCase();
  for (const ext of VIDEO_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return (
    typeof asset.content_type === "string" &&
    asset.content_type.toLowerCase().startsWith("video/")
  );
}

function getRepoInfo() {
  // Automatically uses the repo connected to Vercel, falling back to this repo.
  const owner = process.env.VERCEL_GIT_REPO_OWNER || "Bloxyplay";
  const repo = process.env.VERCEL_GIT_REPO_SLUG || "Juchetv-newspaper";
  return { owner, repo };
}

function buildHeaders() {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "juchetv-newspaper-vercel-api",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

function httpsGetJson(url, headers, timeoutMs = REQUEST_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const err = new Error(
            `GitHub API error (${res.statusCode}): ${body.slice(0, 300) || res.statusMessage}`
          );
          err.status = res.statusCode;
          err.rateLimitRemaining = res.headers["x-ratelimit-remaining"];
          return reject(err);
        }
        try {
          resolve({
            data: JSON.parse(body),
            headers: res.headers,
          });
        } catch (parseErr) {
          reject(new Error(`Failed to parse GitHub API JSON: ${parseErr.message}`));
        }
      });
    });

    req.on("error", reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`GitHub API request timed out after ${timeoutMs}ms`));
    });
  });
}

async function fetchAllReleases(owner, repo) {
  const headers = buildHeaders();
  const releases = [];
  const startTime = Date.now();
  let truncated = false;

  for (let page = 1; page <= MAX_PAGES; page++) {
    if (Date.now() - startTime > TOTAL_TIME_BUDGET_MS) {
      truncated = true;
      break;
    }

    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=${PER_PAGE}&page=${page}`;
    const { data: batch } = await httpsGetJson(url, headers);

    if (!Array.isArray(batch) || batch.length === 0) break;

    releases.push(...batch);
    if (batch.length < PER_PAGE) break;

    if (page === MAX_PAGES) {
      truncated = true;
    }
  }

  return { releases, truncated };
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  const method = req?.method || "GET";

  if (method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }

  if (method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return sendJson(res, 405, { error: "Method not allowed. Use GET." });
  }

  const { owner, repo } = getRepoInfo();

  try {
    const { releases, truncated } = await fetchAllReleases(owner, repo);
    const videos = [];

    for (const release of releases) {
      if (!release || release.draft) continue;

      const assets = Array.isArray(release.assets) ? release.assets : [];
      const videoAssets = assets.filter(isVideoAsset);

      for (const asset of videoAssets) {
        videos.push({
          name: release.name || asset.name || release.tag_name,
          fileName: asset.name,
          description: release.body ? release.body.trim() : "",
          creator: release.author ? release.author.login : "Unknown",
          creatorType: release.author ? release.author.type : null,
          videoUrl: asset.browser_download_url,
          tag: release.tag_name,
          sizeBytes: asset.size ?? null,
          publishedAt: release.published_at || release.created_at || null,
          releaseUrl: release.html_url || null,
        });
      }
    }

    // Cache on Vercel Edge for 5 minutes to avoid hitting GitHub rate limits.
    res.setHeader(
      "Cache-Control",
      "s-maxage=300, stale-while-revalidate=600"
    );

    return sendJson(res, 200, {
      repository: `${owner}/${repo}`,
      releasesUrl: `https://github.com/${owner}/${repo}/releases`,
      totalVideos: videos.length,
      truncated,
      videos,
    });
  } catch (err) {
    const status =
      err.status === 403 && err.rateLimitRemaining === "0" ? 429 : 502;
    return sendJson(res, status, {
      error:
        status === 429
          ? "GitHub API rate limit exceeded. Add a GITHUB_TOKEN environment variable in Vercel to raise the limit."
          : "Failed to fetch releases from GitHub.",
      details: err?.message || String(err),
    });
  }
}
```
