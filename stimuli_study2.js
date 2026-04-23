// api/stimuli.js
import fs from "fs";
import path from "path";

/* ---------- deterministic RNG helpers ---------- */
function hashStringTo32bit(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h) ^ str.charCodeAt(i);
  }
  return h >>> 0;
}

function mulberry32(a) {
  return function () {
    let t = (a += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(arr, rng) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function sampleWithoutReplacement(arr, k, rng) {
  if (k > arr.length) {
    throw new Error(`Asked for ${k} items from pool of ${arr.length}`);
  }
  return seededShuffle(arr, rng).slice(0, k);
}

function pickOne(arr, rng) {
  return arr[Math.floor(rng() * arr.length)];
}

/* ---------- main handler ---------- */
export default function handler(req, res) {
  try {
    res.setHeader("Access-Control-Allow-Origin", "*");

    const seedStr = (req.query.seed || "demo").toString();
    const rng = mulberry32(hashStringTo32bit(seedStr));

    const dataPath = path.join(process.cwd(), "data", "stimuli.json");
    const rows = JSON.parse(fs.readFileSync(dataPath, "utf-8"));

    // Group by context and source only
    // by[context].ai = [...]
    // by[context].human = [...]
    const by = {};
    for (const r of rows) {
      const c = String(r.context || "").toLowerCase();
      const s = String(r.source || "").toLowerCase();
      if (!c || !r.url || !["ai", "human"].includes(s)) continue;

      by[c] ??= { ai: [], human: [] };
      by[c][s].push({
        context: c,
        topic: String(r.topic || ""),
        source: s,
        version: String(r.version ?? "1"),
        url: r.url,
        thumbnail: r.thumbnail || null,
      });
    }

    const contexts = Object.keys(by);
    if (contexts.length !== 3) {
      throw new Error(`Expected 3 contexts, found ${contexts.length}`);
    }

    // Make sure each context can support at least 2 picks total in the needed patterns
    for (const ctx of contexts) {
      const aiCount = by[ctx].ai.length;
      const humanCount = by[ctx].human.length;
      if (aiCount < 1 || humanCount < 1) {
        throw new Error(`Context '${ctx}' must have at least 1 AI and 1 human video`);
      }
      if (aiCount < 2 && humanCount < 2) {
        throw new Error(`Context '${ctx}' needs at least 2 videos in one source or enough diversity for mixed assignment`);
      }
    }

    // Randomly assign context roles:
    // one context = 2 AI
    // one context = 2 human
    // one context = 1 AI + 1 human
    const shuffledContexts = seededShuffle(contexts, rng);
    const roleMap = {
      [shuffledContexts[0]]: { ai: 2, human: 0 },
      [shuffledContexts[1]]: { ai: 0, human: 2 },
      [shuffledContexts[2]]: { ai: 1, human: 1 },
    };

    const final = [];

    for (const ctx of contexts) {
      const need = roleMap[ctx];

      // Pick required AI videos from this context
      if (need.ai > 0) {
        if (by[ctx].ai.length < need.ai) {
          throw new Error(`Context '${ctx}' does not have enough AI videos`);
        }
        final.push(...sampleWithoutReplacement(by[ctx].ai, need.ai, rng));
      }

      // Pick required human videos from this context
      if (need.human > 0) {
        if (by[ctx].human.length < need.human) {
          throw new Error(`Context '${ctx}' does not have enough human videos`);
        }
        final.push(...sampleWithoutReplacement(by[ctx].human, need.human, rng));
      }
    }

    // Final shuffle so presentation order is mixed
    const shuffledFinal = seededShuffle(final, rng);

    // Flatten for Qualtrics
    const out = {};
    shuffledFinal.forEach((stim, i) => {
      const k = i + 1;
      out[`Stim_${k}_Context`] = stim.context;
      out[`Stim_${k}_Topic`] = stim.topic;
      out[`Stim_${k}_Source`] = stim.source;
      out[`Stim_${k}_Version`] = stim.version;
      out[`Stim_${k}_URL`] = stim.url;
      out[`Stim_${k}_Thumbnail`] = stim.thumbnail;
    });

    out.Total = String(shuffledFinal.length);
    out.Seed = seedStr;

    // Optional debugging info
    out.Pattern = JSON.stringify(roleMap);

    res.status(200).json(out);
  } catch (err) {
    console.error(err);
    res.status(200).json({ error: String(err) });
  }
}
