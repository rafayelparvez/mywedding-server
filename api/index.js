
import { createApp } from "../src/app.js";
import { connect } from "../src/config/db.js";

const app = createApp();

let initializationPromise;

async function initialize() {
  await connect();
}

export default async function handler(req, res) {
  try {
    if (!initializationPromise) {
      initializationPromise = initialize().catch((error) => {
        initializationPromise = undefined;
        throw error;
      });
    }

    await initializationPromise;

    return app(req, res);
  } catch (error) {
    console.error("Backend initialization failed:", error);

    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}
