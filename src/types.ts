export interface ClaudeMemConfig {
  workerUrl: string;
  localApiToken: string;
  projectName: string;
  enableLocalStdioMcp: boolean;
  enableHostedHttpMcp: boolean;
  searchLimit: number;
}

export const DEFAULT_CONFIG: ClaudeMemConfig = {
  workerUrl: "http://127.0.0.1:37777",
  localApiToken: "",
  projectName: "",
  enableLocalStdioMcp: true,
  enableHostedHttpMcp: false,
  searchLimit: 10,
};

export interface HttpRequestOptions {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
}

export interface HttpResponseData {
  status: number;
  text: string;
  json: unknown;
}

export type HttpTransport = (
  request: HttpRequestOptions,
) => Promise<HttpResponseData>;

export interface HealthResult {
  ok: boolean;
  offline: boolean;
  statusCode?: number;
  version?: string;
  error?: string;
}

export interface SearchObservation {
  id: number;
  title: string;
  type?: string;
  subtitle?: string;
  project?: string;
  created_at?: string;
}

export interface SearchResult {
  ok: boolean;
  offline: boolean;
  source: "fts" | "semantic" | "none";
  observations: SearchObservation[];
  semanticContext?: string;
  error?: string;
}

export interface TimelineEntry {
  id: number;
  title: string;
  type?: string;
  project?: string;
  created_at?: string;
  isAnchor: boolean;
}

export interface TimelineResult {
  ok: boolean;
  offline: boolean;
  entries: TimelineEntry[];
  error?: string;
}

export interface ObservationRecord {
  id: number;
  title?: string;
  subtitle?: string;
  type?: string;
  text?: string;
  narrative?: string;
  facts?: string[];
  project?: string;
  created_at?: string;
}

export interface BatchResult {
  ok: boolean;
  offline: boolean;
  observations: ObservationRecord[];
  error?: string;
}

export interface SaveMemoryRequest {
  text: string;
  title?: string;
  filePath?: string;
  cwd?: string;
}

export interface SaveMemoryResult {
  ok: boolean;
  offline: boolean;
  id?: number | string;
  error?: string;
}
