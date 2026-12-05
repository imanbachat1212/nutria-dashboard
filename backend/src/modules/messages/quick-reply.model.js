import mongoose from "mongoose";

// A reusable reply the dietitian can drop into the WhatsApp composer with one click. The text may
// contain {{firstName}}, which the dashboard replaces with the client's first name when it is
// inserted. Shared by the whole practice, not per user - Sura and any assistant see the same set.
const quickReplySchema = new mongoose.Schema(
  {
    label: { type: String, required: true, trim: true, maxlength: 40 },
    text: { type: String, required: true, trim: true, maxlength: 1000 },
    order: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export default mongoose.models.QuickReply || mongoose.model("QuickReply", quickReplySchema);
