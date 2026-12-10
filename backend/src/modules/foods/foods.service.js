import Food, { OTHER_NUTRIENT_FIELDS } from "./food.model.js";
import Meal from "../meals/meal.model.js";
import MealPlan from "../mealplans/meal-plan.model.js";
import MealPlanBlock from "../mealplans/meal-plan-block.model.js";
import JournalEntry from "../journal/journal-entry.model.js";
import { ApiError } from "../../lib/ApiError.js";
import { deleteImage } from "../../lib/storage.js";
import { searchUsdaFoods, getUsdaFoodDetails } from "./lib/usda-client.js";
import { guessFoodCategory } from "./lib/food-category.js";
import { matchFoodName } from "../../lib/foodMatching.js";
import { getPortionsByFoodCode } from "../../lib/foodPortions.js";
import { computeNutrientClaims } from "./lib/nutrientClaims.js";
import { computeEpaDhaPerServingMg } from "./lib/omega3.js";
import {
  getPlanUsage,
  getRecipeIngredientUsage,
  attachPlanUsage,
} from "../../lib/usageCounts.js";

// Shapes a foodMatching.js result into what the API/frontend actually needs — never returned
// for "no-match" (nothing to show), and never exposes the internal coreMismatch/compositeDish
// debug flags that only the historical CSV report cares about. `portions` is looked up
// separately (see lib/foodPortions.js) from the complete FNDDS+SR-Legacy dataset by the match's
// own foodCode, so the "matched serving sizes" preview can show real per-food descriptions
// (e.g. "1 pitted date") alongside the existing derived cup/tbsp/tsp/piece/ml fields, reusing
// this exact same match result rather than a second lookup path.
function toUnitWeightMatch(match) {
  if (!match || match.tier === "no-match") return null;
  return {
    tier: match.tier,
    score: match.score,
    matchedDescription: match.matchedDescription,
    matchedCategory: match.matchedCategory,
    fields: match.fields,
    portions: getPortionsByFoodCode(match.foodCode),
  };
}

// `favoritedBy` is per-user internal state — never sent to the client as a raw id list (that
// would leak other users' ids for no reason). Replaced with a boolean scoped to whoever is
// asking. userId is null for the automation/x-api-key actor, which just always reads as false.
export function toPublicFood(food, userId) {
  if (!food) return food;
  const { favoritedBy, ...rest } = food;
  return {
    ...rest,
    isFavorite: userId ? (favoritedBy || []).some((id) => String(id) === String(userId)) : false,
  };
}

export async function createFood(data, actor) {
  const match = matchFoodName(data.name);
  // Auto-populate only on a high-confidence match — low-confidence is surfaced as a
  // suggestion for the dietitian to accept, never written without confirmation. Same gate for
  // the real per-food portions array as the existing gramsPerX fields.
  const autoFields = match.tier === "match" ? match.fields : {};
  const portions = match.tier === "match" ? getPortionsByFoodCode(match.foodCode) : [];
  const draft = { ...data, ...autoFields, portions, createdBy: actor._id };
  // Derived FDA %DV claims (prompt-65) — computed from the same resolved doc that gets stored,
  // so a manually-added food with real portions gets tagged exactly like an imported one.
  const food = await Food.create({
    ...draft,
    nutrientClaims: computeNutrientClaims(draft),
    omega3EpaDhaPerServingMg: computeEpaDhaPerServingMg(draft),
  });
  return { food, unitWeightMatch: toUnitWeightMatch(match) };
}

