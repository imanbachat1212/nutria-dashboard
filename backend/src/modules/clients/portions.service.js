import ClientPortion from "./client-portion.model.js";
import Food from "../foods/food.model.js";
import { ApiError } from "../../lib/ApiError.js";

// Remembered per-client portions.
//
// Rule (agreed with the dietitian): after the SAME food is logged at about the same weight twice
// the portion is remembered; a client's own correction ("it was 30 g") is remembered at once,
// because she just told us the real weight. Only weights the client actually STATED are ever
// learned - an AI photo guess must never become "her usual portion".

const FILLER = new Set(["with", "and", "or", "of", "the", "a", "in", "raw", "cooked"]);
const stem = (w) => w.replace(/(es|s)$/, "");
const TOLERANCE = 0.15;

// The SAME normalisation is used by the n8n "Merge DB Matches" node to look a portion up, so keep
// the two in step: lowercase, split on non letters/digits, drop filler, stem, sort.
export function normKey(label) {
  return String(label || "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !FILLER.has(w))
    .map(stem)
    .sort()
    .join(" ");
}

const keyFor = (food, label) => (food ? `f:${food}` : `l:${normKey(label)}`);
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const close = (a, b) => Math.abs(a - b) <= Math.max(a, b) * TOLERANCE;

// Does the food already have a saved portion of about this size?
function foodHasPortion(food, grams) {
  const all = [...(food.portions || []), ...(food.commonServings || [])];
  return all.some((p) => Number(p.grams) > 0 && close(Number(p.grams), grams));
}

/**
 * items: [{ label, food?, grams }] - weights the client stated (or corrected to).
 * corrected: true when the client explicitly gave the real weight (remember immediately).
 */
export async function learnPortions(clientId, items, { corrected = false } = {}) {
  for (const it of items || []) {
    const grams = Number(it.grams);
    if (!(grams > 0) || !it.label) continue;
    const key = keyFor(it.food ?? null, it.label);
    if (key === "l:") continue;

    const doc =
      (await ClientPortion.findOne({ client: clientId, key })) ||
      new ClientPortion({ client: clientId, key, label: String(it.label).slice(0, 200), food: it.food ?? null });

    doc.samples = corrected ? [grams, grams] : [...doc.samples, grams].slice(-5);
    doc.count = (doc.count || 0) + 1;
    doc.lastAt = new Date();
    doc.label = String(it.label).slice(0, 200);

    const recent = doc.samples.slice(-2);
    if (corrected) {
      doc.remembered = true;
      doc.grams = grams;
    } else if (recent.length >= 2 && close(recent[0], recent[1])) {
      doc.remembered = true;
      doc.grams = Math.round(median(doc.samples.filter((s) => close(s, recent[1]))) * 10) / 10;
    } else if (doc.remembered && doc.grams && !close(doc.grams, grams)) {
      // A different weight than the remembered one: keep it as a sample, but do not forget the
      // old portion until a new one repeats (handled by the branch above).
    }

    if (doc.remembered && doc.food && doc.library.status === "none") {
      const food = await Food.findById(doc.food).select("portions commonServings").lean();
      if (food && !foodHasPortion(food, doc.grams)) doc.library.status = "suggested";
    }
    await doc.save();
  }
}

/** The portions the coach may use for this client. */
export async function listUsualPortions(clientId) {
  const rows = await ClientPortion.find({ client: clientId, remembered: true, grams: { $gt: 0 } })
    .sort({ lastAt: -1 })
    .limit(60)
    .lean();
  return rows.map((r) => ({
    key: r.key,
    foodId: r.food ? String(r.food) : null,
    label: r.label,
    grams: r.grams,
    count: r.count,
  }));
}

// ── Dietitian's "suggested portions" queue ────────────────────────────────────────────────────

export async function listPortionSuggestions() {
  const rows = await ClientPortion.find({ "library.status": "suggested" })
    .sort({ lastAt: -1 })
    .limit(200)
    .populate("client", "profile.firstName profile.lastName")
    .populate("food", "name")
    .lean();
  return rows.map((r) => ({
    id: String(r._id),
    clientName: [r.client?.profile?.firstName, r.client?.profile?.lastName].filter(Boolean).join(" ") || "Unknown",
    foodId: r.food ? String(r.food._id) : null,
    foodName: r.food?.name ?? r.label,
    grams: r.grams,
    count: r.count,
    lastAt: r.lastAt,
  }));
}

export async function decidePortionSuggestion(id, { accept, description }) {
  const doc = await ClientPortion.findById(id);
  if (!doc || doc.library.status !== "suggested") throw new ApiError(404, "No pending suggestion");
  if (accept) {
    const food = await Food.findById(doc.food);
    if (!food) throw new ApiError(404, "The food no longer exists");
    // "Common servings" is the list the dietitian sees and edits in the food's drawer ("portions" is the hidden
    // USDA list that a re-match can overwrite). The assistant's food lookup reads both.
    food.commonServings.push({ label: String(description || "1 usual portion").slice(0, 80), grams: doc.grams });
    await food.save();
    doc.library.status = "added";
  } else {
    doc.library.status = "dismissed";
  }
  doc.library.decidedAt = new Date();
  await doc.save();
  return { id: String(doc._id), status: doc.library.status };
}
