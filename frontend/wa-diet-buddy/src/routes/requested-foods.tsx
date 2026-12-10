import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BookOpen, Check, ChevronDown, Database, Link2, Search, Undo2, Utensils, X } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NewFoodDialog } from "@/components/new-food-dialog";
import { NewRecipeDialog } from "@/components/new-recipe-dialog";
import { fetchFoods } from "@/lib/foods-api";
import {
  decideRequestedFood,
  fetchRequestedFoods,
  type RequestedFood,
  type RequestedFoodDecision,
  type RequestedFoodStatusFilter,
} from "@/lib/requested-foods-api";
import type { ImportedRecipe } from "@/lib/recipe-import-api";

export const Route = createFileRoute("/requested-foods")({
  head: () => ({
    meta: [
      { title: "Requested foods — Nutria" },
      {
        name: "description",
        content: "Foods clients mentioned that are not in your Food Database or Meal Library yet.",
      },
    ],
  }),
  component: RequestedFoodsPage,
});

function timeAgo(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return `${Math.max(1, mins)} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

// An empty recipe that only carries the name: the New Recipe screen opens with it filled in.
function blankRecipeNamed(name: string): ImportedRecipe {
  return {
    source: { kind: "text" },
    verified: false,
    title: name,
    servings: 1,
    prepTime: 0,
    cookTime: 0,
    steps: [],
    photo: null,
    ingredients: [],
    siteNutrition: null,
    parser: "heuristic",
    warnings: [],
  };
}

function RequestedFoodsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<RequestedFoodStatusFilter>("pending");
  const [foodFor, setFoodFor] = useState<RequestedFood | null>(null);
  const [recipeFor, setRecipeFor] = useState<RequestedFood | null>(null);
  const [mergeFor, setMergeFor] = useState<RequestedFood | null>(null);

  const { data = [], isLoading } = useQuery({
    queryKey: ["requested-foods", tab],
    queryFn: () => fetchRequestedFoods(tab),
  });

  const decide = useMutation({
    mutationFn: (v: { id: string; decision: RequestedFoodDecision }) => decideRequestedFood(v.id, v.decision),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["requested-foods"] }),
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <>
      <PageHeader
        eyebrow="Nutrition"
        title="Requested foods"
        description="Foods your clients ate or asked about that are not in your Food Database or Meal Library. Nothing is added until you approve it."
      />

      <Tabs value={tab} onValueChange={(v) => setTab(v as RequestedFoodStatusFilter)} className="mb-5">
        <TabsList>
          <TabsTrigger value="pending">To review</TabsTrigger>
          <TabsTrigger value="done">Done</TabsTrigger>
        </TabsList>
      </Tabs>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : data.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          {tab === "pending"
            ? "Nothing to review. When a client mentions a food that is not in your library, it shows up here."
            : "Nothing here yet."}
        </Card>
      ) : (
        <div className="space-y-3">
          {data.map((r) => (
            <RequestedFoodCard
              key={r.id}
              item={r}
              busy={decide.isPending}
              onFood={() => setFoodFor(r)}
              onRecipe={() => setRecipeFor(r)}
              onMerge={() => setMergeFor(r)}
              onDismiss={() => decide.mutate({ id: r.id, decision: { action: "dismiss" } })}
              onRestore={() => decide.mutate({ id: r.id, decision: { action: "restore" } })}
            />
          ))}
        </div>
      )}

      {/* Add as a food: the normal Add Food screen, pre-filled with the assistant's guess. */}
      <NewFoodDialog
        open={!!foodFor}
        onOpenChange={(o) => {
          if (!o) setFoodFor(null);
        }}
        prefill={
          foodFor
            ? {
                name: foodFor.name,
                kcal: foodFor.estimate?.kcal,
                protein: foodFor.estimate?.protein,
                carbs: foodFor.estimate?.carbs,
                fat: foodFor.estimate?.fat,
                fiber: foodFor.estimate?.fiber,
                sugar: foodFor.estimate?.sugar,
                sodium: foodFor.estimate?.sodium,
              }
            : null
        }
        onCreated={(food) => {
          if (foodFor) decide.mutate({ id: foodFor.id, decision: { action: "added", type: "food", refId: food.id } });
          toast.success("Added to the Food Database");
        }}
      />

      {/* Add as a recipe: the normal New Recipe screen with the name filled in. */}
      <NewRecipeDialog
        open={!!recipeFor}
        onOpenChange={(o) => {
          if (!o) setRecipeFor(null);
        }}
        importData={recipeFor ? blankRecipeNamed(recipeFor.name) : null}
        onCreated={(recipe) => {
          if (recipeFor) decide.mutate({ id: recipeFor.id, decision: { action: "added", type: "recipe", refId: recipe.id } });
          toast.success("Added to the Meal Library");
        }}
      />

      <MergeDialog
        item={mergeFor}
        onClose={() => setMergeFor(null)}
        onPick={(foodId) => {
          if (!mergeFor) return;
          decide.mutate(
            { id: mergeFor.id, decision: { action: "merge", refId: foodId } },
            {
              onSuccess: () => {
                toast.success("Saved. Clients who ask for it by this name will now find that food.");
                setMergeFor(null);
              },
            },
          );
        }}
      />
    </>
  );
}

function RequestedFoodCard({
  item,
  busy,
  onFood,
  onRecipe,
  onMerge,
  onDismiss,
  onRestore,
}: {
  item: RequestedFood;
  busy: boolean;
  onFood: () => void;
  onRecipe: () => void;
  onMerge: () => void;
  onDismiss: () => void;
  onRestore: () => void;
}) {
  const mentions = item.ateCount + item.askedCount;
  const e = item.estimate;
  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold capitalize">{item.name}</h3>
            <Badge variant={item.kind === "ate" ? "default" : "secondary"}>
              {item.kind === "ate" ? "Ate it" : "Only asked"}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Mentioned {mentions} {mentions === 1 ? "time" : "times"} by {item.clientCount}{" "}
            {item.clientCount === 1 ? "client" : "clients"}
            {item.ateCount > 0 && item.askedCount > 0 ? ` (${item.ateCount} ate, ${item.askedCount} asked)` : ""}
            {" · "}last {timeAgo(item.lastAt)}
            {item.typicalGrams ? ` · clients gave ${item.typicalGrams} g` : ""}
          </p>
          {e && e.kcal != null && (
            <p className="text-xs">
              <span className="font-medium">AI guess per 100 g:</span> {Math.round(e.kcal)} kcal
              {e.protein != null ? ` · P ${e.protein} g` : ""}
              {e.carbs != null ? ` · C ${e.carbs} g` : ""}
              {e.fat != null ? ` · F ${e.fat} g` : ""}
              <span className="text-muted-foreground"> — pre-filled for you to check, not verified</span>
            </p>
          )}
          {item.status !== "pending" && (
            <p className="text-xs text-muted-foreground">
              {item.status === "added" && item.result?.type === "food" && `Added to the Food Database as "${item.result.refName ?? item.name}"`}
              {item.status === "added" && item.result?.type === "recipe" && `Added to the Meal Library as "${item.result.refName ?? item.name}"`}
              {item.status === "merged" && `Same as "${item.result?.refName ?? "an existing food"}"`}
              {item.status === "dismissed" && "Dismissed"}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {item.status === "pending" ? (
            <>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" disabled={busy}>
                    <Check className="mr-1 size-3.5" />
                    Add
                    <ChevronDown className="ml-1 size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={onFood}>
                    <Database className="mr-2 size-4" />
                    As a food (Food Database)
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onRecipe}>
                    <BookOpen className="mr-2 size-4" />
                    As a recipe (Meal Library)
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button size="sm" variant="outline" disabled={busy} onClick={onMerge}>
                <Link2 className="mr-1 size-3.5" />
                Same as a food I have
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={onDismiss}>
                <X className="mr-1 size-3.5" />
                Dismiss
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" disabled={busy} onClick={onRestore}>
              <Undo2 className="mr-1 size-3.5" />
              Put back
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

// "Same as a food I already have": pick the existing food. The requested name becomes another name
// for that food, so the next client who writes it is matched.
function MergeDialog({
  item,
  onClose,
  onPick,
}: {
  item: RequestedFood | null;
  onClose: () => void;
  onPick: (foodId: string) => void;
}) {
  const [q, setQ] = useState("");
  const term = q.trim();
  const { data, isFetching } = useQuery({
    queryKey: ["requested-foods", "merge-search", term],
    queryFn: () => fetchFoods({ search: term, limit: 12 }),
    enabled: !!item && term.length >= 2,
  });

  return (
    <Dialog
      open={!!item}
      onOpenChange={(o) => {
        if (!o) {
          setQ("");
          onClose();
        }
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Which food is “{item?.name}”?</DialogTitle>
          <DialogDescription>
            Pick the food you already have. Clients who write this name will then be matched to it.
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            autoFocus
            className="pl-8"
            placeholder="Search your Food Database"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <ul className="max-h-72 divide-y divide-border overflow-y-auto">
          {term.length < 2 ? (
            <li className="py-3 text-sm text-muted-foreground">Type at least 2 letters.</li>
          ) : isFetching ? (
            <li className="py-3 text-sm text-muted-foreground">Searching…</li>
          ) : (data?.foods ?? []).length === 0 ? (
            <li className="py-3 text-sm text-muted-foreground">No food found.</li>
          ) : (
            (data?.foods ?? []).map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-3 py-2 text-left text-sm hover:bg-muted/50"
                  onClick={() => onPick(f.id)}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Utensils className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{f.name}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">{Math.round(f.macros.kcal)} kcal / 100 g</span>
                </button>
              </li>
            ))
          )}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