// Escapes regex metacharacters in a user-typed token so e.g. a stray "(" in a search doesn't
// throw an invalid-regex error or accidentally act as a grouping construct.
function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Shared by listFoods and getFoodsStats so the two never drift on what "matches the current
// search/category/source/verified/favorites filter" means. `favorites` is only ever scoped to
// the requesting user's own id (never a client-supplied user) — "Favorites" means MY favorites.
//
// `search` is split into keyword tokens on whitespace AND comma (a dietitian typing "egg,wh" —
// picked up from this app's own comma-separated Allergies/Medical-history fields elsewhere —
// should search exactly like "egg wh") and every token must independently match name OR nameAr,
// combined with $and across tokens. This makes a food match on word CONTENT regardless of order/
// adjacency/punctuation in the stored name, rather than requiring the typed string to appear as
// one literal substring — "egg white" used to only match "Egg white sandwich" (the one name
// where the words happen to be adjacent in that order) and silently miss "Egg, white, raw" and
// five other real foods that plainly contain both words. A single-token search (today's only
// working case) is the trivial one-element case of this same $and, so existing single-word
// searches are unaffected.
function buildFoodFilter({ search, category, source, verified, favorites, userId, claimNutrient, claimLevel, minEpaDhaMg, otherNutrient, otherMaxMg }) {
  const filter = {};
  if (category) filter.category = category;
  if (source) filter.source = source;
  if (verified !== undefined) filter.verified = verified;
  if (favorites) filter.favoritedBy = userId;
  // FDA %DV claim filter (prompt-65). $elemMatch, not two separate dotted conditions: those
  // would match a food whose claims merely contain the nutrient somewhere AND the level
  // somewhere — so "good source of iron" would wrongly return a food that's HIGH in iron and
  // good in something else. $elemMatch forces both to hold on the same claim entry.
  // claimLevel "good" means exactly good; a caller wanting "at least good" passes no level,
  // which matches any qualifying claim for that nutrient (high or good).
  if (claimNutrient) {
    filter.nutrientClaims = {
      $elemMatch: { nutrient: claimNutrient, ...(claimLevel ? { level: claimLevel } : {}) },
    };
  }
  // Plain numeric omega-3 minimum (prompt-67) — a measured quantity, not a claim tier, so it's
  // a separate $gte rather than anything resembling the %DV claim filter above. Nulls (no
  // serving basis / no measured EPA-DHA) never satisfy $gte, so they're excluded automatically.
  if (minEpaDhaMg != null) {
    filter.omega3EpaDhaPerServingMg = { $gte: minEpaDhaMg };
  }
  // "Other"-group MAXIMUM per 100 g — oxalate (prompt-99), generalized to a nutrient picker
  // covering phytate too (prompt-100). The same shape as the omega-3 minimum above, just
  // inverted, and for the same reason: neither of these has an FDA Daily Value, so neither can
  // be expressed as a High/Good Source claim and neither must borrow that vocabulary.
  // Confirmed with the client that this is a ceiling ("find me low-X foods"), not a floor —
  // kept for both nutrients so the control reads one way.
  //
  // Filters the raw per-100 g Food field directly — unlike EPA+DHA, which needed a precomputed
  // per-serving field because its threshold is per serving. No derived field, so no backfill
  // is needed on the Food side for either nutrient.
  //
  // `otherNutrient` becomes a Mongo FIELD KEY, so it is checked against the allowlist here
  // even though foods.validation.js already restricts it to the same enum at the edge. That is
  // deliberate belt-and-braces: a dynamic key built from request data is the one place where a
  // future caller reaching this service directly (a script, another module, a route added
  // without the validator) could otherwise write an arbitrary field name into the query. An
  // unrecognised nutrient applies NO filter rather than throwing — this builder has no other
  // failure mode, and the edge validator is what turns a bad value into a 400.
  //
  // Nulls are excluded automatically, and that is the wanted behaviour, not an accident:
  // MongoDB's comparison operators are type-bracketed, so a numeric $lte never matches a null
  // or a missing field. A food nobody has entered oxalate/phytate for is NOT a verified low-X
  // food, so it must not appear under "≤10 mg". Verified against the live collection: with all
  // 1,429 foods currently null, even { $lte: 1e9 } returns 0.
  if (otherNutrient != null && otherMaxMg != null && OTHER_NUTRIENT_FIELDS.includes(otherNutrient)) {
    filter[otherNutrient] = { $lte: otherMaxMg };
  }
  if (search) {
    const tokens = search
      .split(/[\s,]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (tokens.length > 0) {
      filter.$and = tokens.map((token) => {
        const re = { $regex: escapeRegex(token), $options: "i" };
        return { $or: [{ name: re }, { nameAr: re }, { aliases: re }] };
      });
    }
  }
  return filter;
}

// Ranks the WHOLE filtered set by a usage count, then cuts the requested page out of the
// ranking (prompt-117). The "Used" column could annotate a page that was already chosen;
// sorting BY usage can't — the ranking has to exist across every matching food before you know
// which ids belong on page 1 at all.
//
// Cost: step 1 touches every food matching the filter, not just one page. At this app's real
// scale — 1,433 foods, 15 recipes, 4 meal plans in the live database today — that is an _id-only
// projection over a filtered subset, which is fine. It is the kind of thing that stops being
// fine at a very different order of magnitude, so it is called out rather than buried.
async function listFoodsRankedByUsage({ filter, skip, limit, page, userId, sortBy }) {
  // 1. Every matching id, in TODAY's default order. That order is doing double duty: it is the
  //    tie-break below, so equal-usage foods keep exactly the sequence they have now.
  const matching = await Food.find(filter).sort({ createdAt: -1 }).select("_id").lean();
  const total = matching.length;

  // 2. The relevant count for this context, over exactly those ids.
  const ids = matching.map((f) => f._id);
  const usage =
    sortBy === "usedInPlans"
      ? await getPlanUsage("food", ids)
      : await getRecipeIngredientUsage(ids);
  const countOf = (id) => {
    const u = usage.get(String(id));
    if (!u) return 0;
    return sortBy === "usedInPlans" ? u.usedInPlans : u.usedInRecipes;
  };

  // 3. Count descending, ties broken by the original index — an explicit tie-break rather than
  //    a reliance on Array.prototype.sort's stability. With no usage recorded anywhere every
  //    count is 0, every comparison falls through to idx, and the result is byte-for-byte the
  //    createdAt: -1 order this endpoint returns today.
  const ranked = matching.map((f, idx) => ({ _id: f._id, idx, count: countOf(f._id) }));
  ranked.sort((a, b) => b.count - a.count || a.idx - b.idx);

  // 4. Cut the page, THEN fetch the documents for just those ids.
  const pageIds = ranked.slice(skip, skip + limit).map((r) => r._id);
  const docs = pageIds.length ? await Food.find({ _id: { $in: pageIds } }).lean() : [];
  // $in makes no ordering promise — re-impose the ranking.
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const foods = pageIds.map((id) => byId.get(String(id))).filter(Boolean);

  // The usedInPlans/lastUsed annotation stays plan usage in BOTH modes, so the public food
  // shape means the same thing whatever the list was sorted by. When that is already the sort
  // key the map is in hand; otherwise one small lookup over just this page's ids.
  const planUsage =
    sortBy === "usedInPlans" ? usage : await getPlanUsage("food", pageIds);
  return {
    foods: attachPlanUsage(foods.map((f) => toPublicFood(f, userId)), planUsage),
    total,
    page,
    limit,
  };
}

export async function listFoods({ page, limit, search, category, source, verified, favorites, userId, claimNutrient, claimLevel, minEpaDhaMg, otherNutrient, otherMaxMg, sortBy }) {
  const filter = buildFoodFilter({ search, category, source, verified, favorites, userId, claimNutrient, claimLevel, minEpaDhaMg, otherNutrient, otherMaxMg });

  const skip = (page - 1) * limit;

  // Opt-in only (prompt-117): the two pickers that asked for it pass sortBy, everything else —
  // Food Database's own page included — falls through to the untouched default path below.
  if (sortBy === "usedInPlans" || sortBy === "usedInRecipes") {
    return listFoodsRankedByUsage({ filter, skip, limit, page, userId, sortBy });
  }

  const [foods, total] = await Promise.all([
    // Without an explicit sort, Mongo returns natural order — once the collection exceeds
    // `limit`, a freshly created document can fall entirely outside the page-1 window and
    // never show up in the library view even though it was saved correctly. Newest-first
    // guarantees a just-created food is always visible immediately after creation.
    Food.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Food.countDocuments(filter),
  ]);
  // One aggregation for the whole page (prompt-116) — see lib/usageCounts.js for why this is
  // batched rather than the per-id countDocuments getFoodUsages uses for its delete guard.
  const usage = await getPlanUsage("food", foods.map((f) => f._id));
  return {
    foods: attachPlanUsage(foods.map((f) => toPublicFood(f, userId)), usage),
    total,
    page,
    limit,
  };
}

// True counts for the KPI strip — deliberately NOT derived from a page of `listFoods` results,
// since that page is capped at `limit` (100) and the library already exceeds that, which
// silently froze the old client-side stats.total/verified/lebanese the moment the library
// crossed 100 documents. Respects the same search/category/source/verified/favorites filter as
// listFoods, so the KPIs reflect "matching the current filter," consistent with how `total`
// already behaved (e.g. verified=true&source=lebanese returns the correct intersection).
export async function getFoodsStats({ search, category, source, verified, favorites, userId, claimNutrient, claimLevel, minEpaDhaMg, otherNutrient, otherMaxMg }) {
  const filter = buildFoodFilter({ search, category, source, verified, favorites, userId, claimNutrient, claimLevel, minEpaDhaMg, otherNutrient, otherMaxMg });
  const [total, verifiedCount, lebanese] = await Promise.all([
    Food.countDocuments(filter),
    Food.countDocuments({ ...filter, verified: true }),
    Food.countDocuments({ ...filter, source: "lebanese" }),
  ]);
  return { total, verified: verifiedCount, lebanese };
}

export async function getFoodById(id, userId) {
  const food = await Food.findById(id).lean();
  if (!food) throw new ApiError(404, "Food not found");
  // Same helper as the list path rather than a second single-id query: one id in, one id out,
  // and the detail drawer then shows exactly what the table row showed.
  const usage = await getPlanUsage("food", [food._id]);
  return attachPlanUsage([toPublicFood(food, userId)], usage)[0];
}

export async function updateFood(id, data, userId) {
  let unitWeightMatch = null;
  let autoFields = {};

  // Only re-run when the name is actually part of this edit — an update that just flips
  // `verified` or tweaks calories shouldn't re-trigger matching.
  if (data.name) {
    const match = matchFoodName(data.name);
    unitWeightMatch = toUnitWeightMatch(match);

    if (match.tier === "match") {
      // Don't clobber a value that's already set (e.g. a prior manual correction, or a
      // previously-accepted match) just because the name was edited — only fill in gaps.
      const existing = await Food.findById(id, [...Object.keys(match.fields), "portions"].join(" ")).lean();
      for (const [key, value] of Object.entries(match.fields)) {
        if (existing?.[key] == null) autoFields[key] = value;
      }
      // portions is never dietitian-edited (unlike gramsPerX above), so "empty" always means
      // "no real data yet" — safe to fill whenever it's currently empty, same gap-only rule.
      if (!existing?.portions?.length) {
        const portions = getPortionsByFoodCode(match.foodCode);
        if (portions.length) autoFields.portions = portions;
      }
    }
  }

  // Replacing or removing the photo should not leave the old file behind in storage.
  let oldImageKey = null;
  if (data.image !== undefined) {
    const prev = await Food.findById(id, "image").lean();
    oldImageKey = prev?.image?.key ?? null;
  }

  const food = await Food.findByIdAndUpdate(id, { ...data, ...autoFields }, { new: true }).lean();
  if (!food) throw new ApiError(404, "Food not found");
  if (oldImageKey && oldImageKey !== food.image?.key) deleteImage(oldImageKey).catch(() => {});
  return { food: toPublicFood(food, userId), unitWeightMatch };
}

// Idempotent — favoriting an already-favorited food (or unfavoriting one that isn't) is a no-op,
// not an error. Requires a real signed-in user; the automation/x-api-key actor has no identity
// to favorite on behalf of.
export async function addFavorite(id, userId) {
  if (!userId) throw new ApiError(400, "Favoriting requires a signed-in user");
  const food = await Food.findByIdAndUpdate(
    id,
    { $addToSet: { favoritedBy: userId } },
    { new: true },
  ).lean();
  if (!food) throw new ApiError(404, "Food not found");
  return toPublicFood(food, userId);
}

export async function removeFavorite(id, userId) {
  if (!userId) throw new ApiError(400, "Favoriting requires a signed-in user");
  const food = await Food.findByIdAndUpdate(
    id,
    { $pull: { favoritedBy: userId } },
    { new: true },
  ).lean();
  if (!food) throw new ApiError(404, "Food not found");
  return toPublicFood(food, userId);
}

// Food is referenced by ObjectId (embedded, not top-level) from four other collections.
// Deleting out from under a real reference would leave dangling ids that populate() calls
// elsewhere silently resolve to null — block deletion instead and tell the dietitian exactly
// what's using it, rather than allowing a delete that quietly corrupts recipes/plans/logs.
// Shared by deleteFood and bulkDeleteFoods so bulk can never apply a looser rule than single.
async function getFoodUsages(id) {
  const [recipeCount, planItemCount, blockCount, journalCount] = await Promise.all([
    Meal.countDocuments({ "ingredients.food": id }),
    MealPlan.countDocuments({ "items.food": id }),
    MealPlanBlock.countDocuments({ "foods.food": id }),
    JournalEntry.countDocuments({ "items.food": id }),
  ]);

  const usages = [];
  if (recipeCount > 0) usages.push(`${recipeCount} recipe${recipeCount === 1 ? "" : "s"}`);
  if (planItemCount > 0)
    usages.push(`${planItemCount} meal plan item${planItemCount === 1 ? "" : "s"}`);
  if (blockCount > 0) usages.push(`${blockCount} meal plan block${blockCount === 1 ? "" : "s"}`);
  if (journalCount > 0)
    usages.push(`${journalCount} journal entr${journalCount === 1 ? "y" : "ies"}`);
  return usages;
}

export async function deleteFood(id) {
  const usages = await getFoodUsages(id);
  if (usages.length > 0) {
    throw new ApiError(409, `Can't delete — used in ${usages.join(", ")}`);
  }

  const food = await Food.findByIdAndDelete(id);
  if (!food) throw new ApiError(404, "Food not found");
  if (food.image?.key) deleteImage(food.image.key).catch(() => {});
}

// Best-effort, per-food — one blocked/missing food doesn't fail the whole batch. Applies the
// exact same in-use rule as deleteFood (via the shared getFoodUsages), just extended so
// selecting many foods at once can't become a way to skip that protection at scale. Sequential
// rather than Promise.all: this is a bounded, dietitian-initiated batch (selections come from
// one or two 100-row pages), not a hot path, and sequential keeps the per-id usage-check +
// delete pair atomic-looking in the DB access pattern rather than interleaving many at once.
export async function bulkDeleteFoods(ids) {
  const deleted = [];
  const blocked = [];
  const notFound = [];

  for (const id of ids) {
    const usages = await getFoodUsages(id);
    if (usages.length > 0) {
      const food = await Food.findById(id, "name").lean();
      blocked.push({ id, name: food?.name ?? null, usages });
      continue;
    }

    const food = await Food.findByIdAndDelete(id);
    if (!food) {
      notFound.push(id);
      continue;
    }
    if (food.image?.key) deleteImage(food.image.key).catch(() => {});
    deleted.push({ id, name: food.name });
  }

  return { deleted, blocked, notFound };
}

// Bulk existence check for USDA search results — one query instead of N per-row lookups.
// Returns the subset of the given fdcIds that already have a Food document.
export async function getImportedUsdaFdcIds(fdcIds) {
  const docs = await Food.find({ fdcId: { $in: fdcIds } }, { fdcId: 1, _id: 0 }).lean();
  return docs.map((d) => d.fdcId);
}

// Ephemeral — proxies USDA's live catalog, no DB write. Results carry fdcId as their
// identifier since they have no Food document (and may never get one). Returns the true
// totalHits count alongside the current page's results so the frontend can paginate through
// USDA's full catalog rather than only ever seeing the first pageSize matches.
export async function searchUsda(query, { limit, page, dataTypes } = {}) {
  return searchUsdaFoods(query, { pageSize: limit, pageNumber: page, dataTypes });
}

// The one place a USDA fdcId's full nutrient breakdown gets fetched/parsed — used by BOTH the
// "preview before importing" panel and importUsdaFood below, so the numbers a dietitian
// previews can never diverge from what actually gets stored if they go on to import that exact
// result. No DB write; safe to call repeatedly for the same fdcId.
export async function previewUsdaFood(fdcId) {
  return getUsdaFoodDetails(fdcId);
}

// Mirrors UNIT_WEIGHT_LABELS in new-food-dialog.tsx — going FROM a resolved gramsPerX field TO
// its "1 <unit>" Common servings label is a trivial fixed mapping, unlike unit-conversion.ts's
// labelToUnit (the reverse direction: parsing a dietitian's free-text label back to a unit),
// which doesn't apply here since a fresh USDA import has no pre-existing rows to dedupe against.
const UNIT_WEIGHT_LABELS = [
  ["gramsPerCup", "cup"],
  ["gramsPerTbsp", "tbsp"],
  ["gramsPerTsp", "tsp"],
  ["gramsPerPiece", "piece"],
  ["gramsPerMl", "ml"],
];

// Same shape the create dialog's applyAutoServings would insert for a fresh, unedited food —
// one row per matched unit, or [] if nothing matched.
function buildCommonServingsFromFields(fields) {
  const rows = [];
  for (const [key, unit] of UNIT_WEIGHT_LABELS) {
    const grams = fields[key];
    if (grams == null) continue;
    rows.push({ label: `1 ${unit}`, grams });
  }
  return rows;
}

// "Add to library" — the only point a USDA result becomes a real, referenceable Food
// document. Idempotent by fdcId so importing the same USDA food twice returns the existing
// document instead of creating a duplicate (the model's sparse unique index on fdcId backs
// this up at the DB level too). `created` lets the controller tell the frontend which
// happened, rather than always claiming a fresh import.
export async function importUsdaFood(fdcId, actor) {
  const existing = await Food.findOne({ fdcId }).lean();
  if (existing) return { food: existing, created: false };

  const details = await previewUsdaFood(fdcId);
  // Same FNDDS unit-weight match "Add new food" runs on create — a USDA import shouldn't be a
  // second-class path that skips it. Only a high-confidence match auto-populates, exactly like
  // createFood's own tier === "match" gate; a low-confidence/no-match result leaves every
  // gramsPerX field null and commonServings empty, never a guessed value.
  const match = matchFoodName(details.name);
  const autoFields = match.tier === "match" ? match.fields : {};
  const portions = match.tier === "match" ? getPortionsByFoodCode(match.foodCode) : [];
  // USDA doesn't share this app's category taxonomy directly — guessFoodCategory bridges the
  // gap (FDC's own standardized SR/Foundation category first, then name/WWEIA-category keyword
  // matching, then a macro-dominance fallback). Previously left unset entirely, which every
  // import silently inherited the frontend's blanket "unset -> protein" display fallback from
  // (mapCategory in foods-api.ts) — a dietitian could still correct this per-food afterward, same
  // as any hand-added food.
  const category = guessFoodCategory({
    usdaFoodCategory: details.usdaFoodCategory,
    usdaWweiaCategory: details.usdaWweiaCategory,
    name: details.name,
    brand: details.brand,
    protein: details.protein,
    carbs: details.carbs,
    fat: details.fat,
  });
  const draft = {
    name: details.name,
    brand: details.brand,
    category,
    source: "usda",
    servingSize: details.servingSize,
    servingUnit: details.servingUnit,
    commonServings: buildCommonServingsFromFields(autoFields),
    portions,
    calories: details.calories,
    protein: details.protein,
    carbs: details.carbs,
    fat: details.fat,
    fiber: details.fiber,
    sugar: details.sugar,
    sodium: details.sodium,
    fdcId: details.fdcId,
    // Real FDC source type, so My Library can show "SR Legacy"/"FNDDS"/… instead of a generic
    // "USDA" badge. Previously discarded — the detail response carried it but nothing stored it.
    usdaDataType: details.dataType ?? null,
    createdBy: actor._id,
    ...autoFields,

    // Micronutrients — all optional/nullable, null on the majority of USDA records (see
    // usda-client.js's toFullNutrition; this is expected, not a bug).
    fiberSoluble: details.fiberSoluble,
    fiberInsoluble: details.fiberInsoluble,
    starch: details.starch,

    fatSaturated: details.fatSaturated,
    fatMonounsaturated: details.fatMonounsaturated,
    fatPolyunsaturated: details.fatPolyunsaturated,
    fatTrans: details.fatTrans,
    cholesterol: details.cholesterol,
    omega3Ala: details.omega3Ala,
    omega3Epa: details.omega3Epa,
    omega3Dha: details.omega3Dha,
    omega6La: details.omega6La,
    omega6LaApprox: details.omega6LaApprox,
    omega6Aa: details.omega6Aa,
    omega6AaApprox: details.omega6AaApprox,

    aminoCystine: details.aminoCystine,
    aminoHistidine: details.aminoHistidine,
    aminoIsoleucine: details.aminoIsoleucine,
    aminoLeucine: details.aminoLeucine,
    aminoLysine: details.aminoLysine,
    aminoMethionine: details.aminoMethionine,
    aminoPhenylalanine: details.aminoPhenylalanine,
    aminoThreonine: details.aminoThreonine,
    aminoTryptophan: details.aminoTryptophan,
    aminoTyrosine: details.aminoTyrosine,
    aminoValine: details.aminoValine,

    vitaminB1: details.vitaminB1,
    vitaminB2: details.vitaminB2,
    vitaminB3: details.vitaminB3,
    vitaminB5: details.vitaminB5,
    vitaminB6: details.vitaminB6,
    vitaminB12: details.vitaminB12,
    folate: details.folate,
    vitaminK: details.vitaminK,
    vitaminC: details.vitaminC,
    vitaminE: details.vitaminE,
    vitaminA: details.vitaminA,
    vitaminASourceUnit: details.vitaminASourceUnit,
    vitaminD: details.vitaminD,
    vitaminDSourceUnit: details.vitaminDSourceUnit,

    iron: details.iron,
    calcium: details.calcium,
    copper: details.copper,
    magnesium: details.magnesium,
    manganese: details.manganese,
    phosphorus: details.phosphorus,
    potassium: details.potassium,
    selenium: details.selenium,
    zinc: details.zinc,
  };
  // Derived FDA %DV claims (prompt-65), computed from the fully-resolved draft above so the
  // serving basis (portions) and the micronutrient values are the exact ones being stored.
  const food = await Food.create({
    ...draft,
    nutrientClaims: computeNutrientClaims(draft),
    omega3EpaDhaPerServingMg: computeEpaDhaPerServingMg(draft),
  });
  return { food, created: true };
}
