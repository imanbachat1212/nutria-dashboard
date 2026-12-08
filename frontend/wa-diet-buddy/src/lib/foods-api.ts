import { api } from "./api";
import { relativeTime } from "./mealplans-api";
import type {
  FoodItem,
  FoodCategory,
  FoodSource,
  Micronutrients,
  ServingSize,
} from "./food-database-mock";

// Raw micronutrient shape as stored on the backend Food document — mirrors food.model.js
// field-for-field. Separate from the frontend's Micronutrients type (same fields, but that
// one's keys are always present/non-optional) because the API can omit any of these on older
// documents that predate a given field.
// Exported so usda-api.ts's UsdaFoodDetails (same field names/shape) can reuse toMicronutrients
// below for the Search USDA preview, instead of a second sparse-to-full converter.
export interface APIMicronutrients {
  fiberSoluble?: number | null;
  fiberInsoluble?: number | null;
  starch?: number | null;
  fatSaturated?: number | null;
  fatMonounsaturated?: number | null;
  fatPolyunsaturated?: number | null;
  fatTrans?: number | null;
  cholesterol?: number | null;
  omega3Ala?: number | null;
  omega3Epa?: number | null;
  omega3Dha?: number | null;
  omega6La?: number | null;
  omega6LaApprox?: boolean;
  omega6Aa?: number | null;
  omega6AaApprox?: boolean;
  aminoCystine?: number | null;
  aminoHistidine?: number | null;
  aminoIsoleucine?: number | null;
  aminoLeucine?: number | null;
  aminoLysine?: number | null;
  aminoMethionine?: number | null;
  aminoPhenylalanine?: number | null;
  aminoThreonine?: number | null;
  aminoTryptophan?: number | null;
  aminoTyrosine?: number | null;
  aminoValine?: number | null;
  vitaminA?: number | null;
  vitaminASourceUnit?: "mcg" | "iu" | null;
  vitaminB1?: number | null;
  vitaminB2?: number | null;
  vitaminB3?: number | null;
  vitaminB5?: number | null;
  vitaminB6?: number | null;
  vitaminB12?: number | null;
  vitaminC?: number | null;
  vitaminD?: number | null;
  vitaminDSourceUnit?: "mcg" | "iu" | null;
  vitaminE?: number | null;
  folate?: number | null;
  vitaminK?: number | null;
  calcium?: number | null;
  copper?: number | null;
  iron?: number | null;
  magnesium?: number | null;
  manganese?: number | null;
  phosphorus?: number | null;
  potassium?: number | null;
  selenium?: number | null;
  // Also present as APIFood's own required top-level field (see below) — optional here only
  // because UsdaFoodDetails (a distinct, narrower shape) is passed through this same interface.
  sodium?: number | null;
  zinc?: number | null;
  oxalate?: number | null;
  phytate?: number | null;
}

export interface APIFood extends APIMicronutrients {
  _id: string;
  // Plan usage (prompt-116), computed per request by the list/detail endpoints — see
  // backend lib/planUsage.js. `lastUsed` is an ISO timestamp, or null when never used.
  usedInPlans?: number;
  lastUsed?: string | null;
  name: string;
  nameAr?: string;
  brand?: string;
  category?: string;
  source?: string;
  // FDC's raw dataType for USDA-imported foods ("Foundation" / "SR Legacy" / "Survey (FNDDS)" /
  // "Branded"); null/absent for lebanese/custom foods and for USDA imports that had no fdcId to
  // backfill from. Mapped to a display label via USDA_DATA_TYPE_LABEL.
  usdaDataType?: string | null;
  // FDA %DV nutrient content claims (prompt-65) — derived server-side, read-only here.
  nutrientClaims?: { nutrient: string; level: "high" | "good"; pct?: number }[];
  // mg EPA+DHA per typical serving (prompt-67) — measured quantity, not a claim.
  omega3EpaDhaPerServingMg?: number | null;
  servingSize: number;
  servingUnit: string;
  commonServings?: ServingSize[];
  // Real, food-specific measure descriptions (e.g. "1 pitted date" -> 7.1g) from USDA FNDDS/
  // SR-Legacy — auto-populated server-side only, never dietitian-edited (see food.model.js).
  // Distinct from commonServings above, which the dietitian freely edits via the Add Food UI.
  // Mirrors the backend's { description, grams } shape exactly (not ServingSize's { label,
  // grams }) — toFoodItem below is the one place that reshapes it into the frontend's `servings`.
  portions?: { description: string; grams: number }[];
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  sugar: number | null;
  sodium: number | null;
  gramsPerCup?: number | null;
  gramsPerTbsp?: number | null;
  gramsPerTsp?: number | null;
  gramsPerPiece?: number | null;
  gramsPerMl?: number | null;
  allergens?: string[];
  notes?: string | null;
  verified?: boolean;
  // Scoped to the requesting user server-side — never the raw favoritedBy id list.
  isFavorite?: boolean;
  // One photo of the food, uploaded by the dietitian (url is public, key is for storage cleanup).
  image?: { url: string; key: string; width?: number; height?: number } | null;
  createdAt: string;
  // Only present on create/update responses (see foods.service.js's matchFoodName hook) —
  // never on list/get responses.
  unitWeightMatch?: UnitWeightMatch | null;
}

