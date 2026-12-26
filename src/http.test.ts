import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { fetchWithTimeout } from "./http.ts";

it("applies the deadline to a body that never ends", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200);
    res.write("{");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await expect(fetchWithTimeout(url, {}, 100, "Call")).rejects.toThrow("Call timed out");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
