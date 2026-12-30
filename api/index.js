import { createApp } from "../src/app.js";
import { connect } from "../src/config/db.js";
import {
  ensureCollections,
  ensureIndexes,
} from "../src/db/collections.js";

const app = createApp();

let initializationPromise;

async function initialize() {
  await connect();
  await ensureCollections();
  await ensureIndexes();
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
    console.error("API initialization error:", error);

    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
}