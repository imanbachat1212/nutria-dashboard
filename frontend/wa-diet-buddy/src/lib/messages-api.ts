import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/lib/i18n/format";
import { api } from "./api";

// Real Messages inbox (prompt-96), replacing lib/messages-mock.ts.
//
// The types below deliberately mirror the mock's `Conversation` / `ChatMessage` field-for-field
// where a real field exists, so routes/messages.tsx is a data-source swap rather than a
// redesign. The fields the mock had that nothing can populate yet are documented at the bottom.

export type ConversationKind = "client" | "lead";
export type MessageDirection = "in" | "out";
export type MessageAuthor = "contact" | "ai" | "dietitian";
export type MessageKind = "text" | "image" | "voice" | "plan" | "system";
export type MessageStatus = "queued" | "sent" | "failed" | null;

/**
 * An AI reply whose request was flagged as uncertain AND never reached the journal (so Journal
 * Review will never show it). Set by n8n; the dietitian clears it with "Mark as handled".
 */
export interface MessageAttention {
  reasons: string[];
  summary: string | null;
  /** What the client wrote, so the flag makes sense without scrolling up. */
  clientText: string | null;
  items: { name: string; grams: number | null }[];
  resolved: boolean;
  resolvedAt: string | null;
}

export interface ChatMessage {
  id: string;
  direction: MessageDirection;
  // Derived server-side from direction + source: inbound is the contact, outbound is the AI
  // when n8n logged it and the dietitian when the dashboard sent it.
  author: MessageAuthor;
  kind: MessageKind;
  text: string;
  at: string;
  attachmentLabel: string | null;
  /**
   * The photo itself, in this app's storage (prompt-123) — render it directly.
   *
   * null is the ordinary case, not a failure: text messages, voice notes, every message logged
   * before photos were stored, and any photo whose upload failed. `attachmentLabel` is the
   * fallback to show in all of those.
   */
  attachmentUrl: string | null;
  status: MessageStatus;
  error: string | null;
  attention: MessageAttention | null;
}

export interface ConversationSummary {
  id: string;
  kind: ConversationKind;
  contactId: string;
  name: string;
  phone: string;
  avatarInitials: string;
  tag: string | null;
  lastSnippet: string;
  /** Photo on the conversation's NEWEST message, if it has one — the snippet's companion. */
  attachmentUrl: string | null;
  lastAtIso: string;
  // Inbound messages that arrived after the last reply AND after the dietitian last opened the
  // thread, so opening a conversation clears it.
  unread: number;
  aiAutopilot: boolean;
  awaitingDietitian: boolean;
  messageCount: number;
  /** Inbound messages still unanswered (nobody has sent anything since). */
  unreplied: number;
  /** Direction and author of the newest message, and whether it failed to send. */
  lastDirection: MessageDirection;
  lastAuthor: MessageAuthor;
  lastStatus: MessageStatus;
  /** Flagged-and-never-logged requests not yet marked as handled. */
  attentionCount: number;
}

// attachmentUrl is omitted alongside the other "last message" fields: on a thread the photos
// live on the individual messages, and a thread-level copy of the newest one would be a second
// source of truth for the same image.
/** Macro numbers as the backend sends them: grams, except calories. */
export interface MacroTotals {
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
  fiber: number | null;
}

/**
 * The "Today's targets" card: the same numbers the WhatsApp coach is given. dailyTargets is null
 * for a client with no targets set; the whole object is null when it could not be built.
 */
/** Vitamins/minerals from today's logged foods that exist in the database. Partial by nature: see coveragePct. */
export interface MicroNutrient {
  key: string;
  unit: string;
  amount: number;
  target: number | null;
  pct: number | null;
}
export interface MicrosToday {
  nutrients: MicroNutrient[];
  itemsCounted: number;
  itemsWithFoodData: number;
  /** Share of today's weighed items that could contribute (linked to a database food). */
  coveragePct: number | null;
}

export interface TodaySummary {
  date: string | null;
  dailyTargets: MacroTotals | null;
  consumedToday: MacroTotals | null;
  remainingToday: MacroTotals | null;
  microsToday: MicrosToday | null;
  pendingEntryCount: number;
  burnedCalories: number | null;
  planName: string | null;
  planStatus: string | null;
}

export interface Thread extends Omit<
  ConversationSummary,
  | "lastSnippet"
  | "attachmentUrl"
  | "lastAtIso"
  | "unread"
  | "awaitingDietitian"
  | "messageCount"
  | "unreplied"
  | "lastDirection"
  | "lastAuthor"
  | "lastStatus"
> {
  today: TodaySummary | null;
  messages: ChatMessage[];
}

export interface MessagesStatus {
  lastMessageAt: string | null;
  recentlyActive: boolean;
  windowMinutes: number;
  outboundConfigured: boolean;
}

export async function fetchConversations(): Promise<ConversationSummary[]> {
  return api.get<ConversationSummary[]>("/api/messages");
}

export async function fetchThread(clientId: string): Promise<Thread> {
  return api.get<Thread>(`/api/messages/${clientId}`);
}

// ── Quick replies: shared, editable templates for the composer ─────────────────────────────────
// The text may contain {{firstName}}, filled in by fillQuickReply() when it is inserted.
export interface QuickReply {
  id: string;
  label: string;
  text: string;
}

