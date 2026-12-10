import { api } from "@/lib/api";

// Foods clients mentioned on WhatsApp that are in neither the Food Database nor the Meal Library.
export interface RequestedFood {
  id: string;
  name: string;
  ateCount: number;
  askedCount: number;
  clientCount: number;
  // "ate" when at least one client said they ate it, otherwise "asked".
  kind: "ate" | "asked";
  typicalGrams: number | null;
  gramSamples: number[];
  // The assistant's per-100 g guess. A starting point only - the dietitian checks it before saving.
  estimate: {
    kcal?: number;
    protein?: number;
    carbs?: number;
    fat?: number;
    fiber?: number;
    sugar?: number;
    sodium?: number;
  } | null;
  lastText: string | null;
  firstAt: string;
  lastAt: string;
  status: "pending" | "added" | "merged" | "dismissed";
  result: { type: "food" | "recipe" | "existing"; ref: string | null; refName: string | null; decidedAt: string | null } | null;
}

export type RequestedFoodStatusFilter = "pending" | "done";

export async function fetchRequestedFoods(status: RequestedFoodStatusFilter): Promise<RequestedFood[]> {
  if (status === "pending") return api.get<RequestedFood[]>("/api/requested-foods?status=pending");
  const all = await api.get<RequestedFood[]>("/api/requested-foods?status=all");
  return all.filter((r) => r.status !== "pending");
}

export async function fetchPendingRequestedCount(): Promise<number> {
  const r = await api.get<{ pending: number }>("/api/requested-foods/count");
  return r.pending;
}

export type RequestedFoodDecision =
  | { action: "dismiss" }
  | { action: "restore" }
  | { action: "added"; type: "food" | "recipe"; refId: string }
  | { action: "merge"; refId: string };

export function decideRequestedFood(id: string, decision: RequestedFoodDecision): Promise<RequestedFood> {
  return api.post<RequestedFood>(`/api/requested-foods/${id}/decision`, decision);
}
