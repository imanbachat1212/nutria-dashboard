import PhotoBatch from "./photo-batch.model.js";

// How long the first photo waits for the others, in ms. WhatsApp can deliver photos sent together
// 5-10 seconds apart (each one also has to be downloaded first), so the window is generous and it
// is EXTENDED every time another photo joins, up to MAX_WINDOW_MS after the batch was opened.
export const WAIT_MS = Number(process.env.PHOTO_BATCH_WAIT_MS) || 12000;
const EXTEND_MS = Number(process.env.PHOTO_BATCH_EXTEND_MS) || 8000;
const MAX_WINDOW_MS = 30000;
const GRACE_MS = 400;
const MAX_MEMBERS = 4;
const MAX_IMAGE_CHARS = 6 * 1024 * 1024; // one photo, as base64
const MAX_TOTAL_CHARS = 12 * 1024 * 1024; // all photos of a batch (Mongo documents are capped at 16 MB)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A photo arrived. Returns { role, batchId } where role is
 *  - "leader"   this photo opened the batch: wait, claim, and answer for all of them
 *  - "follower" it joined a batch that is open: do not answer, the leader will
 *  - "solo"     not batched (no usable image, too big, or the batch could not be joined): answer it alone
 */
export async function joinPhotoBatch({ phone, messageId, imageBase64, imageMime, text }) {
  if (!phone || !messageId || !imageBase64 || imageBase64.length > MAX_IMAGE_CHARS) return { role: "solo", batchId: null };

  const member = {
    messageId: String(messageId),
    imageBase64,
    imageMime: imageMime || "image/jpeg",
    text: String(text || "").slice(0, 1000),
    at: new Date(),
  };
  const size = imageBase64.length;

  // A batch whose leader never came back (a crashed run) must not block this client forever.
  await PhotoBatch.updateMany(
    { phone, claimed: false, waitUntil: { $lt: new Date(Date.now() - 30_000) } },
    { $set: { claimed: true, claimedAt: new Date() } }
  );

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const now = new Date();
    // Join the open batch, if there is one with room.
    const joined = await PhotoBatch.findOneAndUpdate(
      {
        phone,
        claimed: false,
        waitUntil: { $gt: now },
        "members.messageId": { $ne: member.messageId },
        [`members.${MAX_MEMBERS - 1}`]: { $exists: false },
        totalBytes: { $lte: MAX_TOTAL_CHARS - size },
      },
      { $push: { members: member }, $inc: { totalBytes: size } },
      { new: true, projection: { _id: 1, createdAt: 1 } }
    ).lean();
    if (joined) {
      // Another photo may follow this one: keep the window open a little longer (never past the cap).
      const extended = Math.min(Date.now() + EXTEND_MS, new Date(joined.createdAt).getTime() + MAX_WINDOW_MS);
      await PhotoBatch.updateOne({ _id: joined._id, claimed: false }, { $max: { waitUntil: new Date(extended) } });
      return { role: "follower", batchId: String(joined._id) };
    }

    // No open batch: open one. The unique index means only one of two simultaneous photos wins.
    try {
      const created = await PhotoBatch.create({
        phone,
        members: [member],
        totalBytes: size,
        waitUntil: new Date(now.getTime() + WAIT_MS),
      });
      return { role: "leader", batchId: String(created._id) };
    } catch (err) {
      if (err?.code !== 11000) throw err;
      await sleep(80 + attempt * 120); // somebody else just opened it: loop and join theirs
    }
  }
  return { role: "solo", batchId: null };
}

/**
 * The leader asks for everything in its batch. It waits (here, not in n8n) until the batch window
 * has closed so photos that arrive a moment later are included, then closes the batch.
 * Returns { members: [{ messageId, imageBase64, imageMime, text }] }, oldest first; empty when the
 * batch is gone or was already claimed.
 */
export async function claimPhotoBatch({ phone, batchId }) {
  // Wait until the window has closed. A photo that joins meanwhile pushes waitUntil forward, so
  // look again after each sleep.
  for (let i = 0; i < 12; i += 1) {
    const open = await PhotoBatch.findOne({ _id: batchId, phone, claimed: false }).select("waitUntil").lean();
    if (!open) return { members: [] };
    const wait = new Date(open.waitUntil).getTime() - Date.now() + GRACE_MS;
    if (wait <= 0) break;
    await sleep(wait);
  }

  const doc = await PhotoBatch.findOneAndUpdate(
    { _id: batchId, phone, claimed: false },
    { $set: { claimed: true, claimedAt: new Date() } },
    { new: true }
  ).lean();
  if (!doc) return { members: [] };
  const members = [...(doc.members || [])].sort((a, b) => new Date(a.at) - new Date(b.at));
  return { members };
}

/**
 * The photos the client sent most recently, for a text message that talks about "this picture" without
 * attaching one (the photo and the question arrive as two separate WhatsApp messages). Looks at the newest
 * batch of this phone, claimed or not, no older than withinMinutes. Returns { members: [...], at } oldest first;
 * empty when there is none.
 */
export async function latestPhotoBatch({ phone, withinMinutes }) {
  const minutes = Math.min(Math.max(Number(withinMinutes) || 15, 1), 60);
  const since = new Date(Date.now() - minutes * 60_000);
  const doc = await PhotoBatch.findOne({ phone, createdAt: { $gte: since } }).sort({ createdAt: -1 }).lean();
  if (!doc) return { members: [], at: null };
  const members = [...(doc.members || [])]
    .sort((a, b) => new Date(a.at) - new Date(b.at))
    .map((m) => ({ messageId: m.messageId, imageBase64: m.imageBase64, imageMime: m.imageMime, text: m.text }));
  return { members, at: doc.createdAt };
}
