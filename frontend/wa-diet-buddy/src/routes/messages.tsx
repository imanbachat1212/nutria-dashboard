import { useEffect, useMemo, useRef, useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Search,
  Send,
  Sparkles,
  UserCircle2,
  Check,
  Clock,
  Image as ImageIcon,
  FileText,
  AlertCircle,
  Play,
  PanelRightOpen,
  ExternalLink,
  Plus,
  Pencil,
  Trash2,
  Zap,
  RotateCcw,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  fetchConversations,
  fetchThread,
  fetchMessagesStatus,
  fetchQuickReplies,
  createQuickReply,
  updateQuickReply,
  deleteQuickReply,
  fillQuickReply,
  resolveAttention,
  sendMessage,
  setAiAutopilot,
  useThreadFormatters,
  type ChatMessage,
  type ConversationSummary,
  type Thread,
  type QuickReply,
  markConversationRead,
} from "@/lib/messages-api";

// Live data refresh (prompt-96). Polling, not websockets: nothing in this stack carries a
// socket today, n8n writes messages over plain HTTP, and a dietitian reading a thread tolerates
// a few seconds of lag. refetchOnWindowFocus does most of the real work — she alt-tabs back
// from WhatsApp far more often than she sits watching an idle inbox.
const POLL_MS = 15_000;

export const Route = createFileRoute("/messages")({
  head: () => ({
    meta: [
      { title: "Messages — Nutria" },
      {
        name: "description",
        content: "Unified WhatsApp inbox for clients and leads, with AI autopilot oversight.",
      },
    ],
  }),
  component: MessagesPage,
});

type FilterKey = "all" | "needs" | "unread" | "leads";

/** How a conversation stands, for grouping and for the chip on its row. */
type ConvState = "failed" | "needs" | "ai" | "none";

// An inbound message the AI has not answered after this long means the AI failed or is stuck.
const STALE_AI_MS = 10 * 60 * 1000;

function conversationState(c: ConversationSummary, now: number): ConvState {
  // The last thing sent from the dashboard never reached WhatsApp.
  if (c.lastDirection === "out" && c.lastStatus === "failed") return "failed";
  // The client spoke last and nobody has answered: autopilot is off (it is on Sura), or it is on
  // but has stayed silent for too long.
  if (
    c.lastDirection === "in" &&
    (!c.aiAutopilot || now - new Date(c.lastAtIso).getTime() > STALE_AI_MS)
  )
    return "needs";
  if (c.lastAuthor === "ai" && c.aiAutopilot) return "ai";
  return "none";
}

/** Re-renders on an interval so "x minutes ago" and the 24h window stay current. */
function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/**
 * The conversation badge. The backend sends either "Lead" or the client's first serviceType
 * ("diet" / "gym" / "classes") — see messages.service.js — so both vocabularies already have
 * translations. Anything unrecognised is shown verbatim rather than swallowed.
 */
function useConversationTag() {
  const { t } = useTranslation(["messages", "clients"]);
  return (tag: string | null) => {
    if (!tag) return null;
    if (tag === "Lead") return t("messages:tag.Lead");
    if (["diet", "gym", "classes"].includes(tag)) return t(`clients:serviceType.${tag}`);
    return tag;
  };
}

function StateChip({ state }: { state: ConvState }) {
  const { t } = useTranslation("messages");
  if (state === "none") return null;
  const styles: Record<Exclude<ConvState, "none">, string> = {
    failed: "border-destructive/30 bg-destructive/10 text-destructive",
    needs: "border-warning/30 bg-warning/15 text-warning",
    ai: "border-primary/20 bg-primary/5 text-primary",
  };
  return (
    <Badge
      variant="outline"
      className={cn("h-4 gap-0.5 px-1.5 text-[10px] font-normal", styles[state])}
    >
      {state === "ai" ? (
        <Sparkles className="h-2.5 w-2.5" />
      ) : (
        <AlertCircle className="h-2.5 w-2.5" />
      )}
      {t(`state.${state}`)}
    </Badge>
  );
}