// Result of matching this food's name against USDA's FNDDS reference data. "match" means the
// 5 gramsPerX fields were already auto-populated server-side; "low-confidence" means they were
// NOT written — `fields` is only a suggestion the dietitian can choose to apply.
export interface UnitWeightMatch {
  tier: "match" | "low-confidence";
  score: number;
  matchedDescription: string;
  matchedCategory?: string;
  fields: {
    gramsPerCup?: number;
    gramsPerTbsp?: number;
    gramsPerTsp?: number;
    gramsPerPiece?: number;
    gramsPerMl?: number;
  };
  // Real per-food measure descriptions for this same match (see foods.service.js's
  // toUnitWeightMatch) — [] when the matched FNDDS/SR-Legacy entry has no usable portion rows.
  portions: { description: string; grams: number }[];
}

interface APIListResult {
  foods: APIFood[];
  total: number;
  page: number;
  limit: number;
}

const CATEGORY_MAP: Record<string, FoodCategory> = {
  protein: "protein",
  dairy: "dairy",
  grains: "grains",
  legumes: "legumes",
  vegetables: "produce",
  fruits: "produce",
  fats_oils: "fats",
  nuts_seeds: "snacks",
  prepared: "prepared",
  sweets: "sweets",
  beverages: "beverages",
};

// Exported for new-food-dialog.tsx's edit mode, which needs to map a raw fetched food's
// backend-shaped category/source onto the frontend enums the Identity step's selects use.
export function mapCategory(cat?: string): FoodCategory {
  if (!cat) return "protein";
  return CATEGORY_MAP[cat] || "protein";
}

export function mapSource(src?: string): FoodSource {
  if (src === "usda" || src === "lebanese" || src === "custom") return src;
  return "custom";
}

const CATEGORY_REVERSE: Record<string, string[]> = {
  produce: ["vegetables", "fruits"],
  fats: ["fats_oils"],
  snacks: ["nuts_seeds"],
};

// Exported so new-food-dialog.tsx's edit-save path can preserve a lossy-mapped category (e.g.
// backend "fruits" -> frontend "produce") exactly as it was when the dietitian doesn't touch
// the category selector, instead of re-deriving through this map and always landing on
// "vegetables" (the first/default backend value for "produce").
export const CATEGORY_TO_BACKEND: Record<string, string> = {
  produce: "vegetables",
  fats: "fats_oils",
  snacks: "nuts_seeds",
  // Was "condiments" — that backend category was retired (2026-08). "beverages" has no distinct
  // backend bucket of its own; store/read it as a literal "beverages" string so it at least
  // round-trips correctly (see matching CATEGORY_MAP entry above), instead of silently aliasing
  // onto a category that no longer exists.
  beverages: "beverages",
};

