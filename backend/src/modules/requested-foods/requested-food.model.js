import mongoose from "mongoose";

// A food a client mentioned on WhatsApp that is in NEITHER the Food Database nor the Meal Library.
// One row per normalised name. The dietitian reviews these on the "Requested foods" page and
// either adds it (as a Food or as a Recipe), says it is the same as a food she already has, or
// dismisses it. Nothing here ever enters the Food Database by itself: `estimate` is only a
// pre-fill for the Add Food screen and must be checked by her before saving.
const per100Schema = new mongoose.Schema(
  {
    kcal: Number,
    protein: Number,
    carbs: Number,
    fat: Number,
    fiber: Number,
    sugar: Number,
    sodium: Number,
  },
  { _id: false }
);

const requestedFoodSchema = new mongoose.Schema(
  {
    // normKey(name) - see clients/portions.service.js. Unique, so "Labneh" and "labneh " collapse.
    key: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true },
    // How many times clients said they ATE it vs only ASKED about it.
    ateCount: { type: Number, default: 0 },
    askedCount: { type: Number, default: 0 },
    clients: [{ type: mongoose.Schema.Types.ObjectId, ref: "Client" }],
    // Weights (g) clients gave for it, newest last (max 20).
    gramSamples: [{ type: Number }],
    // The assistant's per-100 g guess (latest). Pre-fill only.
    estimate: { type: per100Schema, default: null },
    lastText: { type: String, default: null },
    // Who mentioned it last: the same client repeating herself right after being asked for the weight is one mention, not two.
    lastClient: { type: mongoose.Schema.Types.ObjectId, ref: "Client", default: null },
    firstAt: { type: Date, default: Date.now },
    lastAt: { type: Date, default: Date.now },
    status: {
      type: String,
      enum: ["pending", "added", "merged", "dismissed"],
      default: "pending",
      index: true,
    },
    // What the dietitian did with it.
    result: {
      kind: { type: String, enum: ["food", "recipe", "existing"], default: undefined },
      ref: { type: mongoose.Schema.Types.ObjectId, default: null },
      refName: { type: String, default: null },
      decidedAt: { type: Date, default: null },
    },
  },
  { timestamps: true }
);

export default mongoose.model("RequestedFood", requestedFoodSchema);
