
import { MongoClient } from "mongodb";
import { env } from "./env.js";

// The driver's 30s default would outlast the function's maxDuration when Atlas
// is unreachable; fail sooner so the error is logged and answered with a 503.
export const client = new MongoClient(env.MONGODB_URI, {
  serverSelectionTimeoutMS: 10_000,
});

export const db = client.db("mywedding");

let connectionPromise;

export async function connect() {
  if (!connectionPromise) {
    connectionPromise = client.connect()
      .then(async () => {
        await db.admin().ping();
        return client;
      })
      .catch((error) => {
        connectionPromise = undefined;
        throw error;
      });
  }

  return connectionPromise;
}

export async function close() {
  if (!connectionPromise) return;

  try {
    await connectionPromise;
  } finally {
    connectionPromise = undefined;
    await client.close();
  }
}