export async function fetchQuickReplies(): Promise<QuickReply[]> {
  return api.get<QuickReply[]>("/api/messages/quick-replies");
}

export async function createQuickReply(data: { label: string; text: string }): Promise<QuickReply> {
  return api.post<QuickReply>("/api/messages/quick-replies", data);
}

export async function updateQuickReply(
  id: string,
  data: { label?: string; text?: string },
): Promise<QuickReply> {
  return api.patch<QuickReply>(`/api/messages/quick-replies/${id}`, data);
}

export async function deleteQuickReply(id: string): Promise<void> {
  await api.delete(`/api/messages/quick-replies/${id}`);
}

export function fillQuickReply(text: string, firstName: string): string {
  return text.replace(/\{\{\s*firstName\s*\}\}/gi, firstName || "").replace(/\s+([,!?.])/g, "$1");
}

// Opening a thread marks everything so far as read (clears the unread badge).
export async function markConversationRead(clientId: string): Promise<void> {
  await api.post(`/api/messages/${clientId}/read`, {});
}

// Marks a flagged-and-never-logged request as dealt with.
export async function resolveAttention(messageId: string): Promise<ChatMessage> {
  return api.patch<ChatMessage>(`/api/messages/${messageId}/attention/resolve`, {});
}

export async function fetchMessagesStatus(): Promise<MessagesStatus> {
  return api.get<MessagesStatus>("/api/messages/status");
}

// Writes the message, then asks n8n to deliver it. Resolves even when delivery fails — the
// message is stored either way, with `delivered: false` and the reason, so the thread can show
// it as failed instead of losing what was typed.
export async function sendMessage(
  clientId: string,
  body: string,
): Promise<{ message: ChatMessage; delivered: boolean; error: string | null }> {
  return api.post("/api/messages/send", { client: clientId, body });
}

// Autopilot lives on the Client, so it toggles through the normal client update endpoint.
export async function setAiAutopilot(clientId: string, aiAutopilot: boolean): Promise<void> {
  await api.patch(`/api/clients/${clientId}`, { aiAutopilot });
}

// ── Display helpers, lifted verbatim from messages-mock.ts so the UI formats identically ──
// ── Date/time formatting (localised) ─────────────────────────────────────────────────────────
//
// These three were module-level functions returning English ("Today", "2 min"). They are now
// factories that take the active language's helpers, because the strings they produce are
// user-visible and the chat is the densest date display in the app. `useThreadFormatters` below
// is what the Messages page actually calls.

export function createClockFormatter(fmt: { time: (v: string) => string }) {
  return (iso: string) => fmt.time(iso);
}

export function createDayFormatter(
  fmt: { date: (v: string, o?: Intl.DateTimeFormatOptions) => string },
  labels: { today: string; yesterday: string },
) {
  return (iso: string): string => {
    const d = new Date(iso);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return labels.today;
    if (d.toDateString() === yesterday.toDateString()) return labels.yesterday;
    return fmt.date(iso, { day: "numeric", month: "short" });
  };
}

/**
 * Compact relative label for the conversation list ("2 min"), which the mock stored as a frozen
 * string. Deliberately NOT the `common:time.*` plural set used elsewhere: this one has to fit in
 * a ~40px column next to each row, so it is the abbreviated form in both languages.
 */
export function createRelativeAgoFormatter(labels: {
  now: string;
  minutes: (n: number) => string;
  hours: (n: number) => string;
  days: (n: number) => string;
}) {
  return (iso: string): string => {
    const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
    if (mins < 1) return labels.now;
    if (mins < 60) return labels.minutes(mins);
    const hours = Math.floor(mins / 60);
    if (hours < 24) return labels.hours(hours);
    return labels.days(Math.floor(hours / 24));
  };
}

// ── Mock fields with no real source, deliberately not built ──────────────────────────────────
// pinned        — nothing sets it; a pin needs its own per-conversation store and a UI to set it.
// assignedTo    — team assignment is a feature, not a field; the team module is still mock.
// flagged       — per-message flag with no producer. Journal entries have flags; messages don't.
// voiceSeconds  — n8n doesn't send duration; attachmentLabel covers the display.
// status "delivered"/"read" — needs WhatsApp delivery receipts flowing back through n8n, which
//                 don't exist yet. Inventing them would put meaningless ticks in the UI.

// ── Hook wrapper ─────────────────────────────────────────────────────────────────────────────
// Kept at the bottom of this file rather than in the route, so the Messages page gets one import
// and the three formatters cannot drift apart.
export function useThreadFormatters() {
  const { t } = useTranslation("messages");
  const fmt = useFormatters();

  return useMemo(
    () => ({
      clock: createClockFormatter(fmt),
      day: createDayFormatter(fmt, {
        today: t("common:time.today"),
        yesterday: t("common:time.yesterday"),
      }),
      ago: createRelativeAgoFormatter({
        now: t("ago.now"),
        minutes: (count) => t("ago.minutes", { count }),
        hours: (count) => t("ago.hours", { count }),
        days: (count) => t("ago.days", { count }),
      }),
    }),
    [t, fmt],
  );
}
