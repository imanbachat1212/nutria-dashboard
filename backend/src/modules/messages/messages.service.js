import Message from "./message.model.js";
import QuickReply from "./quick-reply.model.js";
import Client from "../clients/client.model.js";
import { normalizePhone } from "../../lib/phone.js";
import { sendWhatsAppViaN8n, isOutboundConfigured } from "../../lib/n8n.js";
import { uploadImage } from "../../lib/storage.js";
import { ApiError } from "../../lib/ApiError.js";
import { getClientContext } from "../automation/automation.service.js";
import { recordRequestedFoods } from "../requested-foods/requested-foods.service.js";

// How recently a message must have arrived for the inbox to call the pipe "connected".
const CONNECTED_WINDOW_MS = 30 * 60 * 1000;

// Who actually wrote a message, derived rather than stored: direction and source already carry
// it, and a separate `author` column could disagree with them.
function authorOf(m) {
  if (m.direction === "inbound") return "contact";
  return m.source === "automation" ? "ai" : "dietitian";
}

function initialsOf(name) {
  return name.split(" ").filter(Boolean).map((w) => w[0]).join("").toUpperCase().slice(0, 2) || "?";
}

function clientName(client) {
  const p = client.profile || {};
  return [p.firstName, p.lastName].filter(Boolean).join(" ") || "Unknown";
}

function serialize(m) {
  return {
    id: String(m._id),
    direction: m.direction === "inbound" ? "in" : "out",
    author: authorOf(m),
    kind: m.kind || "text",
    text: m.body || "",
    at: m.sentAt,
    attachmentLabel: m.attachmentLabel ?? null,
    // The renderable image, flattened to just its URL (prompt-123). The inbox needs somewhere to
    // point an <img>; it has no use for the storage key, and the key is the handle used to DELETE
    // the object, so it stays server-side rather than being published to every reader of a thread.
    attachmentUrl: m.attachment?.url ?? null,
    status: m.status ?? null,
    error: m.error ?? null,
    // Flagged and never logged — see message.model.js. null on ordinary messages.
    attention: m.attention
      ? {
          reasons: m.attention.reasons ?? [],
          summary: m.attention.summary ?? null,
          clientText: m.attention.clientText ?? null,
          items: (m.attention.items ?? []).map((i) => ({ name: i.name, grams: i.grams ?? null })),
          resolved: Boolean(m.attention.resolved),
          resolvedAt: m.attention.resolvedAt ?? null,
        }
      : null,
  };
}

// Phone -> client, using the SAME normalizePhone the journal intake uses. One implementation:
// two copies that drift is how a client's messages end up in someone else's inbox.
async function resolveClientByPhone(rawPhone) {
  const phone = normalizePhone(rawPhone);
  const client = phone ? await Client.findOne({ phone }).lean() : null;
  if (!client) {
    throw new ApiError(404, `No client matches the WhatsApp number ${phone ?? rawPhone}`, {
      code: "client_not_found",
      normalizedPhone: phone,
      receivedPhone: rawPhone,
    });
  }
  return client;
}

// ── Automation-facing ───────────────────────────────────────────────────────

// Decoded ceiling for an inbound photo. A phone camera JPEG is ~1-5 MB, so this leaves real
// headroom while still bounding what one message can put in storage. Checked on the DECODED
// length, not the base64 string, because the decoded size is what gets stored and what the
// dashboard later downloads.
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

