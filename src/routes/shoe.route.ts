import { Router } from "express";

import {
  getShoes,
  getShoeById,
  createShoe,
  updateShoe,
  deleteShoe,
} from "../controllers/shoe.controller";

import { authenticate } from "../middleware/auth.middleware";
import { authorizeAdmin } from "../middleware/admin.middleware";

const router = Router();

// Melihat shoe
router.get("/", getShoes);
router.get("/:id", getShoeById);

// Khusus admin
router.post("/", authenticate, authorizeAdmin, createShoe);
router.put("/:id", authenticate, authorizeAdmin, updateShoe);
router.delete("/:id", authenticate, authorizeAdmin, deleteShoe);

export default router;
