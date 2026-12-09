// YouTube search for the assistant: titles, lengths and links of the top results, plus a numbered sheet of their
// thumbnails so it can pick footage by eye. Nothing is downloaded until it calls import_from_link.
const r2 = (n: number) => Math.round(n * 100) / 100;
const fmtDur = (s: number) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "?");

type Result = Awaited<ReturnType<typeof window.cw.linkSearch>>[number];

// Things in a title or channel that usually mean bad footage for an edit, and things that usually mean good footage.
const BAD: [RegExp, string][] = [
  [/\b(reaction|reacts?|reacting)\b/i, "a reaction video (faces and talking over the footage)"],
  [/\b(review|explained|breakdown|theor(y|ies)|easter eggs?|recap|analysis|everything you missed)\b/i, "commentary, not clean footage"],
  [/\b(fan[- ]?made|concept|fake|what if|a\.?i\.?[- ]?(generated|made|trailer)?|sora|veo|kling|runway|midjourney|deepfake|unreal engine|ue5)\b/i, "fan-made or AI-generated, not the real film"],
  [/\b(parody|meme|funny|tiktok|#shorts|shorts)\b/i, "a meme or short, usually low quality"],
  [/\b(cam|camrip|leak(ed)?|bootleg|recorded in theat(er|re))\b/i, "filmed off a screen or leaked"],
  [/\b(lego|minecraft|roblox|fortnite|gameplay|cosplay|toys?|animation|animated|cartoon|stop motion|drawing)\b/i, "not the live-action film"],
  [/(?<!for |4 )\b(amv|edit|edits|velocity|lyrics|status)\b/i, "someone else's edit (text, effects and cuts already baked in)"],
  [/\b(compilation|top ?\d+|ranked)\b/i, "a compilation with commentary or titles"],
];
const GOOD = /\b(4k|2160p?|uhd|8k|scene ?pack|scenepack|clips? for edits?|no watermark|clean|raw|hdr|imax|blu-?ray|1080p|60 ?fps|twixtor|official|trailer|scene)\b/i;
const OFFICIAL = /\b(marvel|disney|pixar|lucasfilm|warner|wb pictures|dc|sony pictures|universal|paramount|netflix|hbo|prime video|apple tv|lionsgate|a24|20th century|searchlight|movieclips|fandango|rotten tomatoes trailers|imax|focus features|neon|legendary)\b/i;

/** How good a search result is likely to be as footage for an edit; higher is better. */
export function rateResult(r: Result) {
  const flags: string[] = []; let score = 0;
  const text = `${r.title} ${r.channel}`;
  const pack = /scene ?pack|scenepack|clips? (for|4) edits?|free to use/i.test(r.title);
  for (const [re, why] of BAD) {
    const isEdit = why.startsWith("someone else's edit");
    if (isEdit && pack) continue; // "scene pack for edits" is clean footage
    if (re.test(isEdit ? r.title : text)) { flags.push(why); score -= 3; }
  }
  if (GOOD.test(r.title)) score += 1;
  if (OFFICIAL.test(r.channel)) { score += 2; flags.push("official studio channel"); }
  else if (r.quality?.verified) { score += 1; flags.push("verified channel (not necessarily the studio)"); }
  if (!OFFICIAL.test(r.channel) && /\b(movie clip|official clip|fight scene|full scene|deleted scene)\b/i.test(r.title)) { score -= 1; flags.push("says it's a film clip but isn't from the studio: check it's real (for an unreleased film it's likely fan-made or AI)"); }
  if (r.views && r.views < 2000) { score -= 1; flags.push("few views"); }
  if (r.duration && r.duration < 15) { score -= 1; flags.push("very short"); }
  const q = r.quality;
  let res = "?";
  if (q && q.p) {
    res = `${q.p >= 2160 ? "4K" : q.p >= 1440 ? "1440p" : q.p + "p"}${q.fps && q.fps > 31 ? Math.round(q.fps) : ""}`;
    score += q.p >= 2160 ? 3 : q.p >= 1440 ? 2 : q.p >= 1080 ? 1 : q.p >= 720 ? -1 : -4;
    if (q.p < 1080) flags.push(`only ${q.p}p`);
    if (q.mbps && q.p >= 1080 && q.mbps < 1.5) { score -= 2; flags.push(`low bitrate for its size (${q.mbps} Mbps)`); }
    if (q.hdrOnly) { score -= 1; flags.push("HDR only (colours may look washed out)"); }
    if (q.vertical) flags.push("vertical video");
    if (/\b(4k|2160)\b/i.test(r.title) && q.p < 2160) { score -= 2; flags.push(`says 4K but the best it has is ${q.p}p`); }
    if (/\btopaz|upscal/i.test(`${r.title} ${q.description || ""}`)) { score -= 1; flags.push("upscaled (sharper-looking but invented detail)"); }
  } else if (q === null) flags.push("quality unknown");
  return { score, res, flags };
}

export async function searchVideos(query: string, count = 8, thumbs = true, details = true) {
  const raw = await window.cw.linkSearch({ query, count, details });
  // best footage first
  const results = raw.map((r, i) => ({ r, i, rate: rateResult(r) })).sort((a, b) => b.rate.score - a.rate.score || a.i - b.i).map((x) => ({ ...x.r, rate: x.rate }));
  const list = results.map((r, i) => ({ n: i + 1, title: r.title, channel: r.channel, length: fmtDur(r.duration), seconds: r2(r.duration), views: r.views, url: r.url,
    ...(details ? { quality: r.rate.res, score: r.rate.score, ...(r.rate.flags.length ? { notes: r.rate.flags } : {}) } : {}) }));
  let image: string | undefined;
  if (thumbs && results.length) {
    const data = await window.cw.linkThumbs(results.map((r) => r.thumbnail));
    const cols = Math.min(4, results.length), tw = 320, th = 180, rows = Math.ceil(results.length / cols);
    const c = document.createElement("canvas"); c.width = cols * tw + (cols - 1) * 4; c.height = rows * th + (rows - 1) * 4;
    const g = c.getContext("2d")!; g.fillStyle = "#333"; g.fillRect(0, 0, c.width, c.height);
    let drawn = 0;
    for (let i = 0; i < results.length; i++) {
      const x = (i % cols) * (tw + 4), y = Math.floor(i / cols) * (th + 4);
      const b64 = data[i];
      if (b64) {
        try {
          const bin = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
          const bmp = await createImageBitmap(new Blob([bin], { type: "image/jpeg" }));
          g.drawImage(bmp, x, y, tw, th); bmp.close?.(); drawn++;
        } catch { /* leave the tile grey */ }
      }
      g.font = "bold 22px Helvetica, Arial"; g.fillStyle = "rgba(0,0,0,0.8)"; g.fillRect(x, y, 34, 28); g.fillStyle = "#ffe14a"; g.fillText(String(i + 1), x + 6, y + 21);
      const len = list[i].length; g.font = "bold 15px Helvetica, Arial"; const w = g.measureText(len).width + 10;
      g.fillStyle = "rgba(0,0,0,0.8)"; g.fillRect(x + tw - w, y + th - 22, w, 22); g.fillStyle = "#fff"; g.fillText(len, x + tw - w + 5, y + th - 6);
    }
    if (drawn) image = c.toDataURL("image/jpeg", 0.8).split(",")[1];
  }
  return { list, image };
}
