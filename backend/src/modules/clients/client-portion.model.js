import mongoose from "mongoose";

// A portion a client reliably eats ("her bowl of oats is 40 g"), learned from what she tells the
// WhatsApp coach and from her corrections. The coach uses it instead of guessing a weight from a
// photo or a vague word, and says so in the reply so a wrong one is corrected in one message.
const clientPortionSchema = new mongoose.Schema(
  {
    client: { type: mongoose.Schema.Types.ObjectId, ref: "Client", required: true, index: true },
    // "f:<foodId>" when the food is in the database, otherwise "l:<normalised label>" (see
    // portions.service.js normKey). One row per client per key.
    key: { type: String, required: true },
    label: { type: String, required: true },
    food: { type: mongoose.Schema.Types.ObjectId, ref: "Food", default: null },
    // The last few weights seen, newest last (max 5).
    samples: [{ type: Number }],
    count: { type: Number, default: 0 },
    // The weight the coach uses. null until the portion is remembered.
    grams: { type: Number, default: null },
    remembered: { type: Boolean, default: false },
    lastAt: { type: Date, default: Date.now },
    // For the dietitian's "suggested portions" queue: a remembered portion of a food that is in the
    // database but has no similar saved portion yet can be offered to add to the library.
    library: {
      status: { type: String, enum: ["none", "suggested", "added", "dismissed"], default: "none" },
      decidedAt: { type: Date, default: null },
    },
  },
  { timestamps: true }
);

clientPortionSchema.index({ client: 1, key: 1 }, { unique: true });
clientPortionSchema.index({ "library.status": 1 });

export default mongoose.model("ClientPortion", clientPortionSchema);