export function toMicronutrients(f: APIMicronutrients): Micronutrients {
  return {
    fiberSoluble: f.fiberSoluble ?? null,
    fiberInsoluble: f.fiberInsoluble ?? null,
    starch: f.starch ?? null,
    fatSaturated: f.fatSaturated ?? null,
    fatMonounsaturated: f.fatMonounsaturated ?? null,
    fatPolyunsaturated: f.fatPolyunsaturated ?? null,
    fatTrans: f.fatTrans ?? null,
    cholesterol: f.cholesterol ?? null,
    omega3Ala: f.omega3Ala ?? null,
    omega3Epa: f.omega3Epa ?? null,
    omega3Dha: f.omega3Dha ?? null,
    omega6La: f.omega6La ?? null,
    omega6LaApprox: f.omega6LaApprox ?? false,
    omega6Aa: f.omega6Aa ?? null,
    omega6AaApprox: f.omega6AaApprox ?? false,
    aminoCystine: f.aminoCystine ?? null,
    aminoHistidine: f.aminoHistidine ?? null,
    aminoIsoleucine: f.aminoIsoleucine ?? null,
    aminoLeucine: f.aminoLeucine ?? null,
    aminoLysine: f.aminoLysine ?? null,
    aminoMethionine: f.aminoMethionine ?? null,
    aminoPhenylalanine: f.aminoPhenylalanine ?? null,
    aminoThreonine: f.aminoThreonine ?? null,
    aminoTryptophan: f.aminoTryptophan ?? null,
    aminoTyrosine: f.aminoTyrosine ?? null,
    aminoValine: f.aminoValine ?? null,
    vitaminA: f.vitaminA ?? null,
    vitaminASourceUnit: f.vitaminASourceUnit ?? null,
    vitaminB1: f.vitaminB1 ?? null,
    vitaminB2: f.vitaminB2 ?? null,
    vitaminB3: f.vitaminB3 ?? null,
    vitaminB5: f.vitaminB5 ?? null,
    vitaminB6: f.vitaminB6 ?? null,
    vitaminB12: f.vitaminB12 ?? null,
    vitaminC: f.vitaminC ?? null,
    vitaminD: f.vitaminD ?? null,
    vitaminDSourceUnit: f.vitaminDSourceUnit ?? null,
    vitaminE: f.vitaminE ?? null,
    folate: f.folate ?? null,
    vitaminK: f.vitaminK ?? null,
    calcium: f.calcium ?? null,
    copper: f.copper ?? null,
    iron: f.iron ?? null,
    magnesium: f.magnesium ?? null,
    manganese: f.manganese ?? null,
    phosphorus: f.phosphorus ?? null,
    potassium: f.potassium ?? null,
    selenium: f.selenium ?? null,
    sodium: f.sodium ?? null,
    zinc: f.zinc ?? null,
    oxalate: f.oxalate ?? null,
    phytate: f.phytate ?? null,
  };
}