// base64 -> Buffer, with the two things that actually go wrong in practice.
//
// `Buffer.from(s, "base64")` never throws: it skips characters outside the alphabet and returns
// whatever it managed to decode, so garbage silently becomes a short buffer. Both failures are
// turned into a 400 here rather than being uploaded as a corrupt object.
function decodeImage(imageBase64) {
  // An n8n expression forwarding a value from a browser or another API may hand over a full data
  // URL. Tolerated rather than rejected — the payload after the comma is exactly what we want.
  const raw = String(imageBase64).replace(/^data:[^;,]*;base64,/, "").trim();
  const buffer = Buffer.from(raw, "base64");
  if (!buffer.length) {
    throw new ApiError(400, "imageBase64 did not decode to any image data", {
      code: "image_decode_failed",
    });
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new ApiError(
      400,
      `Image is ${(buffer.length / 1048576).toFixed(1)} MB decoded; the limit is ${MAX_IMAGE_BYTES / 1048576} MB`,
      { code: "image_too_large", bytes: buffer.length, limit: MAX_IMAGE_BYTES },
    );
  }
  return buffer;
}

export async function logMessage(data) {
  const client = await resolveClientByPhone(data.phone);

  // Decode and size-check BEFORE anything is written. A malformed or oversized image is a bad
  // request about the whole call, so it 400s without leaving a half-logged message behind. The
  // mime whitelist is enforced one layer up, by logMessageSchema's enum.
  const buffer = data.imageBase64 ? decodeImage(data.imageBase64) : null;

  const msg = await Message.create({
    client: client._id,
    direction: data.direction,
    channel: data.channel ?? "whatsapp",
    body: data.body ?? "",
    kind: data.kind ?? "text",
    attachmentLabel: data.attachmentLabel ?? null,
    // An inbound message came from the client over WhatsApp; an outbound one logged through this
    // endpoint was written by the AI, since anything the dietitian sends goes through the
    // dashboard route below and is tagged "dashboard" there.
    source: data.direction === "inbound" ? "whatsapp" : "automation",
    // Inbound messages have no delivery state — they arrived. Outbound ones logged here were
    // already sent by n8n before it told us about them.
    status: data.direction === "inbound" ? null : "sent",
    sentAt: data.sentAt ? new Date(data.sentAt) : new Date(),
    externalId: data.externalId ?? null,
    // Only an AI reply can carry this; an inbound message never does.
    attention:
      data.direction === "outbound" && data.attention && data.attention.reasons?.length
        ? {
            reasons: data.attention.reasons,
            summary: data.attention.summary ?? null,
            clientText: data.attention.clientText ?? null,
            items: data.attention.items ?? [],
            resolved: false,
          }
        : null,
  });

  // Foods the assistant could not find anywhere go to the dietitian's "Requested foods" list.
  // Best effort: a failure here must never lose the message that was just stored.
  if (data.direction === "outbound" && data.requestedFoods?.length) {
    try {
      await recordRequestedFoods(client._id, data.requestedFoods, data.attention?.clientText ?? null);
    } catch (err) {
      console.error("[messages] recordRequestedFoods failed:", err.message);
    }
  }

  // The upload happens AFTER the message row exists, and that ordering is the whole point: the
  // text is already safe before anything touches the network. R2 being down, slow or
  // misconfigured then costs the photo and nothing else — the same reasoning sendMessage() below
  // uses for a failed n8n delivery, and the reason this isn't an upload-then-create.
  //
  // It also can't orphan an object: nothing is in storage until a row exists to point at it.
  let attachmentError = null;
  if (buffer) {
    try {
      const uploaded = await uploadImage(buffer, "messages");
      msg.attachment = uploaded;
      await msg.save();
    } catch (err) {
      // Logged, never thrown. `attachment` stays null, so the inbox falls back to the same
      // placeholder it shows for an older message, and the client's words still arrive.
      //
      // Deliberately NOT written to the document's `error` field: that field is documented and
      // rendered as OUTBOUND DELIVERY state, and an inbound message carrying one would make the
      // thread claim the message failed to send when it arrived perfectly well. The caller is
      // told through the response instead.
      console.error(`[messages] photo upload failed for message ${msg._id}:`, err.message);
      attachmentError = err.message;
    }
  }

  return {
    ...serialize(msg.toObject()),
    clientId: String(client._id),
    clientName: clientName(client),
    // Present only when an image was sent AND failed — so n8n can retry or alert, while still
    // seeing a 201 for the message it successfully logged.
    ...(attachmentError ? { attachmentError } : {}),
  };
}

