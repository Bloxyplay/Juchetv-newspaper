// Vercel function: put this file at api/recordings.js
// Endpoint: https://YOUR-PROJECT.vercel.app/api/recordings

const REPO = "Bloxyplay/Juchetv-newspaper";
const VIDEO = /\.(ts|mp4|mkv|webm|mov|m4v|flv)$/i;

const botName = (login) =>
  login === "github-actions[bot]" ? "Juche TV Recorder" : login || "unknown";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");

  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "juchetv-recordings",
  };
  // Optional: raises GitHub's rate limit. Required if the repo is private.
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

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
