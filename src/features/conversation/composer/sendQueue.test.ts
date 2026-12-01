// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from "vitest";
import { createSendQueue } from "./sendQueue";

test("runs in order, also after one that failed", async () => {
  const queue = createSendQueue();
  const log: string[] = [];
  let release = () => {};
  const first = queue.enqueue(async () => {
    log.push("first starts");
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    log.push("first ends");
    throw new Error("no");
  });
  const second = queue.enqueue(async () => {
    log.push("second");
    return 2;
  });
  const failed = expect(first).rejects.toThrow("no");
  await Promise.resolve();
  expect(log).toEqual(["first starts"]);
  release();
  await failed;
  expect(await second).toBe(2);
  expect(log).toEqual(["first starts", "first ends", "second"]);
});
