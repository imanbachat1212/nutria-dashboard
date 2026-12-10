import { z } from "zod";

export const listRequestedFoodsSchema = z.object({
  query: z.object({ status: z.enum(["pending", "added", "merged", "dismissed", "all"]).default("pending") }),
});

export const decideRequestedFoodSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    action: z.enum(["dismiss", "restore", "added", "merge"]),
    type: z.enum(["food", "recipe"]).optional(),
    refId: z.string().optional(),
  }),
});