// Exported (prompt-89) so the USDA import response — which the backend builds with the very
// same toPublicFood() the list endpoint uses — can be mapped into a FoodItem without a second
// mapper. Recipe ingredient search relies on that: a freshly imported food has to arrive in
// exactly the shape a library search result would have, or the ingredient it fills in would
// differ depending on how the food was found.
export function toFoodItem(f: APIFood): FoodItem {
  return {
    id: f._id,
    name: f.name,
    arabicName: f.nameAr,
    brand: f.brand,
    category: mapCategory(f.category),
    source: mapSource(f.source),
    usdaDataType: f.usdaDataType ?? null,
    nutrientClaims: f.nutrientClaims ?? [],
    omega3EpaDhaPerServingMg: f.omega3EpaDhaPerServingMg ?? null,
    macros: {
      kcal: f.calories,
      protein: f.protein,
      carbs: f.carbs,
      fat: f.fat,
      // `?? null`, never `?? 0` (prompt-73): coercing here silently turned "USDA never measured
      // this" into a confident "0" before any component could tell the two apart — the drawer's
      // sugar/sodium tiles have always had the right null check, it just never fired.
      fiber: f.fiber ?? null,
      sugar: f.sugar ?? null,
      sodium: f.sodium ?? null,
    },
    micros: toMicronutrients(f),
    // Real per-food portions (e.g. "1 pitted date") take priority over the dietitian's own
    // freeform commonServings, which in turn beats the flat single-row serving-size fallback —
    // matches prompt-45's "real stored portions first, generic list only when a food has none
    // at all" priority, reused here for the Food Database detail drawer's read-only display too.
    servings:
      f.portions && f.portions.length > 0
        ? f.portions.map((p) => ({ label: p.description, grams: p.grams }))
        : f.commonServings && f.commonServings.length > 0
          ? f.commonServings
          : [{ label: `${f.servingSize} ${f.servingUnit}`, grams: f.servingSize }],
    portions:
      f.portions && f.portions.length > 0
        ? f.portions.map((p) => ({ label: p.description, grams: p.grams }))
        : undefined,
    unitWeights: {
      cup: f.gramsPerCup ?? null,
      tbsp: f.gramsPerTbsp ?? null,
      tsp: f.gramsPerTsp ?? null,
      piece: f.gramsPerPiece ?? null,
      ml: f.gramsPerMl ?? null,
    },
    allergens: f.allergens ?? [],
    verified: f.verified ?? false,
    // Real values from the mealplans module (prompt-116): distinct plans referencing this food,
    // and the most recent updatedAt among them. A 0 here is a genuine "never used in a plan",
    // not the placeholder this used to be. `lastUsed` is an approximation — see planUsage.js.
    usedInPlans: f.usedInPlans ?? 0,
    lastUsed: f.lastUsed ? relativeTime(f.lastUsed) : "—",
    isFavorite: f.isFavorite ?? false,
    notes: f.notes ?? undefined,
    image: f.image ? { url: f.image.url, key: f.image.key } : null,
  };
}

// Popularity ordering (prompt-117) — two different questions, deliberately not merged into one
// "popularity" number: "usedInPlans" ranks by distinct meal plans containing the food (the Meal
// Plans add-item picker), "usedInRecipes" by distinct recipes using it as an ingredient (the
// New/Edit Recipe ingredient search). Omitted means the server's default createdAt-desc order,
// which is what Food Database's own page and every other caller keeps sending.
export type FoodSortBy = "usedInPlans" | "usedInRecipes";

interface FoodFilterParams {
  sortBy?: FoodSortBy;
  search?: string;
  category?: string;
  source?: FoodSource;
  verified?: boolean;
  // "Favorites" always means the requesting user's own favorites (scoped server-side by auth
  // token) — never a client-supplied user id.
  favorites?: boolean;
  // FDA %DV nutrient content claim filter (prompt-65) — e.g. { claimNutrient: "vitaminB5",
  // claimLevel: "good" }. Omitting claimLevel matches any qualifying level (high or good).
  claimNutrient?: string;
  claimLevel?: "high" | "good";
  // Plain numeric minimum, mg EPA+DHA per typical serving (prompt-67). Deliberately not part of
  // the claim filter above — omega-3 has no FDA Daily Value and no tier vocabulary.
  minEpaDhaMg?: number;
  // "Other"-group MAXIMUM: pick the nutrient ("oxalate" | "phytate"), then the ceiling in mg
  // per 100 g (prompt-99, generalized in prompt-100). Same reasoning as minEpaDhaMg — neither
  // nutrient has a Daily Value, so neither can be a High/Good Source claim — but a ceiling,
  // since the dietitian is looking for low-X foods. Per 100 g here, not per serving: it filters
  // the raw stored Food field. (The Meal Library's "Other" filter is per SERVING — see the note
  // on Recipe.oxalatePerServing in meals-api.ts for why the two bases differ.)
  //
  // Both are sent together or not at all; the backend applies nothing unless it has both, and
  // allowlists the nutrient name before using it as a field key.
  otherNutrient?: string;
  otherMaxMg?: number;
}

