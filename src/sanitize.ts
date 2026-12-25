const FORBIDDEN_HEADER_NAMES = new Set([
  "origin",
  "referer",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "sec-fetch-user",
]);

const PRIVATE_BLOCK_RE = /<private>[\s\S]*?<\/private>/gi;

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_API_KEY]"],
  [/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_GITHUB_TOKEN]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]"],
  [/\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, "Bearer [REDACTED_TOKEN]"],
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    "[REDACTED_PRIVATE_KEY]",
  ],
];

export function normalizeWorkerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const base = trimmed.length > 0 ? trimmed : "http://127.0.0.1:37777";
  return base.replace(/\/+$/, "");
}

export function resolveProjectScope(
  configuredProject: string,
  workspaceName: string | undefined,
  folderName: string | undefined,
): string {
  const explicit = configuredProject.trim();
  if (explicit.length > 0) {
    return explicit;
  }
  const folder = (folderName ?? "").trim();
  if (folder.length > 0) {
    return folder;
  }
  const workspace = (workspaceName ?? "").trim();
  return workspace;
}

export function stripBrowserHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_HEADER_NAMES.has(lower) || lower.startsWith("sec-fetch-")) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

export function buildWorkerHeaders(
  localApiToken: string,
  includeJsonContentType: boolean,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "claude-mem-vscode/1.0.0",
  };
  if (includeJsonContentType) {
    headers["Content-Type"] = "application/json";
  }
  const token = localApiToken.trim();
  if (token.length > 0) {
    headers["X-Claude-Mem-Token"] = token;
    headers["Authorization"] = `Bearer ${token}`;
  }
  return stripBrowserHeaders(headers);
}

export function sanitizeMemoryText(raw: string): string {
  let cleaned = raw.replace(PRIVATE_BLOCK_RE, "");
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    cleaned = cleaned.replace(pattern, replacement);
  }
  return cleaned.trim();
}
