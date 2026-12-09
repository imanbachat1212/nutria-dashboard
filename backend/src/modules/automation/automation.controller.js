import { asyncHandler } from "../../lib/asyncHandler.js";
import * as automationService from "./automation.service.js";

export const clientContext = asyncHandler(async (req, res) => {
  const data = await automationService.getClientContext({ phone: req.validated.query.phone });
  res.json({ data });
});

export const foodLookup = asyncHandler(async (req, res) => {
  const data = await automationService.lookupFoods(req.validated.query);
  res.json({ data });
});

export const mealLookup = asyncHandler(async (req, res) => {
  const data = await automationService.lookupMeals(req.validated.query);
  res.json({ data });
});

export const recentMessages = asyncHandler(async (req, res) => {
  const data = await automationService.getRecentMessages(req.validated.query);
  res.json({ data });
});

export const quotedMessage = asyncHandler(async (req, res) => {
  const data = await automationService.getQuotedMessage(req.validated.query);
  res.json({ data });
});
