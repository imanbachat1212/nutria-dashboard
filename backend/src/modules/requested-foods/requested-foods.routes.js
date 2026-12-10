import { Router } from "express";
import { authenticate } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { validate } from "../../middleware/validate.js";
import { auditAction } from "../../middleware/audit.js";
import * as ctrl from "./requested-foods.controller.js";
import { listRequestedFoodsSchema, decideRequestedFoodSchema } from "./requested-foods.validation.js";

const router = Router();
router.use(authenticate);

router.get("/", requirePermission("foods.read"), validate(listRequestedFoodsSchema), ctrl.list);
router.get("/count", requirePermission("foods.read"), ctrl.count);
router.post(
  "/:id/decision",
  requirePermission("foods.update"),
  validate(decideRequestedFoodSchema),
  auditAction("update", "food"),
  ctrl.decide
);

export default router;
