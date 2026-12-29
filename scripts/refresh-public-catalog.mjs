import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const root = process.cwd();
const sitePath = resolve(root, "data", "site.json");
const artworkDir = resolve(root, "uploads", "artwork");
const profileDir = resolve(root, "uploads", "profile");
const SPOTIFY_ARTIST_ID = "0tfIWxavvXcfUdGi7R3Tsf";
const APPLE_ARTIST_ID = "6826569976";
const YOUTUBE_CHANNEL_ID = "UCZ-WkNb3NmtDTOxSxVAL7wA";
const SPOTIFY_ID = /^[A-Za-z0-9]{16,32}$/;
const ARTWORK_HOSTS = [".scdn.co", ".spotifycdn.com", ".mzstatic.com"];
const ARTIST_HOSTS = [...ARTWORK_HOSTS, ".googleusercontent.com", ".ggpht.com", ".ytimg.com"];

if (!existsSync(sitePath)) {
  throw new Error("data/site.json is missing.");
}

mkdirSync(artworkDir, { recursive: true });
mkdirSync(profileDir, { recursive: true });

const headers = { "User-Agent": "Mozilla/5.0", "Accept-Language": "en-US,en;q=0.9" };

const slug = (value) =>
  String(value || "")
    .toLowerCase()
    .replaceAll("'", "")
    .replaceAll("'", "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "release";

const cleanTitle = (name) =>
  String(name || "")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/^Listen to\s+/i, "")
    .replace(/\s+-\s+(Single|EP|Album)\s+by\s+RAHL\s+\|\s+Spotify$/i, "")
    .replace(/\s+-\s+(Single|EP|Album)$/i, "")
    .trim();

const releaseType = (title, trackCount) => {
  const lowered = String(title || "").toLowerCase();
  if (lowered.includes("unplugged") || lowered.includes("acoustic")) return "unplugged";
  if (trackCount >= 7) return "album";
  if (trackCount > 1) return "ep";
  return "single";
};

const durationFromMs = (ms) => {
  if (!ms) return "";
  const seconds = Math.floor(Number(ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

const hostAllowed = (url, suffixes) => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return suffixes.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix));
  } catch {
    return false;
  }
};

async function fetchText(url) {
  const response = await fetch(url, { headers, redirect: "follow" });
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return response.text();
}

async function fetchJson(url) {
  const response = await fetch(url, { headers, redirect: "follow" });
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return response.json();
}

function embedEntity(pageHtml) {
  const scripts = [...pageHtml.matchAll(/<script[^>]*>(.*?)<\/script>/gs)];
  for (const match of scripts) {
    if (!match[1].includes("entity")) continue;
    try {
      const entity = JSON.parse(match[1])?.props?.pageProps?.state?.data?.entity;
      if (entity && typeof entity === "object") return entity;
    } catch {
      continue;
    }
  }
  return {};
}

function albumIdsFromHtml(pageHtml) {
  return [...new Set([...pageHtml.matchAll(/\/album\/([A-Za-z0-9]+)/g)].map((item) => item[1]).filter((id) => SPOTIFY_ID.test(id)))];
}

function largestEmbedImage(entity) {
  const images = [...(entity?.visualIdentity?.image || [])].sort((a, b) => (b.maxWidth || 0) - (a.maxWidth || 0));
  return images.find((item) => hostAllowed(item.url || "", ARTWORK_HOSTS))?.url || "";
}

function ogImage(pageHtml) {
  const match = pageHtml.match(/property="og:image" content="([^"]+)"/);
  return match ? match[1].replaceAll("&amp;", "&") : "";
}

function releaseDateFromHtml(pageHtml) {
  for (const pattern of [/(?:property|name)="music:release_date" content="([^"]+)"/, /"datePublished":"([^"]+)"/]) {
    const match = pageHtml.match(pattern);
    if (match) return match[1].slice(0, 10);
  }
  return "";
}

async function downloadImage(url, destination, hosts) {
  if (!url || !hostAllowed(url, hosts)) return existsSync(destination);
  const response = await fetch(url, { headers, redirect: "follow" });
  if (!response.ok) return existsSync(destination);
  const finalUrl = response.url || url;
  if (!hostAllowed(finalUrl, hosts)) return existsSync(destination);
  const bytes = Buffer.from(await response.arrayBuffer());
  const jpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (!jpeg && !png) return existsSync(destination);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, bytes);
  return true;
}

