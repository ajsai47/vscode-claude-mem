import http from "node:http";
import https from "node:https";
import {
  buildWorkerHeaders,
  normalizeWorkerUrl,
  sanitizeMemoryText,
} from "./sanitize";
import type {
  BatchResult,
  ClaudeMemConfig,
  HealthResult,
  HttpRequestOptions,
  HttpResponseData,
  HttpTransport,
  ObservationRecord,
  SaveMemoryRequest,
  SaveMemoryResult,
  SearchObservation,
  SearchResult,
  TimelineEntry,
  TimelineResult,
} from "./types";

const SEMANTIC_CONTEXT_MIN_QUERY_CHARS = 3;
const DEFAULT_TIMEOUT_MS = 5000;

export function createNodeHttpTransport(
  timeoutMs = DEFAULT_TIMEOUT_MS,
): HttpTransport {
  return async (request: HttpRequestOptions): Promise<HttpResponseData> => {
    const target = new URL(request.url);
    const transport = target.protocol === "https:" ? https : http;

    return await new Promise<HttpResponseData>((resolve, reject) => {
      const req = transport.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          method: request.method,
          headers: request.headers,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json: unknown = null;
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
            resolve({
              status: res.statusCode ?? 500,
              text,
              json,
            });
          });
        },
      );
      req.on("timeout", () => {
        req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
      });
      req.on("error", reject);
      if (request.body) {
        req.write(request.body);
      }
      req.end();
    });
  };
}

export class ClaudeMemWorkerClient {
  constructor(
    private readonly transport: HttpTransport,
    private readonly getConfig: () => ClaudeMemConfig,
    private readonly getProjectScopeFn: () => string,
  ) {}

  getProjectScope(): string {
    return this.getProjectScopeFn().trim();
  }

  private getBaseUrl(): string {
    return normalizeWorkerUrl(this.getConfig().workerUrl);
  }

  async checkHealth(): Promise<HealthResult> {
    const url = `${this.getBaseUrl()}/api/health`;
    try {
      const response = await this.transport({
        url,
        method: "GET",
        headers: buildWorkerHeaders("", false),
      });
      if (response.status >= 200 && response.status < 300) {
        const body = asRecord(response.json);
        return {
          ok: true,
          offline: false,
          statusCode: response.status,
          version: typeof body?.version === "string" ? body.version : undefined,
        };
      }
      return {
        ok: false,
        offline: false,
        statusCode: response.status,
        error: `Worker returned HTTP ${response.status}`,
      };
    } catch (err) {
      return {
        ok: false,
        offline: true,
        error: formatError(err),
      };
    }
  }

  async searchIndex(query: string, limit?: number): Promise<SearchResult> {
    const project = this.getProjectScope();
    if (!project) {
      return {
        ok: false,
        offline: false,
        source: "none",
        observations: [],
        error:
          "Workspace project scope is empty. Open a folder or set claude-mem.projectName.",
      };
    }

    const config = this.getConfig();
    const trimmed = query.trim();
    const effectiveLimit = clampPositiveInt(
      limit ?? config.searchLimit,
      1,
      50,
    );

    const params = new URLSearchParams({
      format: "json",
      project,
      type: "observations",
      limit: String(effectiveLimit),
    });
    if (trimmed.length > 0) {
      params.set("query", trimmed);
    }

    const searchUrl = `${this.getBaseUrl()}/api/search?${params.toString()}`;
    try {
      const response = await this.transport({
        url: searchUrl,
        method: "GET",
        headers: buildWorkerHeaders(config.localApiToken, false),
      });
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          offline: false,
          source: "none",
          observations: [],
          error: `Search failed with HTTP ${response.status}`,
        };
      }

      const observations = extractSearchObservations(response.json).filter(
        (item) => !item.project || item.project === project,
      );
      if (observations.length > 0) {
        return {
          ok: true,
          offline: false,
          source: "fts",
          observations,
        };
      }

      if (trimmed.length >= SEMANTIC_CONTEXT_MIN_QUERY_CHARS) {
        return await this.searchSemanticFallback(
          trimmed,
          project,
          effectiveLimit,
        );
      }

