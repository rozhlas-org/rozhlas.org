import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { HonoAdapter } from "@bull-board/hono";
import type { Hono } from "hono";
import type { serveStatic as ServeStatic } from "hono/bun";
import { allQueues, type QueueName } from "./queues.ts";

type BoardOptions = NonNullable<Parameters<typeof createBullBoard>[0]["options"]>;

/**
 * Mount the Bull Board dashboard onto a Hono app at `basePath`.
 * `serveStatic` is injected by the caller (hono/bun) to keep this package
 * runtime-agnostic. `names` are what the queues are called on the page.
 */
export function mountBullBoard(
  app: Hono,
  basePath: string,
  serveStatic: typeof ServeStatic,
  { names, uiConfig }: { names?: Record<QueueName, string>; uiConfig?: BoardOptions["uiConfig"] } = {},
) {
  const serverAdapter = new HonoAdapter(serveStatic);

  createBullBoard({
    queues: allQueues().map((q) => new BullMQAdapter(q, names && { displayName: names[q.name as QueueName], description: q.name })),
    serverAdapter,
    options: { uiConfig: uiConfig ?? {} },
  });

  serverAdapter.setBasePath(basePath);
  app.route(basePath, serverAdapter.registerPlugin());
  return app;
}
