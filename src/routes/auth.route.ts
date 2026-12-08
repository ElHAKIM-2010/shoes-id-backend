import { Router } from "express";
import { register, login, getProfile } from "../controllers/auth.controller";
import { authenticate } from "../middleware/auth.middleware";

const router = Router();

router.post("/register", register);
router.post("/login", login);

// Endpoint yang membutuhkan login
router.get("/me", authenticate, getProfile);

export default router;
