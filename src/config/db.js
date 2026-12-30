
import { MongoClient } from "mongodb";
import { env } from "./env.js";

export const client = new MongoClient(env.MONGODB_URI);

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