// ── Dashboard-facing ────────────────────────────────────────────────────────

// One row per client that has ever exchanged a message. Built with an aggregation rather than
// N queries: the inbox opens on every page visit and the message collection only grows.
export async function listConversations() {
  const rows = await Message.aggregate([
    { $sort: { sentAt: -1 } },
    {
      $group: {
        _id: "$client",
        lastAt: { $first: "$sentAt" },
        lastBody: { $first: "$body" },
        lastKind: { $first: "$kind" },
        // $sort above is sentAt DESC, so $first is the NEWEST message in the group — the same
        // one lastBody/lastKind describe. Carried so the conversation row can show a thumbnail
        // next to its snippet without the list having to open every thread to find out.
        lastAttachment: { $first: "$attachment" },
        lastDirection: { $first: "$direction" },
        lastSource: { $first: "$source" },
        lastStatus: { $first: "$status" },
        total: { $sum: 1 },
        // Flagged-and-never-logged replies the dietitian has not marked as handled.
        attentionOpen: {
          $sum: {
            $cond: [
              { $and: [{ $ne: ["$attention", null] }, { $eq: ["$attention.resolved", false] }] },
              1,
              0,
            ],
          },
        },
        // Inbound messages newer than the newest outbound one — see the `unread` note below.
        lastOutboundAt: {
          $max: { $cond: [{ $eq: ["$direction", "outbound"] }, "$sentAt", null] },
        },
        inbound: {
          $push: { $cond: [{ $eq: ["$direction", "inbound"] }, "$sentAt", "$$REMOVE"] },
        },
      },
    },
    { $sort: { lastAt: -1 } },
  ]);

  const clients = await Client.find({ _id: { $in: rows.map((r) => r._id) } })
    .select("profile.firstName profile.lastName phone status serviceType aiAutopilot archived messagesReadAt")
    .lean();
  const byId = new Map(clients.map((c) => [String(c._id), c]));

  return rows
    .map((r) => {
      const client = byId.get(String(r._id));
      // A deleted client leaves its messages behind. Dropping the row is right — there is no
      // one to reply to — but it must not throw.
      if (!client) return null;

      const name = clientName(client);
      // Two different counts, on purpose:
      //  - `unreplied`: inbound messages that arrived after the last thing anyone sent back.
      //    Drives "awaiting the dietitian" - it must stay true until someone actually replies.
      //  - `unread`: the same messages, minus the ones that arrived before the dietitian last
      //    opened the thread (client.messagesReadAt, written by POST /api/messages/:id/read).
      //    Drives the unread badge, so opening a conversation clears it.
      const readAt = client.messagesReadAt ?? null;
      const afterReply = (t) => !r.lastOutboundAt || t > r.lastOutboundAt;
      const unreplied = r.inbound.filter(afterReply).length;
      const unread = r.inbound.filter((t) => afterReply(t) && (!readAt || t > readAt)).length;
      const autopilot = client.aiAutopilot !== false;

      return {
        id: String(client._id),
        kind: client.status === "lead" ? "lead" : "client",
        contactId: String(client._id),
        name,
        phone: client.phone,
        avatarInitials: initialsOf(name),
        tag: client.status === "lead" ? "Lead" : (client.serviceType?.[0] ?? null),
        lastSnippet: r.lastBody || (r.lastKind === "image" ? "📷 Photo" : r.lastKind === "voice" ? "🎤 Voice note" : ""),
        // Same flattening as serialize() — URL only, key withheld. null for every conversation
        // whose newest message has no image, which is nearly all of them.
        attachmentUrl: r.lastAttachment?.url ?? null,
        lastAtIso: r.lastAt,
        unread,
        // How the conversation stands, so the inbox can group and label it without opening
        // every thread: who spoke last, whether anything is still unanswered, and whether the
        // last thing sent from here failed to reach WhatsApp.
        unreplied,
        lastDirection: r.lastDirection === "inbound" ? "in" : "out",
        lastAuthor: authorOf({ direction: r.lastDirection, source: r.lastSource }),
        lastStatus: r.lastStatus ?? null,
        aiAutopilot: autopilot,
        // Something is waiting on a human specifically when the AI isn't handling this thread.
        awaitingDietitian: unreplied > 0 && !autopilot,
        messageCount: r.total,
        attentionCount: r.attentionOpen ?? 0,
      };
    })
    .filter(Boolean);
}

