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
const MAX_PAGES = 50;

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
  // Automatically uses the repo connected to Vercel, with fallback to this repo.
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

async function fetchAllReleases(owner, repo) {
  const headers = buildHeaders();
  const releases = [];

  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=${PER_PAGE}&page=${page}`;
    const response = await fetch(url, { headers });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      const error = new Error(
        `GitHub API error (${response.status}): ${errorText || response.statusText}`
      );
      error.status = response.status;
      error.rateLimitRemaining = response.headers.get("x-ratelimit-remaining");
      throw error;
    }

    const batch = await response.json();
    if (!Array.isArray(batch) || batch.length === 0) break;

    releases.push(...batch);
    if (batch.length < PER_PAGE) break;
  }

  return releases;
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return res.status(405).json({ error: "Method not allowed. Use GET." });
  }

  const { owner, repo } = getRepoInfo();

  try {
    const releases = await fetchAllReleases(owner, repo);
    const videos = [];

    for (const release of releases) {
      if (release.draft) continue;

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

    return res.status(200).json({
      repository: `${owner}/${repo}`,
      releasesUrl: `https://github.com/${owner}/${repo}/releases`,
      totalVideos: videos.length,
      videos,
    });
  } catch (err) {
    const status = err.status === 403 && err.rateLimitRemaining === "0" ? 429 : 502;
    return res.status(status).json({
      error:
        status === 429
          ? "GitHub API rate limit exceeded. Add a GITHUB_TOKEN environment variable in Vercel to raise the limit."
          : "Failed to fetch releases from GitHub.",
      details: err.message,
    });
  }
};