async function readSpotifyAlbum(albumId) {
  const embedHtml = await fetchText(`https://open.spotify.com/embed/album/${albumId}`);
  const entity = embedEntity(embedHtml);
  const page = await fetchText(`https://open.spotify.com/album/${albumId}`);
  const title = cleanTitle(entity.name || entity.title || "");
  if (!title) return null;
  if (!page.includes(SPOTIFY_ARTIST_ID) && entity.subtitle !== "RAHL") return null;
  if (entity.isPreRelease || entity.isPlayable === false) return null;
  const tracks = (entity.trackList || []).map((track, index) => {
    const trackId = String(track.uri || "").startsWith("spotify:track:") ? String(track.uri).split(":").pop() : "";
    return {
      title: track.title || "",
      duration: durationFromMs(track.duration),
      track_number: index + 1,
      spotify_track_url: trackId ? `https://open.spotify.com/track/${trackId}` : "",
    };
  });
  const artworkRemote = largestEmbedImage(entity) || ogImage(page);
  const artworkFile = resolve(artworkDir, `${slug(title)}.jpg`);
  if (artworkRemote) await downloadImage(artworkRemote, artworkFile, ARTWORK_HOSTS);
  return {
    id: slug(title),
    title,
    artist: "RAHL",
    release_type: releaseType(title, tracks.length || 1),
    release_date: releaseDateFromHtml(page),
    track_count: tracks.length || 1,
    duration: tracks[0]?.duration || "",
    artwork: existsSync(artworkFile) ? `/uploads/artwork/${slug(title)}.jpg` : artworkRemote,
    featured: true,
    visible: true,
    platforms: {
      spotify: `https://open.spotify.com/album/${albumId}`,
      apple_music: "",
      youtube: "",
      youtube_music: "",
      other: [],
    },
    spotify_album_id: albumId,
    spotify_track_url: tracks[0]?.spotify_track_url || "",
    tracks,
    live: true,
    source: "spotify_public",
  };
}

async function discoverAlbumIds(site) {
  const found = [];
  const seen = new Set();
  const add = (ids) => {
    for (const id of ids) {
      if (!seen.has(id)) {
        seen.add(id);
        found.push(id);
      }
    }
  };
  for (const pageUrl of [
    `https://open.spotify.com/artist/${SPOTIFY_ARTIST_ID}`,
    `https://open.spotify.com/artist/${SPOTIFY_ARTIST_ID}/discography/all`,
    `https://open.spotify.com/artist/${SPOTIFY_ARTIST_ID}/discography/single`,
  ]) {
    try {
      add(albumIdsFromHtml(await fetchText(pageUrl)));
    } catch (error) {
      console.warn(String(error));
    }
  }
  try {
    const artistEmbed = embedEntity(await fetchText(`https://open.spotify.com/embed/artist/${SPOTIFY_ARTIST_ID}`));
    for (const track of artistEmbed.trackList || []) {
      const trackId = String(track.uri || "").startsWith("spotify:track:") ? String(track.uri).split(":").pop() : "";
      if (!SPOTIFY_ID.test(trackId)) continue;
      try {
        add(albumIdsFromHtml(await fetchText(`https://open.spotify.com/track/${trackId}`)));
      } catch (error) {
        console.warn(String(error));
      }
    }
  } catch (error) {
    console.warn(String(error));
  }
  for (const release of site.catalog?.releases || []) {
    const match = String(release.platforms?.spotify || "").match(/\/album\/([A-Za-z0-9]+)/);
    if (match) add([match[1]]);
    if (release.spotify_album_id) add([release.spotify_album_id]);
  }
  return found;
}

async function appleReleases() {
  const payload = await fetchJson(`https://itunes.apple.com/lookup?id=${APPLE_ARTIST_ID}&entity=album&limit=200`);
  return (payload.results || [])
    .filter((item) => item.wrapperType === "collection" && (String(item.artistId) === APPLE_ARTIST_ID || item.artistName === "RAHL"))
    .map((item) => ({
      title: cleanTitle(item.collectionName || ""),
      apple_music: String(item.collectionViewUrl || "").split("&uo=")[0].split("?uo=")[0],
      genre: item.primaryGenreName || "",
      credits: item.copyright || "",
      release_date: String(item.releaseDate || "").slice(0, 10),
    }));
}

async function youtubeVideos() {
  const xml = await fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${YOUTUBE_CHANNEL_ID}`);
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)];
  return entries.map((entry, index) => {
    const block = entry[1];
    const videoId = (block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/) || [])[1] || "";
    const title = (block.match(/<title>([^<]+)<\/title>/) || [])[1] || "";
    const published = ((block.match(/<published>([^<]+)<\/published>/) || [])[1] || "").slice(0, 10);
    const lowered = title.toLowerCase();
    return {
      id: `video-${videoId}`,
      title,
      youtube_url: `https://www.youtube.com/watch?v=${videoId}`,
      youtube_id: videoId,
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      video_type: lowered.includes("visualizer") ? "visualizer" : lowered.includes("lyric") ? "lyric" : "official",
      release_date: published,
      featured: index < 5,
      visible: true,
      source: "youtube",
    };
  });
}