// The "Today's targets" card beside a thread: the SAME numbers the WhatsApp coach is given
// (targets, eaten so far today incl. pending, what is left), read through the one shared
// getClientContext() so the dashboard and the coach can never disagree. null when the context
// cannot be built (archived client, no phone match) - the card then simply hides.
async function todaySummaryFor(client) {
  try {
    const ctx = await getClientContext({ phone: client.phone });
    return {
      date: ctx.today?.date ?? null,
      dailyTargets: ctx.dailyTargets ?? null,
      consumedToday: ctx.consumedToday ?? null,
      remainingToday: ctx.remainingToday ?? null,
      microsToday: ctx.microsToday ?? null,
      pendingEntryCount: ctx.pendingEntryCount ?? 0,
      burnedCalories: ctx.exerciseToday?.burnedCalories ?? null,
      planName: ctx.plan?.name ?? null,
      planStatus: ctx.plan?.status ?? null,
    };
  } catch {
    return null;
  }
}

// Dietitian marks a flagged-and-never-logged request as dealt with (she logged it herself, asked the
// client, or decided it needs nothing). The flag stays on the message, greyed out, as a record.
export async function resolveAttention(messageId, actor) {
  const msg = await Message.findById(messageId);
  if (!msg || !msg.attention) throw new ApiError(404, "No flagged item on this message");
  msg.attention.resolved = true;
  msg.attention.resolvedAt = new Date();
  msg.attention.resolvedBy = actor?._id ?? actor?.id ?? null;
  await msg.save();
  return serialize(msg.toObject());
}

// Dietitian opened the thread: everything that has arrived so far counts as read.
export async function markRead(clientId) {
  const client = await Client.findByIdAndUpdate(
    clientId,
    { messagesReadAt: new Date() },
    { new: true },
  ).select("_id");
  if (!client) throw new ApiError(404, "Client not found");
  return { ok: true };
}

export async function getThread(clientId, { limit = 200 } = {}) {
  const client = await Client.findById(clientId)
    .select("profile.firstName profile.lastName phone status serviceType aiAutopilot")
    .lean();
  if (!client) throw new ApiError(404, "Client not found");

  // The NEWEST `limit` messages, shown oldest-first. Sorting ascending before the limit returned the
  // OLDEST ones, so once a client passed `limit` messages the thread stopped at old history and
  // every new message (and the AI's replies) silently went missing from the dashboard.
  const messages = (
    await Message.find({ client: clientId }).sort({ sentAt: -1 }).limit(limit).lean()
  ).reverse();
  const name = clientName(client);
  return {
    id: String(client._id),
    kind: client.status === "lead" ? "lead" : "client",
    contactId: String(client._id),
    name,
    phone: client.phone,
    avatarInitials: initialsOf(name),
    tag: client.status === "lead" ? "Lead" : (client.serviceType?.[0] ?? null),
    aiAutopilot: client.aiAutopilot !== false,
    today: await todaySummaryFor(client),
    messages: messages.map(serialize),
  };
}