// Shared by fetchFoods and fetchFoodStats so the two never drift on how a category/source/
// verified/favorites filter gets mapped onto backend query params.
function buildFoodQuery(params?: FoodFilterParams & { page?: number; limit?: number }) {
  const qs = new URLSearchParams();
  if (params?.page) qs.set("page", String(params.page));
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.search) qs.set("search", params.search);
  if (params?.sortBy) qs.set("sortBy", params.sortBy);
  if (params?.source) qs.set("source", params.source);
  if (params?.verified) qs.set("verified", "true");
  if (params?.favorites) qs.set("favorites", "true");
  // FDA %DV claim filter (prompt-65) — level omitted means "any qualifying level".
  if (params?.claimNutrient) qs.set("claimNutrient", params.claimNutrient);
  if (params?.claimNutrient && params?.claimLevel) qs.set("claimLevel", params.claimLevel);
  if (params?.minEpaDhaMg) qs.set("minEpaDhaMg", String(params.minEpaDhaMg));
  // Sent as a pair — a nutrient with no ceiling, or a ceiling with no nutrient, is not a
  // filter. != null rather than truthiness on the amount: on a MAXIMUM, 0 is a meaningful
  // threshold ("none at all"), where on the minimum above a 0 would just be a no-op.
  if (params?.otherNutrient && params?.otherMaxMg != null) {
    qs.set("otherNutrient", params.otherNutrient);
    qs.set("otherMaxMg", String(params.otherMaxMg));
  }

  if (params?.category) {
    const backendCats = CATEGORY_REVERSE[params.category];
    if (backendCats) {
      qs.set("category", backendCats[0]);
    } else {
      qs.set("category", params.category);
    }
  }
  return qs.toString();
}

export async function fetchFoods(params?: {
  sortBy?: FoodSortBy;
  search?: string;
  category?: string;
  source?: FoodSource;
  verified?: boolean;
  favorites?: boolean;
  claimNutrient?: string;
  claimLevel?: "high" | "good";
  minEpaDhaMg?: number;
  otherNutrient?: string;
  otherMaxMg?: number;
  page?: number;
  limit?: number;
}): Promise<{ foods: FoodItem[]; total: number }> {
  const q = buildFoodQuery(params);
  const result = await api.get<APIListResult>(`/api/foods${q ? `?${q}` : ""}`);
  return {
    foods: result.foods.map(toFoodItem),
    total: result.total,
  };
}

// True counts matching the current search/category/source filter — from a dedicated backend
// aggregate (Food.countDocuments), NOT derived from whatever page fetchFoods happens to have
// loaded. The library already exceeds a single page's limit, so a client-side count over
// `foods` would silently freeze once the collection passed that size.
export async function fetchFoodStats(
  params?: FoodFilterParams,
): Promise<{ total: number; verified: number; lebanese: number }> {
  const q = buildFoodQuery(params);
  return api.get(`/api/foods/stats${q ? `?${q}` : ""}`);
}

// Raw (unmapped) shape for new-food-dialog.tsx's edit mode — deliberately NOT run through
// toFoodItem/mapCategory, since that mapping is lossy (e.g. backend "fruits" and "vegetables"
// both collapse to frontend "produce") and the edit form needs the exact original values to
// avoid silently rewriting a field the dietitian never touched.
export async function fetchFoodById(id: string): Promise<APIFood> {
  return api.get<APIFood>(`/api/foods/${id}`);
}

export interface CreateFoodPayload {
  name: string;
  arabicName?: string;
  brand?: string;
  category: FoodCategory;
  source: FoodSource;
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  sugar: number | null;
  sodium: number | null;
  servingSize: number;
  servingUnit: string;
  // All rows the dietitian entered in the "Common servings" list — not just the first one.
  commonServings?: ServingSize[];
  allergens?: string[];
  notes?: string | null;
  verified?: boolean;
  image?: { url: string; key: string } | null;
  // Sparse — only fields the dietitian actually filled in in the Micronutrients step need to
  // be present; omitted keys just stay null on the created document (schema default).
  micros?: Partial<Micronutrients>;
}

