import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, test } from "bun:test";
import {
  createMockVscodeState,
  installMockVscode,
  MockUri,
} from "./mock-vscode";

const mockState = createMockVscodeState();
installMockVscode(mockState);

// Import extension modules after installing the vscode mock hook.
const { ClaudeMemMcpProvider } = await import("../src/mcpProvider");
const { ClaudeMemWorkerClient, createNodeHttpTransport } = await import(
  "../src/client"
);
const { stripBrowserHeaders } = await import("../src/sanitize");
const { DEFAULT_CONFIG } = await import("../src/types");
const { activate } = await import("../src/extension");

interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown> | null;
}

async function startMockWorker(options?: {
  requireToken?: string;
  emptyFts?: boolean;
  crossProjectLeak?: boolean;
}) {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: Record<string, unknown> | null = null;
      if (raw.length > 0) {
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = null;
        }
      }
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const query: Record<string, string> = {};
      for (const [k, v] of u.searchParams.entries()) query[k] = v;
      requests.push({
        method: req.method ?? "GET",
        path: u.pathname,
        query,
        headers: req.headers,
        body,
      });

      if (u.pathname === "/api/health" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok", version: "17.18.1" }));
        return;
      }

      if (options?.requireToken) {
        if (
          req.headers["x-claude-mem-token"] !== options.requireToken ||
          req.headers.authorization !== `Bearer ${options.requireToken}`
        ) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Unauthorized" }));
          return;
        }
      }

      if (u.pathname === "/api/search") {
        const project = query.project ?? "";
        const observations = options?.emptyFts
          ? []
          : [
              {
                id: 11,
                title: "Auth middleware choice",
                type: "decision",
                subtitle: "Validate loopback headers",
                project,
                created_at: "2026-12-24T12:00:00Z",
              },
              ...(options?.crossProjectLeak
                ? [{ id: 99, title: "Foreign repo", project: "OtherRepo" }]
                : []),
            ];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ observations }));
        return;
      }

      if (u.pathname === "/api/context/semantic") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            context: "# Semantic Index\n- #22: Retry policy",
            count: 1,
            observations: [
              {
                id: 22,
                title: "Retry policy",
                project: String(body?.project ?? ""),
              },
            ],
          }),
        );
        return;
      }

      if (u.pathname === "/api/timeline") {
        const anchor = Number.parseInt(query.anchor ?? "0", 10);
        const project = query.project ?? "";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            observations: [
              { id: anchor - 1, title: "Before", project },
              { id: anchor, title: "Anchor", project },
              { id: anchor + 1, title: "After", project },
            ],
          }),
        );
        return;
      }

      if (u.pathname === "/api/observations/batch") {
        const project = String(body?.project ?? "");
        const ids = Array.isArray(body?.ids) ? body.ids : [];
        const observations = ids.map((id) => ({
          id,
          title: `Detail #${String(id)}`,
          narrative: "Full observation narrative.",
          facts: ["Fact 1"],
          project,
          created_at: "2026-12-24T12:00:00Z",
        }));
        if (options?.crossProjectLeak) {
          observations.push({
            id: 777,
            title: "Leaked",
            narrative: "Should be dropped",
            facts: [],
            project: "OtherRepo",
            created_at: "2026-12-24T12:00:00Z",
          });
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ observations }));
        return;
      }

      if (u.pathname === "/api/memory/save") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: 303, saved: true }));
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe("ClaudeMemMcpProvider", () => {
  test("registers pinned npx -y claude-mem@17.18.1 mcp stdio server and opt-in https://cmem.ai/api/mcp", () => {
    const config = { ...DEFAULT_CONFIG, enableHostedHttpMcp: true };
    const folderUri = MockUri.file("/tmp/workspace-a");
    const provider = new ClaudeMemMcpProvider(
      () => config,
      () => folderUri as unknown as import("vscode").Uri,
    );

    const defs = provider.provideMcpServerDefinitions({
      isCancellationRequested: false,
      onCancellationRequested: () => ({ dispose: () => {} }),
    }) as Array<Record<string, unknown>>;

    expect(defs.length).toBe(2);
    expect(defs[0].label).toBe("Claude-Mem (Local SQLite/FTS5)");
    expect(defs[0].command).toBe("npx");
    expect(defs[0].args).toEqual(["-y", "claude-mem@17.18.1", "mcp"]);
    expect(defs[0].version).toBe("17.18.1");
    expect(String(defs[0].cwd)).toBe("file:///tmp/workspace-a");

    expect(defs[1].label).toBe("Claude-Mem Cloud (cmem.ai)");
    expect(String(defs[1].uri)).toBe("https://cmem.ai/api/mcp");
    expect(defs[1].headers).toEqual({});

    config.enableHostedHttpMcp = false;
    const localOnly = provider.provideMcpServerDefinitions({
      isCancellationRequested: false,
      onCancellationRequested: () => ({ dispose: () => {} }),
    }) as Array<Record<string, unknown>>;
    expect(localOnly.length).toBe(1);
  });
});