function attachYoutube(releases, videos) {
  for (const release of releases) {
    if (release.platforms?.youtube) continue;
    const titleKey = slug(release.title);
    const match = videos.find((video) => {
      const videoTitle = slug(video.title);
      if (!titleKey || !videoTitle.includes(titleKey.replace("-unplugged", ""))) return false;
      if (titleKey.includes("unplugged") && !videoTitle.includes("unplugged")) return false;
      return true;
    });
    if (match) release.platforms.youtube = match.youtube_url;
  }
}

async function artistPhotos() {
  const photos = [];
  try {
    const spotifyPage = await fetchText(`https://open.spotify.com/artist/${SPOTIFY_ARTIST_ID}`);
    const destination = resolve(profileDir, "spotify-artist.jpg");
    if (await downloadImage(ogImage(spotifyPage), destination, ARTIST_HOSTS)) {
      photos.push({
        id: "photo-spotify-artist",
        album_id: "album-portraits",
        src: "/uploads/profile/spotify-artist.jpg",
        caption: "RAHL — official Spotify artist photo",
        category: "Portrait",
        featured: true,
        alt: "Official RAHL artist photo from Spotify",
        source: "spotify",
      });
    }
  } catch (error) {
    console.warn(String(error));
  }
  try {
    const youtubePage = await fetchText("https://www.youtube.com/@rahl-music");
    const avatar = resolve(profileDir, "youtube-avatar.jpg");
    if (await downloadImage(ogImage(youtubePage), avatar, ARTIST_HOSTS)) {
      photos.push({
        id: "photo-youtube-avatar",
        album_id: "album-portraits",
        src: "/uploads/profile/youtube-avatar.jpg",
        caption: "RAHL — official YouTube artist photo",
        category: "Portrait",
        featured: true,
        alt: "Official RAHL artist photo from YouTube",
        source: "youtube",
      });
    }
    const bannerUrls = [...youtubePage.matchAll(/https:\/\/yt3\.(?:googleusercontent|ggpht)\.com\/[^"'\s]+=w(\d+)[^"'\s]*/g)];
    if (bannerUrls.length) {
      const widest = bannerUrls.reduce((best, item) => (Number(item[1]) > Number(best[1]) ? item : best));
      const banner = resolve(profileDir, "youtube-banner.jpg");
      if (await downloadImage(widest[0].replaceAll("&amp;", "&"), banner, ARTIST_HOSTS)) {
        photos.push({
          id: "photo-youtube-banner",
          album_id: "album-portraits",
          src: "/uploads/profile/youtube-banner.jpg",
          caption: "RAHL — official YouTube channel artwork",
          category: "Press",
          featured: true,
          alt: "Official RAHL YouTube channel artwork",
          source: "youtube",
        });
      }
    }
  } catch (error) {
    console.warn(String(error));
  }
  return photos;
}

function syncGallery(site, releases, portraits) {
  const gallery = site.gallery || { categories: [], albums: [], photos: [] };
  gallery.categories = [...new Set([...(gallery.categories || []), "Portrait", "Artwork", "Studio", "Press"])];
  gallery.albums = gallery.albums || [];
  if (!gallery.albums.some((item) => item.id === "album-artwork")) {
    gallery.albums.push({
      id: "album-artwork",
      title: "Release Artwork",
      description: "Official cover artwork from verified RAHL releases.",
      category: "Artwork",
      order: 1,
    });
  }
  if (!gallery.albums.some((item) => item.id === "album-portraits")) {
    gallery.albums.push({
      id: "album-portraits",
      title: "Artist Photographs",
      description: "Official RAHL artist photos from Spotify and YouTube.",
      category: "Portrait",
      order: 2,
    });
  }
  const photos = [...(gallery.photos || [])];
  const known = new Set(photos.map((item) => item.src));
  const incoming = [
    ...portraits,
    ...releases
      .filter((item) => String(item.artwork || "").startsWith("/uploads/artwork/"))
      .map((item) => ({
        id: `photo-${item.id}`,
        album_id: "album-artwork",
        src: item.artwork,
        caption: `${item.title} — official release artwork`,
        category: "Artwork",
        featured: true,
        alt: `${item.title} official release artwork by RAHL`,
        source: "spotify",
      })),
  ];
  const added = incoming.filter((item) => !known.has(item.src));
  gallery.photos = [...added, ...photos].map((item, index) => ({ ...item, order: index + 1 }));
  site.gallery = gallery;
  const portrait = portraits.find((item) => item.category === "Portrait");
  if (portrait && site.artist) site.artist.profile_image = portrait.src;
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function updateHtml(filePath, site) {
  if (!existsSync(filePath)) return;
  const releases = (site.catalog?.releases || [])
    .map((item) => `<li>${escapeHtml(item.title)}${item.release_date ? ` — ${escapeHtml(item.release_date)}` : ""}</li>`)
    .join("");
  const latestArtwork = site.catalog?.latest_release?.artwork || site.settings?.og_image || "";
  const ogImageUrl = latestArtwork.startsWith("https://")
    ? latestArtwork
    : `https://rahl-music.github.io${latestArtwork.startsWith("/") ? latestArtwork : `/${latestArtwork}`}`;
  let html = readFileSync(filePath, "utf8");
  html = html.replace(/<noscript>[\s\S]*?<\/noscript>/, (block) => block.replace(/<ul>[\s\S]*?<\/ul>/, `<ul>${releases}</ul>`));
  if (latestArtwork) {
    html = html
      .replace(/<meta property="og:image" content="[^"]*" \/>/, `<meta property="og:image" content="${ogImageUrl}" />`)
      .replace(/<meta name="twitter:image" content="[^"]*" \/>/, `<meta name="twitter:image" content="${ogImageUrl}" />`);
  }
  writeFileSync(filePath, html);
}

const site = JSON.parse(readFileSync(sitePath, "utf8"));
const previous = new Map((site.catalog?.releases || []).map((item) => [slug(item.title), item]));
// Releases hidden in the admin are left out of site.json, so their album IDs travel separately.
const hiddenAlbumIds = Array.isArray(site.catalog?.hidden_album_ids) ? site.catalog.hidden_album_ids : [];
const albumIds = [...(await discoverAlbumIds(site))].filter((id) => !hiddenAlbumIds.includes(id));
const releases = [];
for (const albumId of albumIds) {
  try {
    const release = await readSpotifyAlbum(albumId);
    if (!release) continue;
    const overlay = previous.get(slug(release.title));
    if (overlay) {
      release.description = overlay.description || "";
      release.lyrics = overlay.lyrics || "";
      release.credits = overlay.credits || release.credits || "";
      release.genre = overlay.genre || release.genre || "";
      release.moods = Array.isArray(overlay.moods) ? overlay.moods : [];
      release.language = overlay.language || "";
      release.visible = overlay.visible !== false;
      release.featured = overlay.featured !== false;
      if (overlay.platforms?.youtube) release.platforms.youtube = overlay.platforms.youtube;
      if (overlay.platforms?.apple_music) release.platforms.apple_music = overlay.platforms.apple_music;
    }
    releases.push(release);
  } catch (error) {
    console.warn(`Album ${albumId}: ${error}`);
  }
}

if (!releases.length) {
  throw new Error("Spotify catalogue refresh returned no releases.");
}

try {
  const apple = await appleReleases();
  for (const release of releases) {
    const match = apple.find((item) => slug(item.title) === slug(release.title));
    if (!match) continue;
    release.platforms.apple_music = match.apple_music || release.platforms.apple_music;
    release.genre = release.genre || match.genre;
    release.credits = release.credits || match.credits;
    if (!release.release_date) release.release_date = match.release_date;
  }
} catch (error) {
  console.warn(String(error));
}

let videos = site.catalog?.videos || [];
try {
  videos = await youtubeVideos();
} catch (error) {
  console.warn(String(error));
}
attachYoutube(releases, videos);
releases.sort((a, b) => String(b.release_date || "").localeCompare(String(a.release_date || "")));
const visible = releases.filter((item) => item.visible !== false);
site.catalog = {
  synced_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  sources: {
    spotify: { ok: true, mode: "public_catalogue", count: releases.length },
    youtube: { ok: true, count: videos.length },
  },
  releases: visible,
  hidden_album_ids: hiddenAlbumIds,
  videos: videos.filter((item) => item.visible !== false),
  latest_release: visible[0] || null,
};
if (visible[0]?.artwork) site.settings.og_image = visible[0].artwork;
syncGallery(site, visible, await artistPhotos());
writeFileSync(sitePath, JSON.stringify(site, null, 2));
writeFileSync(
  resolve(root, "data", "version.json"),
  JSON.stringify(
    {
      published_at: site.catalog.synced_at,
      synced_at: site.catalog.synced_at,
      latest_release: visible[0]?.title || null,
    },
    null,
    2
  )
);

for (const file of ["index.html", "404.html", "music/index.html", "listen/index.html", "videos/index.html", "about/index.html", "gallery/index.html", "contact/index.html"]) {
  updateHtml(resolve(root, file), site);
}

console.log(`Updated published catalogue with ${visible.length} Spotify releases. Latest: ${visible[0]?.title || "none"}`);
