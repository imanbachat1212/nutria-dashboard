import { asyncHandler } from "../../lib/asyncHandler.js";
import * as service from "./requested-foods.service.js";

export const list = asyncHandler(async (req, res) => {
  res.json({ data: await service.listRequestedFoods(req.validated.query) });
});

export const count = asyncHandler(async (_req, res) => {
  res.json({ data: { pending: await service.countPending() } });
});

export const decide = asyncHandler(async (req, res) => {
  res.json({ data: await service.decideRequestedFood(req.validated.params.id, req.validated.body) });
});