function MessagesPage() {
  const { t } = useTranslation(["messages", "common"]);
  const { ago } = useThreadFormatters();
  const conversationTag = useConversationTag();
  const now = useNow();
  const [filter, setFilter] = useState<FilterKey>("all");
  const [search, setSearch] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [showContext, setShowContext] = useState(true);
  // Full-width chat: hides the inbox list, the contact panel and the page header so the thread
  // gets the whole page. Esc leaves it.
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    if (!focus) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFocus(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus]);

  const { data: all = [], isLoading } = useQuery({
    queryKey: ["messages", "conversations"],
    queryFn: fetchConversations,
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  });

  const { data: status } = useQuery({
    queryKey: ["messages", "status"],
    queryFn: fetchMessagesStatus,
    refetchInterval: POLL_MS,
  });

  // Select the newest thread once the list arrives, and recover if the selected one disappears.
  useEffect(() => {
    if (!all.length) return;
    if (!activeId || !all.some((c) => c.id === activeId)) setActiveId(all[0].id);
  }, [all, activeId]);

  const states = useMemo(() => {
    const m = new Map<string, ConvState>();
    for (const c of all) m.set(c.id, conversationState(c, now));
    return m;
  }, [all, now]);

  const counts = useMemo(
    () => ({
      needs: all.filter((c) => {
        const s = states.get(c.id);
        return s === "needs" || s === "failed" || c.attentionCount > 0;
      }).length,
      unread: all.filter((c) => c.unread > 0).length,
      leads: all.filter((c) => c.kind === "lead").length,
    }),
    [all, states],
  );

  const conversations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all
      .filter((c) => {
        const s = states.get(c.id);
        if (filter === "needs" && s !== "needs" && s !== "failed" && c.attentionCount === 0)
          return false;
        if (filter === "unread" && c.unread === 0) return false;
        if (filter === "leads" && c.kind !== "lead") return false;
        if (
          q &&
          !c.name.toLowerCase().includes(q) &&
          !c.phone.replace(/\s/g, "").includes(q.replace(/\s/g, "")) &&
          !c.lastSnippet.toLowerCase().includes(q)
        )
          return false;
        return true;
      })
      .sort((a, b) => b.lastAtIso.localeCompare(a.lastAtIso));
  }, [all, filter, search, states]);

  const active = all.find((c) => c.id === activeId) ?? null;

  return (
    <div className="flex h-[calc(100vh-7rem)] flex-col">
      {!focus && (
        <PageHeader
          eyebrow={t("messages:eyebrow")}
          title={t("messages:title")}
          description={t("messages:description")}
          className="pb-4"
          actions={
            counts.needs === 0 && counts.unread === 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs text-muted-foreground">
                <Check className="h-3.5 w-3.5 text-success" />
                {t("messages:summary.clear")}
              </span>
            ) : (
              <>
                {counts.needs > 0 && (
                  <button
                    type="button"
                    onClick={() => setFilter("needs")}
                    className="inline-flex items-center gap-1.5 rounded-full border border-warning/30 bg-warning/15 px-3 py-1 text-xs font-medium text-warning transition-colors hover:bg-warning/25"
                  >
                    <AlertCircle className="h-3.5 w-3.5" />
                    {t("messages:summary.needs", { count: counts.needs })}
                  </button>
                )}
                {counts.unread > 0 && (
                  <button
                    type="button"
                    onClick={() => setFilter("unread")}
                    className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/20"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                    {t("messages:summary.unread", { count: counts.unread })}
                  </button>
                )}
              </>
            )
          }
        />
      )}

      {/* Only shown when replies typed here genuinely cannot reach WhatsApp. */}
      {!focus && status && !status.outboundConfigured && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {t("messages:banner.outboundOff")}
        </div>
      )}

      <div
        className={cn(
          "grid flex-1 min-h-0 gap-4",
          focus ? "grid-cols-1" : "grid-cols-[340px_1fr] xl:grid-cols-[340px_1fr_300px]",
        )}
      >
        {/* Inbox */}
        {!focus && (
          <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-soft">
            <div className="space-y-3 border-b border-border p-3">
              <div className="relative">
                <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("messages:searchPlaceholder")}
                  className="ps-9"
                />
              </div>
              <Tabs value={filter} onValueChange={(v) => setFilter(v as FilterKey)}>
                <TabsList className="grid h-9 w-full grid-cols-4">
                  <TabsTrigger value="all" className="text-[11px]">
                    {t("messages:views.all")}
                  </TabsTrigger>
                  <TabsTrigger value="needs" className="gap-1 text-[11px]">
                    <span className="truncate">{t("messages:views.needs")}</span>
                    {counts.needs > 0 && (
                      <span className="rounded-full bg-warning px-1.5 text-[10px] text-warning-foreground">
                        {counts.needs}
                      </span>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="unread" className="gap-1 text-[11px]">
                    <span className="truncate">{t("messages:views.unread")}</span>
                    {counts.unread > 0 && (
                      <span className="rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">
                        {counts.unread}
                      </span>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="leads" className="text-[11px]">
                    {t("messages:views.leads")}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </div>

            <ScrollArea className="flex-1">
              <ul className="divide-y divide-border/60">
                {conversations.map((c) => {
                  const st = states.get(c.id) ?? "none";
                  const urgent = st === "needs" || st === "failed";
                  const prefix =
                    c.lastDirection === "out"
                      ? `${c.lastAuthor === "ai" ? t("messages:snippet.ai") : t("messages:snippet.you")}: `
                      : "";
                  return (
                    <li key={c.id}>
                      <button
                        onClick={() => setActiveId(c.id)}
                        className={cn(
                          "w-full border-s-2 border-s-transparent px-3 py-3 text-start transition-colors hover:bg-muted/60",
                          urgent && "bg-warning/5",
                          c.id === activeId && "border-s-primary bg-muted/70",
                        )}
                      >
                        <div className="flex items-start gap-3">
                          <div className="relative shrink-0">
                            <Avatar className="h-10 w-10">
                              <AvatarFallback className="bg-accent text-xs font-semibold text-accent-foreground">
                                {c.avatarInitials}
                              </AvatarFallback>
                            </Avatar>
                            {c.unread > 0 && (
                              <span className="absolute -end-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-card bg-primary" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={cn(
                                  "truncate text-sm",
                                  c.unread > 0 ? "font-semibold" : "font-medium",
                                )}
                              >
                                {c.name}
                              </span>
                              <span
                                className={cn(
                                  "shrink-0 text-[11px]",
                                  c.unread > 0
                                    ? "font-medium text-primary"
                                    : "text-muted-foreground",
                                )}
                              >
                                {ago(c.lastAtIso)}
                              </span>
                            </div>
                            <div className="mt-0.5 flex items-center justify-between gap-2">
                              <p
                                className={cn(
                                  "truncate text-xs",
                                  c.unread > 0 ? "text-foreground" : "text-muted-foreground",
                                )}
                              >
                                {prefix}
                                {c.lastSnippet}
                              </p>
                              {c.unread > 0 && (
                                <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[10px] font-medium text-primary-foreground">
                                  {c.unread}
                                </span>
                              )}
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              <Badge
                                variant="outline"
                                className={cn(
                                  "h-4 px-1.5 text-[10px] font-normal",
                                  c.kind === "lead"
                                    ? "border-chart-1/40 bg-chart-1/10 text-chart-1"
                                    : "border-primary/30 bg-primary/5 text-primary",
                                )}
                              >
                                {conversationTag(c.tag)}
                              </Badge>
                              <StateChip state={st} />
                              {c.attentionCount > 0 && (
                                <Badge
                                  variant="outline"
                                  className="h-4 gap-0.5 border-warning/30 bg-warning/15 px-1.5 text-[10px] font-normal text-warning"
                                >
                                  <AlertCircle className="h-2.5 w-2.5" />
                                  {t("messages:attention.badge", { count: c.attentionCount })}
                                </Badge>
                              )}
                            </div>
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
                {conversations.length === 0 && (
                  <li className="p-8 text-center text-sm text-muted-foreground">
                    {isLoading ? t("messages:list.loading") : t("messages:list.empty")}
                  </li>
                )}
              </ul>
            </ScrollArea>
          </div>
        )}

        {/* Thread */}
        {active ? (
          <ConversationThread
            summary={active}
            draft={draft}
            onDraft={setDraft}
            onToggleContext={() => setShowContext((s) => !s)}
            focused={focus}
            onToggleFocus={() => setFocus((f) => !f)}
          />
        ) : (
          <div className="flex min-h-0 items-center justify-center rounded-xl border border-border bg-card text-sm text-muted-foreground shadow-soft">
            {isLoading ? t("common:state.loading") : t("messages:list.noneSelected")}
          </div>
        )}

        {/* Context */}
        {!focus && showContext && active && <ContextPanel conversation={active} />}
      </div>
    </div>
  );
}

function QuickReplyManager({
  open,
  onOpenChange,
  replies,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  replies: QuickReply[];
}) {
  const { t } = useTranslation("messages");
  const qc = useQueryClient();
  const [editingId, setEditingId] = useState<string | "new" | null>(null);
  const [label, setLabel] = useState("");
  const [text, setText] = useState("");

  const refresh = () => qc.invalidateQueries({ queryKey: ["messages", "quick-replies"] });

  const startEdit = (q: QuickReply | null) => {
    setEditingId(q ? q.id : "new");
    setLabel(q?.label ?? "");
    setText(q?.text ?? "");
  };

  const saveMutation = useMutation({
    mutationFn: () =>
      editingId === "new"
        ? createQuickReply({ label: label.trim(), text: text.trim() })
        : updateQuickReply(editingId!, { label: label.trim(), text: text.trim() }),
    onSuccess: () => {
      refresh();
      setEditingId(null);
      toast.success(t("quickReplies.saved"));
    },
    onError: (err: Error) => toast.error(err.message || t("quickReplies.failed")),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteQuickReply(id),
    onSuccess: () => {
      refresh();
      toast.success(t("quickReplies.deleted"));
    },
    onError: (err: Error) => toast.error(err.message || t("quickReplies.failed")),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) setEditingId(null);
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("quickReplies.title")}</DialogTitle>
          <DialogDescription>{t("quickReplies.description")}</DialogDescription>
        </DialogHeader>

        <div className="max-h-64 space-y-2 overflow-y-auto pe-1">
          {replies.length === 0 && (
            <p className="py-4 text-center text-sm text-muted-foreground">
              {t("quickReplies.empty")}
            </p>
          )}
          {replies.map((q) => (
            <div
              key={q.id}
              className={cn(
                "flex items-start gap-2 rounded-lg border border-border p-2.5",
                editingId === q.id && "border-primary/40 bg-primary/5",
              )}
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{q.label}</p>
                <p className="line-clamp-2 whitespace-pre-wrap text-xs text-muted-foreground">
                  {q.text}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0"
                aria-label={t("quickReplies.edit")}
                onClick={() => startEdit(q)}
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
                aria-label={t("quickReplies.delete")}
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(q.id)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </div>

        {editingId ? (
          <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                {t("quickReplies.label")}
              </label>
              <Input
                value={label}
                maxLength={40}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t("quickReplies.labelPlaceholder")}
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-muted-foreground">
                  {t("quickReplies.text")}
                </label>
                <button
                  type="button"
                  className="text-[11px] text-primary hover:underline"
                  onClick={() =>
                    setText((v) => `${v}${v && !v.endsWith(" ") ? " " : ""}{{firstName}}`)
                  }
                >
                  {t("quickReplies.insertName")}
                </button>
              </div>
              <Textarea
                value={text}
                maxLength={1000}
                rows={3}
                onChange={(e) => setText(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setEditingId(null)}>
                {t("quickReplies.cancel")}
              </Button>
              <Button
                size="sm"
                disabled={!label.trim() || !text.trim() || saveMutation.isPending}
                onClick={() => saveMutation.mutate()}
              >
                {t("quickReplies.save")}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => startEdit(null)}
          >
            <Plus className="h-3.5 w-3.5" />
            {t("quickReplies.add")}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ConversationThread({
  summary,
  draft,
  onDraft,
  onToggleContext,
  focused,
  onToggleFocus,
}: {
  summary: ConversationSummary;
  draft: string;
  onDraft: (v: string) => void;
  onToggleContext: () => void;
  focused: boolean;
  onToggleFocus: () => void;
}) {
  const { t } = useTranslation(["messages", "common"]);
  const { day: formatDay } = useThreadFormatters();
  const conversationTag = useConversationTag();
  const qc = useQueryClient();
  const [manageOpen, setManageOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const { data: thread } = useQuery({
    queryKey: ["messages", "thread", summary.id],
    queryFn: () => fetchThread(summary.id),
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  });

  const { data: quickReplies = [] } = useQuery({
    queryKey: ["messages", "quick-replies"],
    queryFn: fetchQuickReplies,
    staleTime: 5 * 60_000,
  });

  // The list already knows the flag, so the toggle renders correctly before the thread loads.
  const conversation: Thread | ConversationSummary = thread ?? summary;
  const autopilot = thread?.aiAutopilot ?? summary.aiAutopilot;
  const firstName = summary.name.split(" ")[0] ?? "";

  // Persisted, not local state — the mock's toggle reset on reload. Optimistic so the switch
  // moves under the finger; both queries are invalidated after so the server value wins.
  const autopilotMutation = useMutation({
    mutationFn: (next: boolean) => setAiAutopilot(summary.id, next),
    onMutate: async (next: boolean) => {
      await qc.cancelQueries({ queryKey: ["messages", "thread", summary.id] });
      const prev = qc.getQueryData<Thread>(["messages", "thread", summary.id]);
      if (prev) qc.setQueryData(["messages", "thread", summary.id], { ...prev, aiAutopilot: next });
      return { prev };
    },
    onError: (err: Error, _next, ctx) => {
      if (ctx?.prev) qc.setQueryData(["messages", "thread", summary.id], ctx.prev);
      toast.error(err.message || "Couldn't change AI autopilot");
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["messages"] });
      // The flag lives on the Client, so anything showing client data is now stale too.
      qc.invalidateQueries({ queryKey: ["clients"] });
    },
  });

  const sendMutation = useMutation({
    mutationFn: (body: string) => sendMessage(summary.id, body),
    onSuccess: (res, body) => {
      // Only clear the box for what was typed; a resend of an older message must not wipe a
      // draft she is in the middle of writing.
      if (body === draft.trim()) onDraft("");
      qc.invalidateQueries({ queryKey: ["messages"] });
      // The message is stored either way; only delivery can fail. Saying so beats a silent
      // success on a message the client never received.
      if (res.delivered) toast.success(t("messages:thread.sentToast"));
      else
        toast.error(
          t("messages:thread.notDeliveredToast", {
            // The server's own error text, shown as the server sends it.
            reason: res.error ?? t("messages:thread.n8nUnreachable"),
          }),
        );
    },
    onError: (err: Error) => toast.error(err.message || t("messages:thread.sendFailed")),
  });

  const resolveMutation = useMutation({
    mutationFn: (messageId: string) => resolveAttention(messageId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["messages"] });
      toast.success(t("messages:attention.handledToast"));
    },
    onError: (err: Error) => toast.error(err.message || t("messages:attention.handledFailed")),
  });

  // Opening a thread marks it read, so its unread badge clears. Only while the tab is actually
  // visible: a dashboard left open in a background tab must not silently "read" new messages.
  const [tabVisible, setTabVisible] = useState(
    typeof document === "undefined" || document.visibilityState === "visible",
  );
  useEffect(() => {
    const onChange = () => setTabVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  const markReadMutation = useMutation({
    mutationFn: () => markConversationRead(summary.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["messages", "conversations"] }),
  });
  useEffect(() => {
    if (tabVisible && summary.unread > 0 && !markReadMutation.isPending) markReadMutation.mutate();
    // Re-runs when a new inbound message raises the count while the thread is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary.id, summary.unread, tabVisible]);

  const messages = thread?.messages ?? [];

  // Keep the newest message in view: when a thread opens and whenever a new one arrives.
  const lastMessageId = messages[messages.length - 1]?.id;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [summary.id, lastMessageId]);

  // Group by day
  const grouped = useMemo(() => {
    const map = new Map<string, ChatMessage[]>();
    for (const m of messages) {
      const day = formatDay(m.at);
      if (!map.has(day)) map.set(day, []);
      map.get(day)!.push(m);
    }
    return Array.from(map.entries());
    // The map KEY is the formatted day label, so a language switch has to rebuild these groups
    // or the date separators keep the old language.
  }, [messages, formatDay]);

  const insertQuickReply = (q: QuickReply) => {
    const filled = fillQuickReply(q.text, firstName);
    onDraft(draft.trim() ? `${draft.trimEnd()}\n${filled}` : filled);
  };

  const tooLong = draft.length > 4000;

  return (
    <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-soft">
      {/* Thread header */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Avatar className="h-10 w-10">
            <AvatarFallback className="bg-accent text-xs font-semibold text-accent-foreground">
              {conversation.avatarInitials}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {conversation.kind === "client" ? (
                <Link
                  to="/clients/$clientId"
                  params={{ clientId: conversation.contactId }}
                  className="truncate font-display text-base font-semibold hover:underline"
                >
                  {conversation.name}
                </Link>
              ) : (
                <h2 className="truncate font-display text-base font-semibold">
                  {conversation.name}
                </h2>
              )}
              <Badge variant="outline" className="h-5 text-[10px]">
                {conversationTag(conversation.tag)}
              </Badge>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span dir="ltr">{conversation.phone}</span>
              <span>·</span>
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-success" />
                {t("messages:thread.channel")}
              </span>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <div
            className={cn(
              "me-1 flex items-center gap-2 rounded-full border px-3 py-1.5",
              autopilot ? "border-primary/30 bg-primary/5" : "border-warning/30 bg-warning/10",
            )}
          >
            <Sparkles className={cn("h-3.5 w-3.5", autopilot ? "text-primary" : "text-warning")} />
            <span className="hidden text-xs font-medium lg:inline">
              {autopilot ? t("messages:autopilot.on") : t("messages:autopilot.off")}
            </span>
            <Switch
              checked={autopilot}
              disabled={autopilotMutation.isPending}
              onCheckedChange={(v) => autopilotMutation.mutate(v)}
              aria-label={t("messages:thread.autopilot")}
            />
          </div>
          {!focused && (
            <Button
              variant="ghost"
              size="icon"
              title={t("messages:thread.toggleContext")}
              onClick={onToggleContext}
            >
              <PanelRightOpen className="h-4 w-4" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            title={focused ? t("messages:thread.restore") : t("messages:thread.maximize")}
            aria-label={focused ? t("messages:thread.restore") : t("messages:thread.maximize")}
            onClick={onToggleFocus}
          >
            {focused ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </Button>
        </div>
      </div>

      {/* Messages */}
      <ScrollArea className="flex-1 bg-muted/20">
        <div className="space-y-6 p-6">
          {grouped.length === 0 && (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {thread ? t("messages:thread.empty") : t("messages:thread.loading")}
            </p>
          )}
          {grouped.map(([day, msgs]) => (
            <div key={day} className="space-y-3">
              <div className="flex items-center justify-center">
                <span className="rounded-full border border-border bg-background px-3 py-0.5 text-[11px] text-muted-foreground">
                  {day}
                </span>
              </div>
              {msgs.map((m) => (
                <MessageBubble
                  key={m.id}
                  message={m}
                  onResend={(text) => sendMutation.mutate(text)}
                  resending={sendMutation.isPending}
                  onResolveAttention={(id) => resolveMutation.mutate(id)}
                  resolvingAttention={resolveMutation.isPending}
                />
              ))}
            </div>
          ))}
          <div ref={bottomRef} />
        </div>
      </ScrollArea>

      {/* Composer */}
      <div className="space-y-2 border-t border-border p-3">
        {autopilot && (
          <div className="flex items-center gap-2 rounded-md bg-primary/5 px-3 py-1.5 text-xs text-muted-foreground">
            <Sparkles className="h-3.5 w-3.5 text-primary" />
            {t("messages:thread.composerOverride")}
          </div>
        )}
        {!autopilot && (
          <div className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-1.5 text-xs text-warning">
            <AlertCircle className="h-3.5 w-3.5" />
            {t("messages:thread.autopilotPaused")}
          </div>
        )}

        {/* Quick replies: shared, editable templates. Click inserts into the box (nothing is
            sent until she presses send), with {{firstName}} already filled in. */}
        <div className="flex items-center gap-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5">
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
              <Zap className="h-3 w-3" />
              {t("messages:quickReplies.title")}
            </span>
            {quickReplies.map((q) => (
              <button
                key={q.id}
                type="button"
                title={fillQuickReply(q.text, firstName)}
                onClick={() => insertQuickReply(q)}
                className="shrink-0 rounded-full border border-border bg-background px-2.5 py-0.5 text-[11px] text-foreground transition-colors hover:bg-muted"
              >
                {q.label}
              </button>
            ))}
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 gap-1 px-2 text-[11px]"
            onClick={() => setManageOpen(true)}
          >
            <Pencil className="h-3 w-3" />
            {t("messages:quickReplies.manage")}
          </Button>
        </div>

        <div className="flex items-end gap-2">
          <Textarea
            value={draft}
            onChange={(e) => onDraft(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                draft.trim() &&
                !tooLong &&
                !sendMutation.isPending
              ) {
                e.preventDefault();
                sendMutation.mutate(draft.trim());
              }
            }}
            placeholder={t("messages:thread.composerPlaceholder")}
            className="max-h-40 min-h-11 resize-none [field-sizing:content]"
            rows={1}
          />
          <Button
            size="icon"
            className="shrink-0"
            disabled={!draft.trim() || tooLong || sendMutation.isPending}
            onClick={() => sendMutation.mutate(draft.trim())}
            aria-label={t("messages:thread.send")}
          >
            {/* The paper-plane points in the reading direction, so it has to mirror. */}
            <Send className="h-4 w-4 rtl:-scale-x-100" />
          </Button>
        </div>
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>{t("messages:composer.hint")}</span>
          {draft.length > 3500 && (
            <span className={cn(tooLong && "font-medium text-destructive")}>
              {draft.length} / 4000
            </span>
          )}
        </div>
      </div>

      <QuickReplyManager open={manageOpen} onOpenChange={setManageOpen} replies={quickReplies} />
    </div>
  );
}

function MessageBubble({
  message,
  onResend,
  resending,
  onResolveAttention,
  resolvingAttention,
}: {
  message: ChatMessage;
  onResend?: (text: string) => void;
  resending?: boolean;
  onResolveAttention?: (messageId: string) => void;
  resolvingAttention?: boolean;
}) {
  const { t } = useTranslation("messages");
  const { clock } = useThreadFormatters();
  // Per-bubble, so each photo opens itself. Cheap: the Dialog is only mounted for a message that
  // actually has an image.
  const [photoOpen, setPhotoOpen] = useState(false);
  const isOut = message.direction === "out";
  const isSystem = message.kind === "system";

  if (isSystem) {
    return (
      <div className="flex items-center justify-center">
        <span className="rounded-md bg-background border border-border px-3 py-1 text-[11px] text-muted-foreground">
          {message.text}
        </span>
      </div>
    );
  }

  return (
    <div className={cn("flex", isOut ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[78%] rounded-2xl px-3.5 py-2 shadow-soft",
          // The squared-off "tail" corner. LOGICAL, not physical: `justify-end` already puts an
          // outgoing bubble on the left in Arabic, so a bottom-RIGHT tail would end up on the
          // far side of the bubble from the speaker and the chat would read as inverted.
          // rounded-ee = bottom-end, rounded-es = bottom-start.
          isOut
            ? message.author === "ai"
              ? "bg-primary/10 text-foreground border border-primary/20 rounded-ee-sm"
              : "bg-primary text-primary-foreground rounded-ee-sm"
            : "bg-card border border-border rounded-es-sm",
          // A failed send is the one message state worth ringing. The mock's per-message
          // `flagged` had no producer and isn't built (see messages-api.ts).
          message.status === "failed" && "ring-2 ring-destructive/50",
        )}
      >
        {isOut && (
          <div className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wide opacity-75">
            {message.author === "ai" ? (
              <>
                <Sparkles className="h-2.5 w-2.5" />
                {t("bubble.aiReply")}
              </>
            ) : (
              <>
                <UserCircle2 className="h-2.5 w-2.5" />
                {t("bubble.you")}
              </>
            )}
          </div>
        )}

        {/* The real photo (prompt-123). Keyed off attachmentUrl rather than kind === "image":
            if n8n ever sends the bytes without tagging the kind, the photo should still show,
            and a kind of "image" with nothing stored should still explain itself. */}
        {message.attachmentUrl && (
          <>
            <button
              type="button"
              onClick={() => setPhotoOpen(true)}
              className="mb-1.5 block overflow-hidden rounded-md ring-offset-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title={t("bubble.viewFullSize")}
            >
              <img
                src={message.attachmentUrl}
                // The label is a filename ("lunch.jpg") — useless to a screen reader, so the
                // alt describes what the image IS. Empty alt would hide a photo that is often
                // the entire content of the message.
                alt={
                  message.attachmentLabel
                    ? t("bubble.photoAltLabelled", { label: message.attachmentLabel })
                    : t("bubble.photoAlt")
                }
                loading="lazy"
                className="max-h-60 w-full max-w-[240px] cursor-zoom-in object-cover transition-opacity hover:opacity-90"
              />
            </button>
            <Dialog open={photoOpen} onOpenChange={setPhotoOpen}>
              <DialogContent className="max-w-3xl">
                <DialogHeader>
                  <DialogTitle className="text-sm font-medium">
                    {message.attachmentLabel ?? t("bubble.photo")}
                  </DialogTitle>
                </DialogHeader>
                {/* Capped against the viewport, not a fixed size: a portrait phone photo would
                    otherwise run off the bottom of the dialog with no way to see the rest. */}
                <img
                  src={message.attachmentUrl}
                  alt={
                    message.attachmentLabel
                      ? t("bubble.photoAltLabelled", { label: message.attachmentLabel })
                      : t("bubble.photoAlt")
                  }
                  className="max-h-[75vh] w-auto rounded-md object-contain"
                />
              </DialogContent>
            </Dialog>
          </>
        )}

        {/* No stored image: every message logged before prompt-123, and any whose upload
            failed. Unchanged from what the inbox showed before — minus the "Tap to view full
            size" line, which promised something that never worked. */}
        {!message.attachmentUrl && message.kind === "image" && (
          <div className="mb-1.5 flex items-center gap-2 rounded-md bg-background/40 px-2 py-2 text-xs">
            <div className="flex h-14 w-14 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <ImageIcon className="h-5 w-5" />
            </div>
            <div className="flex-1">
              <p className="font-medium">
                {message.attachmentLabel ?? t("bubble.photoFallbackName")}
              </p>
              <p className="text-[10px] opacity-70">{t("bubble.photoNotStored")}</p>
            </div>
          </div>
        )}

        {message.kind === "voice" && (
          <div className="flex items-center gap-2 py-1">
            <button className="flex h-7 w-7 items-center justify-center rounded-full bg-background/30">
              <Play className="h-3.5 w-3.5" />
            </button>
            <div className="flex h-1 w-32 items-center gap-0.5">
              {Array.from({ length: 24 }).map((_, i) => (
                <span
                  key={i}
                  className="h-full w-0.5 rounded-full bg-current opacity-50"
                  style={{ height: `${30 + Math.sin(i) * 30 + (i % 3) * 15}%` }}
                />
              ))}
            </div>
            {/* Duration omitted: n8n doesn't send it, and a fabricated 0:00 is worse than
                nothing. attachmentLabel carries what is actually known. */}
            <span className="text-[11px] opacity-80">
              {message.attachmentLabel ?? t("bubble.voiceNote")}
            </span>
          </div>
        )}

        {message.kind === "plan" && (
          <div className="mb-1.5 flex items-center gap-2 rounded-md bg-background/40 px-2 py-2 text-xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-md bg-primary/20 text-primary">
              <FileText className="h-4 w-4" />
            </div>
            <div className="flex-1">
              <p className="font-medium">{message.attachmentLabel ?? t("bubble.mealPlan")}</p>
              <p className="text-[10px] opacity-70">{t("bubble.deliveredToWhatsApp")}</p>
            </div>
          </div>
        )}

        {message.text && (
          <p className="text-sm leading-relaxed whitespace-pre-wrap">{message.text}</p>
        )}

        {/* Flagged by the AI and never logged: Journal Review cannot show it, so it is shown here. */}
        {message.attention && (
          <div
            className={cn(
              "mt-2 rounded-lg border px-2.5 py-2 text-xs text-foreground",
              message.attention.resolved
                ? "border-border bg-muted/50 opacity-70"
                : "border-warning/40 bg-warning/10",
            )}
          >
            <div className="flex items-center gap-1 font-medium">
              <AlertCircle className="h-3.5 w-3.5 text-warning" />
              {message.attention.resolved
                ? t("messages:attention.handled")
                : t("messages:attention.title")}
            </div>
            {message.attention.clientText && (
              <p className="mt-1 opacity-80">
                {t("messages:attention.clientSaid", { text: message.attention.clientText })}
              </p>
            )}
            <ul className="mt-1 list-disc ps-4">
              {message.attention.reasons.map((r) => (
                <li key={r}>{t(`messages:attention.reason.${r}`, { defaultValue: r })}</li>
              ))}
            </ul>
            {message.attention.items.length > 0 && (
              <p className="mt-1 opacity-80">
                {t("messages:attention.items", {
                  list: message.attention.items
                    .map((i) => (i.grams ? `${i.name} (${i.grams} g)` : i.name))
                    .join(", "),
                })}
              </p>
            )}
            {!message.attention.resolved && onResolveAttention && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-2 h-7 text-xs"
                disabled={resolvingAttention}
                onClick={() => onResolveAttention(message.id)}
              >
                <Check className="me-1 h-3 w-3" />
                {t("messages:attention.markHandled")}
              </Button>
            )}
          </div>
        )}

        <div
          className={cn(
            "mt-1 flex items-center gap-1 text-[10px] opacity-70",
            isOut ? "justify-end" : "justify-start",
          )}
        >
          <span>{clock(message.at)}</span>
          {/* Real delivery states only. "delivered"/"read" would need WhatsApp receipts
              flowing back through n8n, which don't exist — double ticks that always showed
              would be a lie about whether a client saw the message. */}
          {isOut && message.status === "sent" && <Check className="h-3 w-3" />}
          {isOut && message.status === "queued" && <Clock className="h-3 w-3 opacity-60" />}
          {/* The outbound bubble is a solid dark fill, so `text-destructive` on it is dark-on-dark
              and unreadable. Inherit the bubble's own foreground and carry the warning with the
              ring around the bubble plus full opacity instead of colour alone. */}
          {isOut && message.status === "failed" && (
            <span className="inline-flex items-center gap-0.5 font-medium opacity-100">
              <AlertCircle className="h-3 w-3" />
              {t("bubble.notDelivered")}
              {onResend && message.text && message.author === "dietitian" && (
                <button
                  type="button"
                  disabled={resending}
                  onClick={() => onResend(message.text)}
                  className="ms-1 inline-flex items-center gap-0.5 rounded px-1 underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
                >
                  <RotateCcw className="h-3 w-3" />
                  {t("bubble.resend")}
                </button>
              )}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function ContextPanel({ conversation }: { conversation: ConversationSummary }) {
  const { t } = useTranslation("messages");
  const conversationTag = useConversationTag();
  const isLead = conversation.kind === "lead";
  // Same query key as the open thread, so this shares its cache and polling - no extra request.
  const { data: thread } = useQuery({
    queryKey: ["messages", "thread", conversation.id],
    queryFn: () => fetchThread(conversation.id),
    refetchInterval: POLL_MS,
    enabled: !isLead,
  });
  const today = thread?.today ?? null;
  const targets = today?.dailyTargets ?? null;
  const eaten = today?.consumedToday ?? null;
  const left = today?.remainingToday ?? null;
  const num = (n: number | null | undefined) => (n == null ? "—" : Math.round(n).toLocaleString());
  const leftKcal = left?.calories ?? null;
  const macroRows: Array<{ key: "protein" | "carbs" | "fat"; label: string }> = [
    { key: "protein", label: t("context.protein") },
    { key: "carbs", label: t("context.carbs") },
    { key: "fat", label: t("context.fat") },
  ];
  return (
    <div className="hidden xl:flex min-h-0 flex-col rounded-xl border border-border bg-card shadow-soft">
      <div className="border-b border-border px-4 py-3">
        <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          {t("context.heading")}
        </p>
      </div>
      <ScrollArea className="flex-1">
        <div className="p-4 space-y-5">
          <div className="flex flex-col items-center text-center">
            <Avatar className="h-16 w-16">
              <AvatarFallback className="bg-accent text-accent-foreground text-base font-semibold">
                {conversation.avatarInitials}
              </AvatarFallback>
            </Avatar>
            <h3 className="mt-2 font-display text-base font-semibold">{conversation.name}</h3>
            <p className="text-xs text-muted-foreground">{conversation.phone}</p>
            <Badge variant="outline" className="mt-2 text-[10px]">
              {conversationTag(conversation.tag)}
            </Badge>
          </div>

          <Button variant="outline" size="sm" className="w-full" asChild>
            {isLead ? (
              <Link to="/leads">
                <ExternalLink className="h-3.5 w-3.5" />
                {t("context.openLead")}
              </Link>
            ) : (
              <Link to="/clients/$clientId" params={{ clientId: conversation.contactId }}>
                <ExternalLink className="h-3.5 w-3.5" />
                {t("context.openClient")}
              </Link>
            )}
          </Button>

          <Separator />

          {!isLead ? (
            <div className="space-y-3">
              <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                {t("context.todaysTargets")}
              </h4>
              {!targets ? (
                <p className="text-xs text-muted-foreground">
                  {thread ? t("context.noTargets") : "…"}
                </p>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-md border border-border bg-muted/40 p-2">
                      <p className="text-muted-foreground">{t("context.calories")}</p>
                      <p className="font-display text-lg font-semibold">{num(targets.calories)}</p>
                    </div>
                    <div className="rounded-md border border-border bg-muted/40 p-2">
                      <p className="text-muted-foreground">{t("context.eaten")}</p>
                      <p className="font-display text-lg font-semibold">{num(eaten?.calories)}</p>
                    </div>
                    <div className="col-span-2 rounded-md border border-border bg-muted/40 p-2">
                      <p className="text-muted-foreground">
                        {leftKcal != null && leftKcal < 0
                          ? t("context.over")
                          : t("context.remaining")}
                      </p>
                      <p
                        className={cn(
                          "font-display text-lg font-semibold",
                          leftKcal != null && leftKcal < 0 ? "text-destructive" : "text-success",
                        )}
                      >
                        {leftKcal == null ? "—" : num(Math.abs(leftKcal))}
                      </p>
                    </div>
                  </div>
                  <div className="space-y-1.5 text-xs">
                    {macroRows.map((r) => (
                      <div key={r.key} className="flex items-center justify-between">
                        <span className="text-muted-foreground">{r.label}</span>
                        <span className="font-medium" dir="ltr">
                          {num(eaten?.[r.key])} / {num(targets[r.key])} g
                        </span>
                      </div>
                    ))}
                  </div>
                  {today && today.pendingEntryCount > 0 && (
                    <p className="text-[11px] text-muted-foreground">
                      {t("context.pendingNote", { count: today.pendingEntryCount })}
                    </p>
                  )}
                  {today?.microsToday && today.microsToday.nutrients.length > 0 && (
                    <div className="space-y-1.5 border-t border-border pt-3 text-xs">
                      <h5 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                        {t("context.micros.title")}
                      </h5>
                      {today.microsToday.nutrients.map((n) => (
                        <div key={n.key} className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">
                            {t(`context.micros.names.${n.key}`, { defaultValue: n.key })}
                          </span>
                          <span className="font-medium" dir="ltr">
                            {num(n.amount)} {n.unit}
                            {n.pct != null && (
                              <span className="ms-1 text-muted-foreground">({n.pct}%)</span>
                            )}
                          </span>
                        </div>
                      ))}
                      <p className="text-[11px] text-muted-foreground">
                        {t("context.micros.coverage", {
                          counted: today.microsToday.itemsWithFoodData,
                          total: today.microsToday.itemsCounted,
                        })}
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                {t("context.leadSnapshot")}
              </h4>
              <div className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("context.stage")}</span>
                  <span className="font-medium">New</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("context.source")}</span>
                  <span className="font-medium">Instagram reel</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("context.interest")}</span>
                  <span className="font-medium">Diet · PCOS</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t("context.qualityScore")}</span>
                  <span className="font-medium text-success">82 / 100</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
