import JournalEntry from "./src/modules/journal/journal-entry.model.js";
import Client from "./src/modules/clients/client.model.js";
const svc = await import("./src/modules/webhooks/whatsapp.service.js");

const clientId = new (await import("mongoose")).default.Types.ObjectId();
Client.findOne = () => ({ select: () => ({ lean: async () => ({ _id: clientId, phone: "+96170256769" }) }) });
let saved = null, deleted = false;
JournalEntry.prototype.save = async function () { saved = this; return this; };

function mk(status) {
  return new JournalEntry({
    client: clientId, date: new Date(), kind: "meal", status, source: "whatsapp-text",
    items: [
      { label: "pain au lait", grams: 35, macros: { calories: 119, protein: 3.5, carbs: 19.3, fat: 3.2, fiber: 0 } },
      { label: "soymilk", grams: 20, macros: { calories: 11, protein: 0.7, carbs: 1.3, fat: 0.4, fiber: 0.1 } },
    ],
  });
}
let current;
JournalEntry.findOne = async () => current;
JournalEntry.findById = () => ({ populate: () => ({ lean: async () => current.toObject() }) });
JournalEntry.findByIdAndDelete = async () => { deleted = true; return current; };

const run = async (status, body) => { current = mk(status); saved = null; deleted = false; return svc.correctEntryFromWhatsApp("x", { phone: "+96170256769", ...body }); };

let r = await run("approved", { op: "set_grams", itemIndex: 1, grams: 40 });
console.log("approved set_grams ->", r.sentBackForReview, saved.status, saved.flags, r.entry.items[1], r.summary);
r = await run("approved", { op: "remove_item", itemIndex: 0 });
console.log("approved remove_item ->", r.sentBackForReview, saved.status, saved.flags, r.entry.totals);
r = await run("pending", { op: "remove_entry" });
console.log("pending remove_entry ->", r);
r = await run("approved", { op: "remove_entry" });
console.log("approved remove_entry ->", r.sentBackForReview, saved.status, saved.flags, r.entry.items);
try { await run("approved", { op: "remove_item", itemIndex: 9 }); } catch (e) { console.log("bad index ->", e.statusCode ?? e.status, e.message); }
process.exit(0);