      return {
        ok: true,
        offline: false,
        source: "fts",
        observations: [],
      };
    } catch (err) {
      return {
        ok: false,
        offline: true,
        source: "none",
        observations: [],
        error: formatError(err),
      };
    }
  }

  private async searchSemanticFallback(
    query: string,
    project: string,
    limit: number,
  ): Promise<SearchResult> {
    const config = this.getConfig();
    const url = `${this.getBaseUrl()}/api/context/semantic`;
    try {
      const response = await this.transport({
        url,
        method: "POST",
        headers: buildWorkerHeaders(config.localApiToken, true),
        body: JSON.stringify({
          q: query,
          project,
          limit,
          format: "index",
        }),
      });
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          offline: false,
          source: "none",
          observations: [],
          error: `Semantic context failed with HTTP ${response.status}`,
        };
      }

      const body = asRecord(response.json);
      const semanticContext =
        typeof body?.context === "string" ? body.context : undefined;
      const observations = extractSearchObservations(body).filter(
        (item) => !item.project || item.project === project,
      );
      return {
        ok: true,
        offline: false,
        source: "semantic",
        observations,
        semanticContext,
      };
    } catch (err) {
      return {
        ok: false,
        offline: true,
        source: "none",
        observations: [],
        error: formatError(err),
      };
    }
  }

  async getTimeline(
    anchorId: number,
    depthBefore = 3,
    depthAfter = 3,
  ): Promise<TimelineResult> {
    const project = this.getProjectScope();
    if (!project) {
      return {
        ok: false,
        offline: false,
        entries: [],
        error: "Workspace project scope is empty.",
      };
    }
    if (!Number.isInteger(anchorId) || anchorId <= 0) {
      return {
        ok: false,
        offline: false,
        entries: [],
        error: "Timeline anchor must be a positive integer ID.",
      };
    }

    const config = this.getConfig();
    // `anchor` is strictly mutually exclusive with `query` on /api/timeline.
    const params = new URLSearchParams({
      anchor: String(anchorId),
      depth_before: String(clampPositiveInt(depthBefore, 0, 25)),
      depth_after: String(clampPositiveInt(depthAfter, 0, 25)),
      project,
    });
    const url = `${this.getBaseUrl()}/api/timeline?${params.toString()}`;

    try {
      const response = await this.transport({
        url,
        method: "GET",
        headers: buildWorkerHeaders(config.localApiToken, false),
      });
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          offline: false,
          entries: [],
          error: `Timeline failed with HTTP ${response.status}`,
        };
      }
      const entries = extractTimelineEntries(response.json, anchorId).filter(
        (item) => !item.project || item.project === project,
      );
      return {
        ok: true,
        offline: false,
        entries,
      };
    } catch (err) {
      return {
        ok: false,
        offline: true,
        entries: [],
        error: formatError(err),
      };
    }
  }

  async getObservationsBatch(ids: number[]): Promise<BatchResult> {
    const project = this.getProjectScope();
    if (!project) {
      return {
        ok: false,
        offline: false,
        observations: [],
        error: "Workspace project scope is empty.",
      };
    }

    const cleanIds = ids.filter((id) => Number.isInteger(id) && id > 0);
    if (cleanIds.length === 0) {
      return {
        ok: true,
        offline: false,
        observations: [],
      };
    }

    const config = this.getConfig();
    const url = `${this.getBaseUrl()}/api/observations/batch`;
    try {
      const response = await this.transport({
        url,
        method: "POST",
        headers: buildWorkerHeaders(config.localApiToken, true),
        body: JSON.stringify({
          ids: cleanIds,
          project,
          countAccess: false,
          limit: cleanIds.length,
        }),
      });
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          offline: false,
          observations: [],
          error: `Batch fetch failed with HTTP ${response.status}`,
        };
      }
      const observations = extractBatchRecords(response.json).filter(
        (item) => !item.project || item.project === project,
      );
      return {
        ok: true,
        offline: false,
        observations,
      };
    } catch (err) {
      return {
        ok: false,
        offline: true,
        observations: [],
        error: formatError(err),
      };
    }
  }

  async saveMemory(input: SaveMemoryRequest): Promise<SaveMemoryResult> {
    const project = this.getProjectScope();
    if (!project) {
      return {
        ok: false,
        offline: false,
        error:
          "Workspace project scope is empty. Open a folder or set claude-mem.projectName.",
      };
    }

    const cleanedText = sanitizeMemoryText(input.text);
    if (cleanedText.length === 0) {
      return {
        ok: false,
        offline: false,
        error: "Cannot save empty or entirely private text.",
      };
    }

    const payload: Record<string, unknown> = {
      text: cleanedText,
      project,
    };
    const cleanedTitle = input.title ? sanitizeMemoryText(input.title) : "";
    if (cleanedTitle.length > 0) {
      payload.title = cleanedTitle;
    }
    const metadata: Record<string, unknown> = {
      source: "vscode-claude-mem",
    };
    if (input.filePath && input.filePath.trim().length > 0) {
      metadata.file_path = input.filePath.trim();
    }
    payload.metadata = metadata;
    if (input.cwd && input.cwd.trim().length > 0) {
      payload.cwd = input.cwd.trim();
    }

    const config = this.getConfig();
    const url = `${this.getBaseUrl()}/api/memory/save`;
    try {
      const response = await this.transport({
        url,
        method: "POST",
        headers: buildWorkerHeaders(config.localApiToken, true),
        body: JSON.stringify(payload),
      });
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          offline: false,
          error: `Save failed with HTTP ${response.status}`,
        };
      }
      const body = asRecord(response.json);
      const id =
        typeof body?.id === "number" || typeof body?.id === "string"
          ? body.id
          : undefined;
      return {
        ok: true,
        offline: false,
        id,
      };
    } catch (err) {
      return {
        ok: false,
        offline: true,
        error: formatError(err),
      };
    }
  }
}