export async function createFood(
  data: CreateFoodPayload,
): Promise<{ food: FoodItem; unitWeightMatch: UnitWeightMatch | null }> {
  const backendCat = CATEGORY_TO_BACKEND[data.category] || data.category;
  const body = {
    name: data.name,
    nameAr: data.arabicName || undefined,
    brand: data.brand || undefined,
    category: backendCat,
    source: data.source,
    servingSize: data.servingSize,
    servingUnit: data.servingUnit,
    commonServings: data.commonServings,
    calories: data.kcal,
    protein: data.protein,
    carbs: data.carbs,
    fat: data.fat,
    fiber: data.fiber,
    sugar: data.sugar,
    sodium: data.sodium,
    allergens: data.allergens,
    notes: data.notes,
    verified: data.verified,
    image: data.image ?? undefined,
    ...data.micros,
  };
  const raw = await api.post<APIFood>("/api/foods", body);
  return { food: toFoodItem(raw), unitWeightMatch: raw.unitWeightMatch ?? null };
}

// Superset of the narrow set of fields the match-review actions (Apply/Clear/handleDone) have
// always sent, now also covering the full edit-food form. All backend-shaped field names
// (nameAr not arabicName, calories not kcal) since, unlike createFood, callers build this
// payload themselves rather than going through a translation layer here.
export interface UpdateFoodPayload extends Partial<Micronutrients> {
  name?: string;
  nameAr?: string;
  brand?: string;
  category?: string;
  source?: FoodSource;
  servingSize?: number;
  servingUnit?: string;
  commonServings?: ServingSize[];
  calories?: number;
  protein?: number;
  carbs?: number;
  fat?: number;
  fiber?: number;
  sugar?: number | null;
  sodium?: number | null;
  allergens?: string[];
  notes?: string | null;
  verified?: boolean;
  // null removes the photo; omitted leaves it unchanged.
  image?: { url: string; key: string } | null;
  gramsPerCup?: number | null;
  gramsPerTbsp?: number | null;
  gramsPerTsp?: number | null;
  gramsPerPiece?: number | null;
  gramsPerMl?: number | null;
  // Same "written by explicit Apply/Clear, never a normal form save" rule as gramsPerCup etc.
  portions?: { description: string; grams: number }[];
}

export async function updateFood(
  id: string,
  data: UpdateFoodPayload,
): Promise<{ food: FoodItem; unitWeightMatch: UnitWeightMatch | null }> {
  const raw = await api.patch<APIFood>(`/api/foods/${id}`, data);
  return { food: toFoodItem(raw), unitWeightMatch: raw.unitWeightMatch ?? null };
}

export async function deleteFood(id: string): Promise<void> {
  await api.delete(`/api/foods/${id}`);
}

// "Pin to quick-access" — scoped to the signed-in dietitian server-side (see food.model.js's
// favoritedBy). Both idempotent: favoriting an already-favorited food, or unfavoriting one that
// isn't, just returns the current state rather than erroring.
export async function addFavoriteFood(id: string): Promise<FoodItem> {
  const raw = await api.post<APIFood>(`/api/foods/${id}/favorite`, {});
  return toFoodItem(raw);
}

export async function removeFavoriteFood(id: string): Promise<FoodItem> {
  const raw = await api.delete<APIFood>(`/api/foods/${id}/favorite`);
  return toFoodItem(raw);
}

export interface BulkDeleteResult {
  deleted: { id: string; name: string }[];
  // Same in-use rule as single delete (foods.service.js's getFoodUsages) — never cascades or
  // orphans a reference, just skips that food and reports why.
  blocked: { id: string; name: string | null; usages: string[] }[];
  notFound: string[];
}

export async function bulkDeleteFoods(ids: string[]): Promise<BulkDeleteResult> {
  return api.post<BulkDeleteResult>("/api/foods/bulk-delete", { ids });
}


// The FDA Daily Value table, served by the backend (prompt-83) rather than duplicated here —
// nutrientClaims.js stays the single definition of these numbers for foods, recipes and plans.
// Static reference data: fetch it once and never refetch.
export interface DailyValueEntry {
  dv: number;
  unit: string;
  label: string;
}

export interface DailyValuesResponse {
  dailyValues: Record<string, DailyValueEntry>;
  highMinPct: number;
  goodMinPct: number;
}

export async function fetchDailyValues(): Promise<DailyValuesResponse> {
  return api.get<DailyValuesResponse>("/api/foods/daily-values");
}
