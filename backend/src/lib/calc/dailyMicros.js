import Food from "../../modules/foods/food.model.js";
import { MICRO_FIELDS, addMicronutrients, finalizeMicronutrients } from "./recipeMacros.js";

// Vitamin/mineral totals for what a client logged in a day.
//
// Honest by construction: only items linked to a food in the database (item.food) with a weight can
// contribute, and only for nutrients that food actually reports (null is "unknown", never zero).
// The result says how much of the day it could see (coverage), so a reader never mistakes a partial
// sum for the whole day. Per-100 g values, scaled by grams / 100 - the same factor recipeMacros uses.

// Units the Food model stores each micronutrient in (see food.model.js and dri.js).
export const MICRO_UNITS = {
  vitaminA: "mcg", vitaminC: "mg", vitaminD: "mcg", vitaminE: "mg", vitaminK: "mcg",
  vitaminB1: "mg", vitaminB2: "mg", vitaminB3: "mg", vitaminB5: "mg", vitaminB6: "mg",
  vitaminB12: "mcg", folate: "mcg",
  calcium: "mg", copper: "mg", iron: "mg", magnesium: "mg", manganese: "mg",
  phosphorus: "mg", potassium: "mg", selenium: "mcg", zinc: "mg", sodium: "mg",
};

const round = (v) => Math.round(v * 10) / 10;

/**
 * entries: meal journal entries (rejected ones already excluded), lean, with items [{food, grams}].
 * driTargets: the client's stored DRI targets (or null).
 */
export async function computeDailyMicros(entries, driTargets) {
  const items = (entries || []).flatMap((e) => e.items || []);
  const weighed = items.filter((i) => Number(i.grams) > 0);
  const ids = [...new Set(weighed.map((i) => i.food).filter(Boolean).map(String))];
  const fields = [...new Set([...MICRO_FIELDS, "sodium", "vitaminASourceUnit", "vitaminDSourceUnit"])];
  const foods = ids.length ? await Food.find({ _id: { $in: ids } }).select(fields.join(" ")).lean() : [];
  const byId = new Map(foods.map((f) => [String(f._id), f]));

  const totals = {};
  const seen = {};
  let linked = 0;
  for (const it of weighed) {
    const food = it.food ? byId.get(String(it.food)) : null;
    if (!food) continue;
    linked += 1;
    // Branded USDA foods can report vitamin A / D in IU, which is not interchangeable with mcg by a
    // fixed factor: leave those out rather than mix units.
    const usable = { ...food };
    if (food.vitaminASourceUnit === "iu") usable.vitaminA = null;
    if (food.vitaminDSourceUnit === "iu") usable.vitaminD = null;
    addMicronutrients(totals, seen, usable, Number(it.grams) / 100);
  }
  const values = finalizeMicronutrients(totals, seen);

  const nutrients = [];
  for (const field of Object.keys(MICRO_UNITS)) {
    const v = values[field];
    if (v == null) continue;
    const target = driTargets && driTargets[field] != null ? Number(driTargets[field]) : null;
    nutrients.push({
      key: field,
      unit: MICRO_UNITS[field],
      amount: round(v),
      target,
      pct: target > 0 ? Math.round((v / target) * 100) : null,
    });
  }

  return {
    nutrients,
    // How much of the day this covers: items linked to a database food / all weighed items.
    itemsCounted: weighed.length,
    itemsWithFoodData: linked,
    coveragePct: weighed.length ? Math.round((linked / weighed.length) * 100) : null,
  };
}
