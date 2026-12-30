
import { MongoClient } from "mongodb";
import { env } from "./env.js";

// Serverless-friendly options: on Vercel each concurrent function instance
// gets its own client/pool, so cap the pool (the driver default is 100) to
// avoid exhausting Atlas connections. serverSelectionTimeoutMS must stay
// well under the 30s function limit (vercel.json maxDuration) — the driver
// default is 30s, which lets Vercel kill the function mid-connect and
// answer FUNCTION_INVOCATION_FAILED instead of our JSON 500.
export const client = new MongoClient(env.MONGODB_URI, {
  maxPoolSize: 10,
  serverSelectionTimeoutMS: 5000,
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
