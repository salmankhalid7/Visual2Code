import { Queue } from "bullmq";
import { Redis } from "ioredis";
import dotenv from "dotenv";

dotenv.config();

const connection = new Redis(process.env.REDIS_URL || "redis://127.0.0.1:6379/0", {
  lazyConnect: true,
  maxRetriesPerRequest: null,
  connectTimeout: 5000,
});

connection.on("error", (err) => {
  console.error("Redis Error:", err);
});

const queue = new Queue("test-queue", { connection });

try {
  await queue.waitUntilReady();

  console.log("BullMQ connected successfully!");

  const job = await queue.add("ping", { hello: "bullmq" });
  console.log("Added job:", job.id);

  await job.remove();
  console.log("Removed test job:", job.id);

  await queue.close();
  await connection.quit();
} catch (error) {
  console.error("BullMQ connection failed:", error.message);
  connection.disconnect();
  process.exitCode = 1;
}
