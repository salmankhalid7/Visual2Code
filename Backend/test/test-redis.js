import { Redis } from "ioredis";
import dotenv from "dotenv";

dotenv.config();

const redis = new Redis(process.env.REDIS_URL || "redis://127.0.0.1:6379/0", {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
});

redis.on("error", (err) => {
  console.error("Redis Error:", err);
});

try {
  await redis.connect();

  console.log("Redis connected successfully!");

  await redis.set("visual2code:test", "Redis is working");

  const result = await redis.get("visual2code:test");

  console.log("Test Result:", result);

  await redis.quit();
} catch (error) {
  console.error("Redis connection failed:", error.message);
  process.exitCode = 1;
}