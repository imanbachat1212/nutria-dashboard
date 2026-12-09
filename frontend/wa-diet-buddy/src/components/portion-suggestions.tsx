import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, X } from "lucide-react";

import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

// Portions that clients reliably eat (learned by the WhatsApp coach), offered to the dietitian to add to a
// food in the library so every client benefits. Hidden when there is nothing to review.
interface PortionSuggestion {
  id: string;
  clientName: string;
  foodId: string | null;
  foodName: string;
  grams: number;
  count: number;
  lastAt: string;
}

export function PortionSuggestions() {
  const qc = useQueryClient();
  const { data = [] } = useQuery({
    queryKey: ["foods", "portion-suggestions"],
    queryFn: () => api.get<PortionSuggestion[]>("/api/foods/portion-suggestions"),
  });

  const decide = useMutation({
    mutationFn: (v: { id: string; accept: boolean; description?: string }) =>
      api.post(`/api/foods/portion-suggestions/${v.id}`, {
        accept: v.accept,
        ...(v.description ? { description: v.description } : {}),
      }),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ["foods"] });
      toast.success(v.accept ? "Portion added to the food" : "Suggestion dismissed");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (data.length === 0) return null;

  return (
    <Card className="mb-6 p-4">
      <h3 className="text-sm font-semibold">Suggested portions from clients</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">
        These clients eat the same amount every time. Adding it saves a ready-made portion on the food.
      </p>
      <ul className="mt-3 divide-y divide-border">
        {data.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-3 py-2 text-sm">
            <span>
              <span className="font-medium">{s.foodName}</span> · {s.grams} g
              <span className="text-muted-foreground">
                {" "}
                — {s.clientName}, {s.count}×
              </span>
            </span>
            <span className="flex gap-1.5">
              <Button
                size="sm"
                variant="outline"
                disabled={decide.isPending}
                onClick={() =>
                  decide.mutate({ id: s.id, accept: true, description: `1 usual portion (${s.grams} g)` })
                }
              >
                <Check className="mr-1 size-3.5" />
                Add to food
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={decide.isPending}
                onClick={() => decide.mutate({ id: s.id, accept: false })}
              >
                <X className="mr-1 size-3.5" />
                Dismiss
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
