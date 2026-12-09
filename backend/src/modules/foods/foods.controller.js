import { asyncHandler } from "../../lib/asyncHandler.js";
import { DAILY_VALUES, HIGH_MIN_PCT, GOOD_MIN_PCT } from "./lib/nutrientClaims.js";
import * as foodsService from "./foods.service.js";
import * as portionsService from "../clients/portions.service.js";

export const listPortionSuggestions = asyncHandler(async (_req, res) => {
  res.json({ data: await portionsService.listPortionSuggestions() });
});

export const decidePortionSuggestion = asyncHandler(async (req, res) => {
  res.json({
    data: await portionsService.decidePortionSuggestion(req.validated.params.id, req.validated.body),
  });
});

export const create = asyncHandler(async (req, res) => {
  const { food, unitWeightMatch } = await foodsService.createFood(req.validated.body, req.user);
  // unitWeightMatch nested inside `data` (not a sibling key) so the frontend's generic
  // json.data-unwrapping `api` client carries it through automatically. food.toObject() is
  // needed here (unlike update's already-.lean() result) since Food.create() returns a live
  // Mongoose document, whose own .toJSON() would silently drop an ad-hoc extra property.
  const publicFood = foodsService.toPublicFood(food.toObject(), req.user._id);
  res.status(201).json({ data: { ...publicFood, unitWeightMatch } });
});

export const list = asyncHandler(async (req, res) => {
  const result = await foodsService.listFoods({ ...req.validated.query, userId: req.user._id });
  res.json({ data: result });
});

export const stats = asyncHandler(async (req, res) => {
  const result = await foodsService.getFoodsStats({ ...req.validated.query, userId: req.user._id });
  res.json({ data: result });
});

export const getOne = asyncHandler(async (req, res) => {
  const food = await foodsService.getFoodById(req.params.id, req.user._id);
  res.json({ data: food });
});

export const update = asyncHandler(async (req, res) => {
  const { food, unitWeightMatch } = await foodsService.updateFood(
    req.params.id,
    req.validated.body,
    req.user._id,
  );
  // food is already .lean() (plain object) here, so a direct spread is enough.
  res.json({ data: { ...food, unitWeightMatch } });
});

export const remove = asyncHandler(async (req, res) => {
  await foodsService.deleteFood(req.params.id);
  res.status(204).end();
});

export const bulkRemove = asyncHandler(async (req, res) => {
  const result = await foodsService.bulkDeleteFoods(req.validated.body.ids);
  res.json({ data: result });
});

export const addFavorite = asyncHandler(async (req, res) => {
  const food = await foodsService.addFavorite(req.params.id, req.user._id);
  res.json({ data: food });
});

export const removeFavorite = asyncHandler(async (req, res) => {
  const food = await foodsService.removeFavorite(req.params.id, req.user._id);
  res.json({ data: food });
});

export const usdaSearch = asyncHandler(async (req, res) => {
  const { q, limit, page, dataTypes } = req.validated.query;
  const { results, total } = await foodsService.searchUsda(q, { limit, page, dataTypes });
  res.json({ data: { results, total } });
});

export const usdaImport = asyncHandler(async (req, res) => {
  const { food, created } = await foodsService.importUsdaFood(req.validated.body.fdcId, req.user);
  // `food` is a lean plain object on the idempotent "already imported" path but a live
  // Mongoose document on the freshly-created path — normalize before stripping favoritedBy.
  const foodObj = typeof food.toObject === "function" ? food.toObject() : food;
  res.status(created ? 201 : 200).json({ data: foodsService.toPublicFood(foodObj, req.user._id) });
});

export const usdaDetails = asyncHandler(async (req, res) => {
  const details = await foodsService.previewUsdaFood(req.validated.params.fdcId);
  res.json({ data: details });
});

export const usdaImported = asyncHandler(async (req, res) => {
  const fdcIds = req.validated.query.fdcIds
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  const importedFdcIds = await foodsService.getImportedUsdaFdcIds(fdcIds);
  res.json({ data: { fdcIds: importedFdcIds } });
});

// The FDA Daily Values and the 21 CFR 101.54 thresholds, served rather than duplicated
// (prompt-83). nutrientClaims.js remains the single definition of these numbers for foods,
// recipes and now meal plans alike.
export const dailyValues = asyncHandler(async (_req, res) => {
  res.json({ data: { dailyValues: DAILY_VALUES, highMinPct: HIGH_MIN_PCT, goodMinPct: GOOD_MIN_PCT } });
});
