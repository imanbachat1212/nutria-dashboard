import mongoose from "mongoose";
import RequestedFood from "./requested-food.model.js";
import Food from "../foods/food.model.js";
import Meal from "../meals/meal.model.js";
import { normKey } from "../clients/portions.service.js";
import { ApiError } from "../../lib/ApiError.js";

const MACRO_KEYS = ["kcal", "protein", "carbs", "fat", "fiber", "sugar", "sodium"];
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function cleanEstimate(e) {
  if (!e || typeof e !== "object") return null;
  const out = {};
  for (const k of MACRO_KEYS) {
    const n = Number(e[k]);
    if (Number.isFinite(n) && n >= 0) out[k] = Math.round(n * 10) / 10;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Called by messages.logMessage with the foods the assistant could not find in the Food Database
 * or the Meal Library while answering a client.
 * items: [{ name, kind: 'ate'|'asked', grams?, per100g? }]
 * Never throws into the caller's flow - the caller wraps it, but we also skip bad rows.
 */
export async function recordRequestedFoods(clientId, items, text = null) {
  for (const it of items || []) {
    const name = String(it?.name || "").trim().slice(0, 120);
    const key = normKey(name);
    if (!name || !key) continue;
    const kind = it.kind === "asked" ? "asked" : "ate";
    const grams = Number(it.grams);
    const estimate = cleanEstimate(it.per100g);

    const doc =
      (await RequestedFood.findOne({ key })) || new RequestedFood({ key, name, firstAt: new Date() });

    // The same client mentioning it again within 15 minutes (answering "how many grams?") is the same mention.
    const repeat = doc.lastClient && String(doc.lastClient) === String(clientId) && doc.lastAt && Date.now() - new Date(doc.lastAt).getTime() < 15 * 60 * 1000 && !doc.isNew;
    if (!repeat) {
      if (kind === "ate") doc.ateCount += 1;
      else doc.askedCount += 1;
    }
    doc.lastClient = clientId ?? null;
    if (clientId && !doc.clients.some((c) => String(c) === String(clientId))) doc.clients.push(clientId);
    if (grams > 0) doc.gramSamples = [...doc.gramSamples, Math.round(grams * 10) / 10].slice(-20);
    if (estimate) doc.estimate = estimate;
    if (text) doc.lastText = String(text).slice(0, 300);
    doc.lastAt = new Date();
    await doc.save();
  }
}

function serialize(d) {
  const grams = d.gramSamples || [];
  return {
    id: String(d._id),
    name: d.name,
    ateCount: d.ateCount,
    askedCount: d.askedCount,
    clientCount: (d.clients || []).length,
    // "ate" wins when both happened: she should treat it as something clients really eat.
    kind: d.ateCount > 0 ? "ate" : "asked",
    typicalGrams: grams.length ? Math.round(median(grams) * 10) / 10 : null,
    gramSamples: grams,
    estimate: d.estimate ?? null,
    lastText: d.lastText ?? null,
    firstAt: d.firstAt,
    lastAt: d.lastAt,
    status: d.status,
    result: d.result?.kind
      ? { type: d.result.kind, ref: d.result.ref ? String(d.result.ref) : null, refName: d.result.refName ?? null, decidedAt: d.result.decidedAt }
      : null,
  };
}

export async function listRequestedFoods({ status = "pending" } = {}) {
  const filter = status === "all" ? {} : { status };
  const docs = await RequestedFood.find(filter).sort({ lastAt: -1 }).limit(500).lean();
  return docs.map(serialize);
}

export async function countPending() {
  return RequestedFood.countDocuments({ status: "pending" });
}

/**
 * action:
 *  - dismiss : not a food worth keeping
 *  - restore : put a decided one back in the list
 *  - added   : she saved it as a Food or Recipe (type + refId); the Add screen did the saving
 *  - merge   : same as a food she already has (foodId); the name becomes a search alias on that food
 */
export async function decideRequestedFood(id, body) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, "Invalid id");
  const doc = await RequestedFood.findById(id);
  if (!doc) throw new ApiError(404, "Requested food not found");

  if (body.action === "dismiss") {
    doc.status = "dismissed";
    doc.result = { decidedAt: new Date() };
  } else if (body.action === "restore") {
    doc.status = "pending";
    doc.result = {};
  } else if (body.action === "added") {
    if (!body.refId || !mongoose.isValidObjectId(body.refId)) throw new ApiError(400, "refId is required");
    const type = body.type === "recipe" ? "recipe" : "food";
    const target = type === "recipe" ? await Meal.findById(body.refId).select("name").lean() : await Food.findById(body.refId).select("name").lean();
    doc.status = "added";
    doc.result = { kind: type, ref: body.refId, refName: target?.name ?? null, decidedAt: new Date() };
  } else if (body.action === "merge") {
    if (!body.refId || !mongoose.isValidObjectId(body.refId)) throw new ApiError(400, "refId is required");
    const food = await Food.findById(body.refId);
    if (!food) throw new ApiError(404, "Food not found");
    // The next client who asks for it by this name will now find that food.
    const already = String(food.name).toLowerCase() === doc.name.toLowerCase() || (food.aliases || []).some((a) => String(a).toLowerCase() === doc.name.toLowerCase());
    if (!already) {
      food.aliases = [...(food.aliases || []), doc.name];
      await food.save();
    }
    doc.status = "merged";
    doc.result = { kind: "existing", ref: food._id, refName: food.name, decidedAt: new Date() };
  } else {
    throw new ApiError(400, "Unknown action");
  }
  await doc.save();
  return serialize(doc.toObject());
}
