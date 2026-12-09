import { Router } from "express";
import { authenticate } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { validate } from "../../middleware/validate.js";
import { auditAction } from "../../middleware/audit.js";
import * as ctrl from "./messages.controller.js";
import {
  threadParamsSchema,
  sendMessageSchema,
  createQuickReplySchema,
  updateQuickReplySchema,
  quickReplyParamsSchema,
  attentionParamsSchema,
} from "./messages.validation.js";

const router = Router();

router.use(authenticate);

// Dashboard-authenticated reads, gated by the same messages.* permissions already in seed.js —
// this is Sura looking at her own clients' conversations, not automation. The service key can
// reach these too via its "*" wildcard; the scoped INTAKE_API_KEY deliberately cannot.
router.get("/", requirePermission("messages.read"), ctrl.listConversations);

// Before /:clientId, or Express matches "status" as the param.
router.get("/status", requirePermission("messages.read"), ctrl.getStatus);

// Quick-reply templates. Declared before the /:clientId routes so "quick-replies" is never read
// as a client id.
router.get("/quick-replies", requirePermission("messages.read"), ctrl.listQuickReplies);
router.post(
  "/quick-replies",
  requirePermission("messages.create"),
  validate(createQuickReplySchema),
  auditAction("create", "quick_reply"),
  ctrl.createQuickReply,
);
router.patch(
  "/quick-replies/:id",
  requirePermission("messages.update"),
  validate(updateQuickReplySchema),
  auditAction("update", "quick_reply"),
  ctrl.updateQuickReply,
);
router.delete(
  "/quick-replies/:id",
  requirePermission("messages.delete"),
  validate(quickReplyParamsSchema),
  auditAction("delete", "quick_reply"),
  ctrl.deleteQuickReply,
);

router.post(
  "/send",
  requirePermission("messages.create"),
  validate(sendMessageSchema),
  auditAction("create", "message"),
  ctrl.send,
);

// "I dealt with this": clears a flagged-and-never-logged request from the review list.
router.patch(
  "/:messageId/attention/resolve",
  requirePermission("messages.create"),
  validate(attentionParamsSchema),
  auditAction("update", "message"),
  ctrl.resolveAttention,
);

// Opening a thread marks it read. Gated by messages.read: it only records that she looked.
router.post(
  "/:clientId/read",
  requirePermission("messages.read"),
  validate(threadParamsSchema),
  ctrl.markRead,
);

router.get(
  "/:clientId",
  requirePermission("messages.read"),
  validate(threadParamsSchema),
  ctrl.getThread,
);

export default router;
