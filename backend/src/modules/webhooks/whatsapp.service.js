import Client from "../clients/client.model.js";
import { createEntry, computeTotals, deleteEntry, getEntryById } from "../journal/journal.service.js";
import JournalEntry from "../journal/journal-entry.model.js";
import { normalizePhone } from "../../lib/phone.js";
import { uploadImage } from "../../lib/storage.js";
import { ApiError } from "../../lib/ApiError.js";
import { learnPortions } from "../clients/portions.service.js";

// WhatsApp → journal intake (prompt-91).
//
// This module contains NO WhatsApp-specific code on purpose: no signature verification, no
// Meta/Green API client, no media-token handling. n8n owns the WhatsApp connection and hands
// this endpoint already-parsed input — a sender number, optional text, optional photo URL.
// Everything here is ordinary application logic, which is what makes it testable with curl.

// A WhatsApp media URL is short-lived and usually needs the provider's own credentials to
// fetch, so storing it as the permanent reference would leave a dead link within hours. The
// photo is pulled once, here, and re-uploaded to our own bucket via the same uploadImage()
// every other image in the app goes through.
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const PHOTO_FETCH_TIMEOUT_MS = 15_000;

async function fetchPhotoBuffer(photoUrl) {
  let parsed;
  try {
    parsed = new URL(photoUrl);
  } catch {
    throw new ApiError(400, "photoUrl is not a valid URL");
  }
  // The server fetches a URL the caller supplied, so restrict the scheme rather than letting
  // file:// or similar through. The caller is authenticated with a scoped key, which is the
  // main control here; this is the cheap second line.
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ApiError(400, "photoUrl must be an http(s) URL");
  }

  let res;
  try {
    res = await fetch(photoUrl, {
      signal: AbortSignal.timeout(PHOTO_FETCH_TIMEOUT_MS),
      // Identify ourselves: a WhatsApp media host won't care, but plenty of general-purpose
      // CDNs reject the default fetch agent outright (Wikimedia answers it with a 400), and
      // that failure mode is indistinguishable from a broken link in the logs.
      headers: { "user-agent": "Nutria-Intake/1.0 (+journal photo fetch)" },
    });
  } catch (err) {
    // 502, not 500: the failure is upstream, and n8n should treat it as "retry the media
    // download" rather than "this payload is broken".
    throw new ApiError(502, `Couldn't download photoUrl: ${err.message}`);
  }
  if (!res.ok) {
    throw new ApiError(502, `Couldn't download photoUrl: upstream responded ${res.status}`);
  }

  const declared = Number(res.headers.get("content-length"));
  if (declared && declared > MAX_PHOTO_BYTES) {
    throw new ApiError(413, `Photo is larger than ${MAX_PHOTO_BYTES / 1024 / 1024} MB`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  // Re-checked after the read: content-length is a claim, not a guarantee.
  if (buffer.length > MAX_PHOTO_BYTES) {
    throw new ApiError(413, `Photo is larger than ${MAX_PHOTO_BYTES / 1024 / 1024} MB`);
  }
  if (buffer.length === 0) {
    throw new ApiError(502, "photoUrl returned an empty response");
  }
  return buffer;
}

// Matching is by exact phone equality AFTER running the sender through the same
// normalizePhone() that clients.service.js runs on every phone it stores — so both sides of
// the comparison are produced by one function and can't drift into different conventions.
// Client.phone is uniquely indexed, so a match is unambiguous by construction.
export async function findClientByPhone(rawPhone) {
  const phone = normalizePhone(rawPhone);
  if (!phone) return { phone: null, client: null };
  const client = await Client.findOne({ phone })
    .select("_id phone archived profile.firstName profile.lastName")
    .lean();
  return { phone, client };
}

export async function createJournalEntryFromWhatsApp(data, actor) {
  const { phone, client } = await findClientByPhone(data.phone);

  // No match → reject, loudly. The alternative (park it somewhere for triage) isn't available
  // without inventing a placeholder Client: JournalEntry.client is `required` and there is no
  // "unassigned" bucket, so an unmatched entry would either fail validation or force a fake
  // client into the roster. A 404 keeps the bad data out of the chart and hands n8n something
  // it can branch on, and echoing the normalized number back makes the usual cause —
  // a formatting mismatch — visible immediately instead of looking like a missing client.
  if (!client) {
    throw new ApiError(404, `No client matches the WhatsApp number ${phone ?? data.phone}`, {
      code: "client_not_found",
      normalizedPhone: phone,
      receivedPhone: data.phone,
    });
  }

  const photo = data.photoUrl ? await uploadImage(await fetchPhotoBuffer(data.photoUrl), "journal") : null;

  // The journal source enum has no plain "whatsapp" value — it distinguishes whatsapp-text
  // from whatsapp-photo, and the Journal Review page already renders a different icon and
  // label for each. A payload carrying a photo is a photo log even when text came with it.
  const source = data.photoUrl ? "whatsapp-photo" : "whatsapp-text";

  // An `exercise` object in the payload is what makes this an activity log (prompt-95). n8n
  // already classifies intent before it calls here, so the payload's shape carries the decision
  // — there's no separate `kind` flag that could contradict the fields actually sent.
  //
  // This is the ONLY inbound write path, deliberately. A second endpoint for activity would
  // need its own copy of phone normalisation, client matching, the 404 shape and the source
  // field, and the day those copies disagree is the day a gym session is filed against the
  // wrong client.
  const isExercise = !!data.exercise;

  // Straight through journal.service.js's own createEntry — the single entry-creation path.
  // It is what forces status "pending" for any non-dashboard source and what preserves
  // confidence/flags, so intake inherits that behaviour instead of restating it.
  const created = await createEntry(
    {
      client: client._id,
      date: data.date ? new Date(data.date) : new Date(),
      kind: isExercise ? "exercise" : "meal",
      // Both stay empty for an activity even if a payload carried them: a gym session has no
      // meal slot and no food items, and an exercise entry that smuggled items through would
      // be food as far as every total in the app is concerned.
      mealSlot: isExercise ? null : (data.mealSlot ?? null),
      items: isExercise ? [] : (data.items ?? []),
      exercise: isExercise
        ? {
            type: data.exercise.type,
            minutes: data.exercise.minutes ?? null,
            intensity: data.exercise.intensity ?? null,
            burnedCalories: data.exercise.burnedCalories ?? null,
          }
        : null,
      source,
      // "[photo]" mirrors the convention documented on the model's rawMessage field, so a
      // photo-only log still reads as something in the review list rather than a blank row.
      // "[activity]" is the same idea for an exercise payload sent without any text — the meal
      // path can't reach it, since a meal with neither message nor photo fails validation.
      rawMessage: data.message?.trim() || (data.photoUrl ? "[photo]" : "[activity]"),
      photo,
      confidence: data.confidence ?? null,
      flags: data.flags ?? [],
    },
    actor,
  );

  // Learning a usual portion must never fail the log itself.
  if (!isExercise && data.portionHints?.length) {
    try {
      await learnPortions(client._id, data.portionHints);
    } catch (err) {
      console.error("[portions] learn failed:", err.message);
    }
  }
  return created;
}


// ── Client corrections (WhatsApp) ───────────────────────────────────────────
//
// Policy (agreed with the dietitian): a correction changes the journal IMMEDIATELY, so the
// client's running total is right straight away. If the entry had already been approved, it goes
// back to "pending" with a "client_corrected" flag and a line in `changes`, so the dietitian
// sees exactly what moved and re-approves it. Nothing a client can say bypasses her review.

const round1 = (v) => Math.round(v * 10) / 10;

function compactEntry(e) {
  return {
    id: String(e._id),
    date: e.date,
    mealSlot: e.mealSlot ?? null,
    status: e.status,
    flags: e.flags || [],
    items: (e.items || []).map((it, index) => ({
      index,
      label: it.label,
      grams: it.grams ?? null,
      calories: it.macros ? it.macros.calories : null,
      // Full macros, so a replacement ("it's not X, it's Y") can give back exactly what the removed item
      // used up of today's targets, not just its calories.
      macros: it.macros
        ? {
            calories: it.macros.calories,
            protein: it.macros.protein,
            carbs: it.macros.carbs,
            fat: it.macros.fat,
            fiber: it.macros.fiber ?? 0,
          }
        : null,
    })),
    totals: computeTotals(e.items || []),
  };
}

// The client's meal entries from the last `hours` hours, oldest first, excluding rejected ones
// (they do not count toward anything). Item indexes are what a correction refers to.
export async function listRecentEntriesFromWhatsApp({ phone, hours }) {
  const { client } = await findClientByPhone(phone);
  if (!client) {
    throw new ApiError(404, `No client matches the WhatsApp number ${phone}`, { code: "client_not_found" });
  }
  const since = new Date(Date.now() - hours * 3600 * 1000);
  const entries = await JournalEntry.find({
    client: client._id,
    kind: "meal",
    status: { $ne: "rejected" },
    date: { $gte: since },
  })
    .sort("date")
    .lean();
  return { entries: entries.map(compactEntry) };
}

export async function correctEntryFromWhatsApp(id, body) {
  const { client } = await findClientByPhone(body.phone);
  if (!client) {
    throw new ApiError(404, `No client matches the WhatsApp number ${body.phone}`, { code: "client_not_found" });
  }
  // Scoped to the client: an id that belongs to anyone else is simply "not found".
  const entry = await JournalEntry.findOne({ _id: id, client: client._id, kind: "meal" });
  if (!entry) throw new ApiError(404, "Journal entry not found for this client", { code: "entry_not_found" });

  const wasReviewed = entry.status === "approved" || entry.status === "edited";
  const describe = (it) => `${it.label}${it.grams != null ? ` (${it.grams} g` : " ("}${it.macros ? `, ${it.macros.calories} kcal)` : ")"}`;
  let op = body.op;
  let summary;

  if (op === "remove_entry") {
    summary = `Removed whole entry: ${entry.items.map(describe).join(", ") || "(no items)"}`;
    entry.items = [];
  } else {
    const item = entry.items[body.itemIndex];
    if (!item) throw new ApiError(404, "That item is not in this entry", { code: "item_not_found" });
    if (op === "remove_item") {
      summary = `Removed ${describe(item)}`;
      entry.items.splice(body.itemIndex, 1);
    } else {
      // set_grams: nutrition is linear in weight, so the stored macros are scaled exactly. An
      // item with no stored weight or macros cannot be rescaled honestly; the caller removes it
      // and logs a new one instead.
      if (!item.grams || !item.macros) {
        throw new ApiError(422, "This item has no stored weight or nutrition to rescale", { code: "cannot_rescale" });
      }
      const before = describe(item);
      const f = body.grams / item.grams;
      const m = item.macros;
      item.macros = {
        calories: Math.round(m.calories * f),
        protein: round1(m.protein * f),
        carbs: round1(m.carbs * f),
        fat: round1(m.fat * f),
        fiber: round1((m.fiber || 0) * f),
      };
      item.grams = body.grams;
      entry.markModified("items");
      summary = `Changed ${before} to ${describe(item)}`;
    }
  }

  // Nothing left in an entry nobody had reviewed: delete it outright. Nobody saw it, so there is
  // nothing to notify anyone about.
  if (entry.items.length === 0 && !wasReviewed) {
    await deleteEntry(entry._id);
    return { deleted: true, summary, sentBackForReview: false };
  }

  const flag = entry.items.length === 0 ? "client_removed" : "client_corrected";
  if (!entry.flags.includes(flag)) entry.flags.push(flag);
  entry.changes.push({ op, summary, wasStatus: entry.status });
  // Both an approved entry and a still-pending one that the client edited need a fresh look:
  // what she would approve is no longer what the client first sent.
  entry.status = "pending";
  entry.note = [entry.note, `Client: ${summary}`].filter(Boolean).join("\n");
  await entry.save();

  // She just told us the real weight: remember it straight away.
  if (op === "set_grams") {
    try {
      const changed = entry.items[body.itemIndex];
      if (changed) await learnPortions(client._id, [{ label: changed.label, food: changed.food ? String(changed.food) : null, grams: body.grams }], { corrected: true });
    } catch (err) {
      console.error("[portions] learn failed:", err.message);
    }
  }

  const saved = await getEntryById(entry._id);
  return { deleted: false, summary, sentBackForReview: wasReviewed, entry: compactEntry(saved) };
}
