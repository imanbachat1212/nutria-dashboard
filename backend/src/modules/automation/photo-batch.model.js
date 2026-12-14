import mongoose from "mongoose";

// Photos a client sends together on WhatsApp (the front and the back of one package, say) arrive
// as separate webhook events, one n8n run each. This collects them so ONE run can read them as a
// single message: the first photo to arrive opens the batch and becomes its "leader", the others
// join and stop, and the leader claims everything after a short wait. See photo-batch.service.js.
const memberSchema = new mongoose.Schema(
  {
    messageId: { type: String, required: true },
    imageBase64: { type: String, required: true },
    imageMime: { type: String, default: "image/jpeg" },
    // The caption the client typed with this photo, if any.
    text: { type: String, default: "" },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const photoBatchSchema = new mongoose.Schema(
  {
    phone: { type: String, required: true },
    claimed: { type: Boolean, default: false },
    claimedAt: { type: Date, default: null },
    // Photos may join until this moment; the leader claims right after it.
    waitUntil: { type: Date, required: true },
    members: { type: [memberSchema], default: [] },
    // Sum of the base64 lengths, kept below a safe share of Mongo's 16 MB document limit.
    totalBytes: { type: Number, default: 0 },
  },
  { timestamps: true }
);

// At most ONE open batch per phone. This is what makes "who is the leader" race-free: when two
// photos arrive in the same instant only one insert can win, the other joins it.
photoBatchSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { claimed: false } });
// Photos are only needed for seconds; the rows are deleted after an hour.
photoBatchSchema.index({ createdAt: 1 }, { expireAfterSeconds: 3600 });

export default mongoose.model("PhotoBatch", photoBatchSchema);