describe("ClaudeMemWorkerClient & extension activation", () => {
  test("enforces 3-step progressive disclosure, project isolation, dual token headers, zero browser headers, and countAccess=false", async () => {
    const worker = await startMockWorker({
      requireToken: "vs-token-1",
      crossProjectLeak: true,
    });
    try {
      const client = new ClaudeMemWorkerClient(
        createNodeHttpTransport(),
        () => ({
          ...DEFAULT_CONFIG,
          workerUrl: worker.url,
          localApiToken: "vs-token-1",
        }),
        () => "sample-repo",
      );

      const health = await client.checkHealth();
      expect(health.ok).toBe(true);

      const search = await client.searchIndex("middleware");
      expect(search.ok).toBe(true);
      expect(search.observations.length).toBe(1);
      expect(search.observations[0].id).toBe(11);
      expect(worker.requests[1].query.project).toBe("sample-repo");
      expect(worker.requests[1].headers["x-claude-mem-token"]).toBe("vs-token-1");
      expect(worker.requests[1].headers.authorization).toBe("Bearer vs-token-1");
      expect(worker.requests[1].headers.origin).toBeUndefined();

      const timeline = await client.getTimeline(11, 1, 1);
      expect(timeline.ok).toBe(true);
      expect(worker.requests[2].query.anchor).toBe("11");
      expect(worker.requests[2].query.query).toBeUndefined();

      const batch = await client.getObservationsBatch([11]);
      expect(batch.ok).toBe(true);
      expect(batch.observations.length).toBe(1);
      expect(worker.requests[3].body?.countAccess).toBe(false);
    } finally {
      await worker.close();
    }
  });

  test("semantic fallback triggers only for queries >= 3 chars and saveMemory strips secrets & <private>", async () => {
    const worker = await startMockWorker({ emptyFts: true });
    try {
      const client = new ClaudeMemWorkerClient(
        createNodeHttpTransport(),
        () => ({ ...DEFAULT_CONFIG, workerUrl: worker.url }),
        () => "sample-repo",
      );

      const shortSearch = await client.searchIndex("go");
      expect(shortSearch.observations.length).toBe(0);
      expect(worker.requests.length).toBe(1);

      const semSearch = await client.searchIndex("retry");
      expect(semSearch.source).toBe("semantic");
      expect(semSearch.observations[0].id).toBe(22);
      expect(worker.requests[2].path).toBe("/api/context/semantic");

      const save = await client.saveMemory({
        text: "Use exponential backoff <private>do not leak</private> ghp_1234567890abcdefghij123456",
        title: "Retry Policy",
      });
      expect(save.ok).toBe(true);
      const saveBody = worker.requests[3].body;
      expect(String(saveBody?.text)).not.toContain("do not leak");
      expect(String(saveBody?.text)).toContain("[REDACTED_GITHUB_TOKEN]");
    } finally {
      await worker.close();
    }
  });

  test("extension activate() wires MCP provider, status bar, search command, save command, and degrades gracefully offline", async () => {
    const worker = await startMockWorker();
    try {
      mockState.configValues.workerUrl = worker.url;
      mockState.registeredProviders.length = 0;
      mockState.registeredCommands.clear();
      mockState.statusBarItems.length = 0;
      mockState.openedDocs.length = 0;
      mockState.infoMessages.length = 0;
      mockState.warningMessages.length = 0;

      const subscriptions: Array<{ dispose: () => void }> = [];
      const res = activate({
        subscriptions,
      } as unknown as import("vscode").ExtensionContext);

      await res.refreshHealth();
      expect(mockState.registeredProviders.length).toBe(1);
      expect(mockState.registeredProviders[0].id).toBe("claude-mem.mcp");
      expect(mockState.statusBarItems[0].text).toContain("Online");

      // Execute Search Project Memory command
      mockState.inputBoxQueue.push("middleware");
      await mockState.registeredCommands.get("claude-mem.searchMemory")?.();
      expect(mockState.openedDocs.length).toBe(1);
      expect(mockState.openedDocs[0].content).toContain("Detail #11");
      expect(mockState.openedDocs[0].content).toContain("Timeline Context");

      // Execute Save Selection to Memory command
      mockState.activeTextEditor = {
        document: {
          uri: MockUri.file("/tmp/sample-repo/src/app.ts"),
          getText: () => "Persist session state in SQLite",
        },
        selection: {},
      };
      mockState.inputBoxQueue.push("Session Persistence");
      await mockState.registeredCommands.get("claude-mem.saveSelection")?.();
      expect(mockState.infoMessages.some((m) => m.includes("Saved memory"))).toBe(
        true,
      );

      // Graceful offline degradation
      mockState.configValues.workerUrl = "http://127.0.0.1:1";
      await res.refreshHealth();
      expect(mockState.statusBarItems[0].text).toContain("Offline");

      for (const sub of subscriptions) sub.dispose();
    } finally {
      await worker.close();
    }
  });

  test("stripBrowserHeaders removes browser CORS/fetch headers", () => {
    expect(
      stripBrowserHeaders({
        Accept: "application/json",
        Origin: "vscode-webview://123",
        Referer: "https://example.com",
        "Sec-Fetch-Mode": "cors",
        "X-Claude-Mem-Token": "tok",
      }),
    ).toEqual({
      Accept: "application/json",
      "X-Claude-Mem-Token": "tok",
    });
  });
});
