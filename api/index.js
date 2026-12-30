import { createApp } from "../src/app.js";
import { connect } from "../src/config/db.js";

const app = createApp();

let initializationPromise;

export default async function handler(req, res) {
  try {
    if (!initializationPromise) {
      initializationPromise = connect().catch((error) => {
        initializationPromise = undefined;
        throw error;
      });
    }

    await initializationPromise;

    return app(req, res);
  } catch (error) {
    console.error("[Vercel] Backend initialization failed:", error);

    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}