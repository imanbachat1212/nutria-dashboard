import { Router } from "express";
import { authenticate } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { validate } from "../../middleware/validate.js";
import { auditAction } from "../../middleware/audit.js";
import * as ctrl from "./webhooks.controller.js";
import {
  whatsappJournalSchema,
  whatsappRecentEntriesSchema,
  whatsappCorrectSchema,
} from "./whatsapp.validation.js";

const router = Router();

router.use(authenticate);

// POST /api/webhooks/whatsapp/journal — n8n posts one inbound WhatsApp message; a pending
// journal entry comes back (prompt-91).
//
// Gated by "journal.intake", a permission held ONLY by the scoped INTAKE_API_KEY (see
// middleware/auth.js). The unrestricted SERVICE_API_KEY still reaches it through the "*"
// wildcard, but the point of the scoped key is that n8n never needs to be given that one.
//
// Audited like every other write: an entry arriving from outside the dashboard is exactly the
// kind of thing worth being able to trace afterwards.
router.post(
  "/whatsapp/journal",
  requirePermission("journal.intake"),
  validate(whatsappJournalSchema),
  auditAction("create", "journal_entry"),
  ctrl.whatsappJournal,
);

// GET /api/webhooks/whatsapp/journal/recent — the client's own recent meal entries with item
// indexes, so a correction ("remove the soymilk") can be pointed at the right item. Same
// "journal.intake" scope as the write above: n8n's key already carries it, so no key rotation.
router.get(
  "/whatsapp/journal/recent",
  requirePermission("journal.intake"),
  validate(whatsappRecentEntriesSchema),
  ctrl.whatsappRecentEntries,
);

// PATCH /api/webhooks/whatsapp/journal/:id/correct — a client removes or re-weighs something
// they logged. Applies immediately; an already-approved entry goes back to the dietitian's
// queue flagged "client_corrected". Scoped to the client that owns `phone`.
router.patch(
  "/whatsapp/journal/:id/correct",
  requirePermission("journal.intake"),
  validate(whatsappCorrectSchema),
  auditAction("update", "journal_entry"),
  ctrl.whatsappCorrect,
);

export default router;