export function formatObservationMarkdown(obs: ObservationRecord): string {
  const title = obs.title?.trim() || `Observation #${obs.id}`;
  const parts: string[] = [`# ${title}`];
  const meta = [`ID: #${obs.id}`, obs.type, obs.created_at]
    .filter((item): item is string => Boolean(item))
    .join(" · ");
  parts.push(`_${meta}_`);
  const body = obs.narrative?.trim() || obs.text?.trim() || obs.subtitle?.trim();
  if (body) {
    parts.push("");
    parts.push(body);
  }
  if (obs.facts && obs.facts.length > 0) {
    parts.push("");
    parts.push("## Facts");
    for (const fact of obs.facts) {
      parts.push(`- ${fact}`);
    }
  }
  return `${parts.join("\n")}\n`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function extractSearchObservations(payload: unknown): SearchObservation[] {
  const rec = asRecord(payload);
  const rawList = Array.isArray(rec?.observations)
    ? rec.observations
    : Array.isArray(rec?.results)
      ? rec.results
      : Array.isArray(payload)
        ? payload
        : [];
  const out: SearchObservation[] = [];
  for (const item of rawList) {
    const obj = asRecord(item);
    if (!obj || typeof obj.id !== "number") continue;
    out.push({
      id: obj.id,
      title:
        typeof obj.title === "string" && obj.title.trim().length > 0
          ? obj.title
          : `Observation #${obj.id}`,
      type: typeof obj.type === "string" ? obj.type : undefined,
      subtitle: typeof obj.subtitle === "string" ? obj.subtitle : undefined,
      project: typeof obj.project === "string" ? obj.project : undefined,
      created_at:
        typeof obj.created_at === "string" ? obj.created_at : undefined,
    });
  }
  return out;
}

function extractTimelineEntries(
  payload: unknown,
  anchorId: number,
): TimelineEntry[] {
  const rec = asRecord(payload);
  const rawList = Array.isArray(rec?.observations)
    ? rec.observations
    : Array.isArray(rec?.timeline)
      ? rec.timeline
      : Array.isArray(rec?.items)
        ? rec.items
        : Array.isArray(payload)
          ? payload
          : [];
  const out: TimelineEntry[] = [];
  for (const item of rawList) {
    const obj = asRecord(item);
    if (!obj || typeof obj.id !== "number") continue;
    out.push({
      id: obj.id,
      title:
        typeof obj.title === "string" ? obj.title : `Observation #${obj.id}`,
      type: typeof obj.type === "string" ? obj.type : undefined,
      project: typeof obj.project === "string" ? obj.project : undefined,
      created_at:
        typeof obj.created_at === "string" ? obj.created_at : undefined,
      isAnchor: obj.id === anchorId,
    });
  }
  return out;
}

function extractBatchRecords(payload: unknown): ObservationRecord[] {
  const rec = asRecord(payload);
  const rawList = Array.isArray(rec?.observations)
    ? rec.observations
    : Array.isArray(payload)
      ? payload
      : [];
  const out: ObservationRecord[] = [];
  for (const item of rawList) {
    const obj = asRecord(item);
    if (!obj || typeof obj.id !== "number") continue;
    out.push({
      id: obj.id,
      title: typeof obj.title === "string" ? obj.title : undefined,
      subtitle: typeof obj.subtitle === "string" ? obj.subtitle : undefined,
      type: typeof obj.type === "string" ? obj.type : undefined,
      text: typeof obj.text === "string" ? obj.text : undefined,
      narrative: typeof obj.narrative === "string" ? obj.narrative : undefined,
      facts: Array.isArray(obj.facts)
        ? obj.facts.filter((f): f is string => typeof f === "string")
        : undefined,
      project: typeof obj.project === "string" ? obj.project : undefined,
      created_at:
        typeof obj.created_at === "string" ? obj.created_at : undefined,
    });
  }
  return out;
}

function clampPositiveInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
