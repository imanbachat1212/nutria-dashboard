import mongoose from "mongoose";
import { imageSchema } from "../../lib/imageSchema.js";

// One WhatsApp (or SMS/email) message, inbound or outbound (prompt-96).
//
// A message and a journal entry are different things, and this model exists so they stop being
// conflated: a greeting, an off-topic question, or anything n8n's "no food to log" gate
// correctly skips still happened, and still belongs in the dietitian's inbox. Every message is
// logged here regardless of whether it produced a journal entry.
//
// There is no "lead" variant of this document. A lead in this codebase is a Client with
// `status: "lead"` — the Lead model carries `client`, `source`, `notes` and `status` and has no
// phone of its own, so it annotates a Client rather than replacing one. The inbox derives a
// conversation's client/lead kind from `client.status`, which is why `client` can stay required.
const messageSchema = new mongoose.Schema(
  {
    client: { type: mongoose.Schema.Types.ObjectId, ref: "Client", required: true, index: true },
    direction: { type: String, enum: ["inbound", "outbound"], required: true },
    channel: { type: String, enum: ["whatsapp", "sms", "email"], default: "whatsapp" },
    body: { type: String },

    // What WhatsApp actually delivered. Only n8n can know this — by the time a message reaches
    // the backend it is JSON either way — so it is stored rather than inferred. "plan" and
    // "system" are for outbound sends the dashboard will produce later; nothing writes them yet.
    kind: {
      type: String,
      enum: ["text", "image", "voice", "plan", "system"],
      default: "text",
    },
    // Filename or short descriptor for a non-text message ("lunch.jpg"), so the inbox can show
    // something meaningful even when there is no media to render — an older message, a voice
    // note, or a photo whose upload failed. Kept alongside `attachment` rather than replaced by
    // it: it is the caption/fallback, not the image.
    attachmentLabel: { type: String, default: null },

    // The actual media, in this app's own storage (prompt-123). Until now the inbox could only
    // say the word "Photo": n8n held the image on WhatsApp's CDN behind a short-lived token, so
    // there was nothing the dashboard could render. The log-inbound endpoint now takes the bytes
    // and puts them in R2 under `messages/`, which is the same `{url,key,width,height}` shape
    // every other image in the schema uses (clients, foods, meals, journal entries).
    //
    // null is the normal case, not an error: every message logged before this field existed,
    // every text message, every voice note, and any photo whose upload failed — the text is
    // logged regardless, see logMessage.
    attachment: { type: imageSchema, default: null },

    source: { type: String, enum: ["dashboard", "whatsapp", "automation"], default: "dashboard" },

    // Outbound delivery state only; null on every inbound message, which was delivered by
    // definition. "queued" is the moment before the n8n call resolves, "failed" is what the
    // dietitian sees when that call didn't go through — the message is still written either way,
    // so nothing she typed is lost.
    //
    // Deliberately NOT "delivered"/"read": those need WhatsApp delivery receipts flowing back
    // through n8n, which doesn't send them today. Inventing the states would put ticks in the UI
    // that mean nothing.
    status: {
      type: String,
      enum: ["queued", "sent", "failed", null],
      default: null,
    },
    error: { type: String, default: null },

    sentAt: { type: Date, default: Date.now },

    // WhatsApp's own id for this message (the wamid). A client who long-presses a message and
    // replies sends that id back as the quoted one, so storing it is what lets the AI see WHICH
    // earlier message (and photo) "this" refers to. Null on anything logged before this existed.
    externalId: { type: String, default: null },

    // Set by n8n on an AI reply when the client's message was flagged as uncertain (estimated food,
    // unknown portion, failed AI read, correction that matched nothing...) AND nothing ended up in
    // the journal. Journal Review only shows what was logged, so without this the dietitian never
    // learns that a food was flagged and dropped. null on every ordinary message.
    attention: {
      type: new mongoose.Schema(
        {
          reasons: [{ type: String }],
          summary: { type: String, default: null },
          clientText: { type: String, default: null },
          items: [{ _id: false, name: { type: String }, grams: { type: Number, default: null } }],
          resolved: { type: Boolean, default: false },
          resolvedAt: { type: Date, default: null },
          resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
        },
        { _id: false }
      ),
      default: null,
    },
  },
  { timestamps: true }
);

// Thread reads and the conversation list both walk newest-first within one client.
messageSchema.index({ client: 1, sentAt: -1 });
// "has anything arrived recently" for the inbox's connection indicator.
messageSchema.index({ sentAt: -1 });
// Quote-reply lookup: one client, one WhatsApp id.
messageSchema.index({ client: 1, externalId: 1 }, { sparse: true });
// "which threads have something flagged and not yet handled"
messageSchema.index({ "attention.resolved": 1, client: 1 }, { sparse: true });

export default mongoose.model("Message", messageSchema);
