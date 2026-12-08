import app from "./app";
import { assertAuthConfig } from "./config/auth";
import { ensureApplicationSchema, initializeDatabase } from "./config/database";

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  try {
    assertAuthConfig();

    await initializeDatabase();
    await ensureApplicationSchema();

    app.listen(PORT, "0.0.0.0", () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error("Failed to start server:", error);
    process.exit(1);
  }
}

startServer();