// Whether the WhatsApp pipe looks alive, for the inbox's status badge — replacing a hardcoded
// "n8n connected" string with something that can actually say "no". Deliberately weak by
// design: it reports "a message moved recently", not "n8n is healthy", and the response says so.
export async function getStatus() {
  const last = await Message.findOne().sort({ sentAt: -1 }).select("sentAt").lean();
  const lastAt = last?.sentAt ?? null;
  return {
    lastMessageAt: lastAt,
    recentlyActive: !!lastAt && Date.now() - new Date(lastAt).getTime() < CONNECTED_WINDOW_MS,
    windowMinutes: CONNECTED_WINDOW_MS / 60000,
    outboundConfigured: isOutboundConfigured(),
  };
}

// Dietitian pressing send. Writes the message first, then asks n8n to deliver it.
//
// Order matters: writing first means a failed send is visible in the thread as a failed message
// rather than vanishing along with what she typed. The endpoint still reports the failure, so
// the UI can say so — it just doesn't lose the text to do it.
export async function sendMessage({ clientId, body }, actor) {
  const client = await Client.findById(clientId).select("phone").lean();
  if (!client) throw new ApiError(404, "Client not found");

  const msg = await Message.create({
    client: client._id,
    direction: "outbound",
    channel: "whatsapp",
    body,
    kind: "text",
    source: "dashboard",
    status: "queued",
    sentAt: new Date(),
  });

  try {
    await sendWhatsAppViaN8n({ phone: client.phone, message: body });
    msg.status = "sent";
    await msg.save();
    return { message: serialize(msg.toObject()), delivered: true, error: null };
  } catch (err) {
    msg.status = "failed";
    msg.error = err.message;
    await msg.save();
    // 200, not a rethrow: the message exists and the caller needs to render it as failed. An
    // error status here would tell the UI "nothing happened", which isn't true.
    return { message: serialize(msg.toObject()), delivered: false, error: err.message };
  }
}

// ── Quick replies ───────────────────────────────────────────────────────────

const DEFAULT_QUICK_REPLIES = [
  { label: "Great work", text: "Great work, {{firstName}} - keep it up!" },
  { label: "Meal photo", text: "Could you send me a photo of your meal, {{firstName}}?" },
  { label: "Weigh-in", text: "Hi {{firstName}}, could you send me your weight this week?" },
  { label: "Book a consult", text: "Let's book a quick consultation - which day works best for you?" },
  { label: "Will review", text: "Thanks {{firstName}}, I'll review this and get back to you shortly." },
];

function serializeQuickReply(q) {
  return { id: String(q._id), label: q.label, text: q.text };
}

// Seeds the starter set the first time anyone asks (once per server process, and only if the
// collection is completely empty), so the composer is useful on day one and the dietitian edits
// from there. The once-per-process flag means that deleting every reply on purpose does not
// bring the defaults back on the next read.
let seeded = false;

export async function listQuickReplies() {
  if (!seeded) {
    seeded = true;
    if ((await QuickReply.estimatedDocumentCount()) === 0) {
      await QuickReply.insertMany(DEFAULT_QUICK_REPLIES.map((q, i) => ({ ...q, order: i })));
    }
  }
  const rows = await QuickReply.find().sort({ order: 1, createdAt: 1 }).lean();
  return rows.map(serializeQuickReply);
}

export async function createQuickReply({ label, text }) {
  const last = await QuickReply.findOne().sort({ order: -1 }).select("order").lean();
  const q = await QuickReply.create({ label, text, order: (last?.order ?? -1) + 1 });
  return serializeQuickReply(q.toObject());
}

export async function updateQuickReply(id, patch) {
  const q = await QuickReply.findByIdAndUpdate(id, patch, { new: true, runValidators: true }).lean();
  if (!q) throw new ApiError(404, "Quick reply not found");
  return serializeQuickReply(q);
}

export async function deleteQuickReply(id) {
  const q = await QuickReply.findByIdAndDelete(id).lean();
  if (!q) throw new ApiError(404, "Quick reply not found");
  return { ok: true };
}
