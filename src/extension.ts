import * as path from "node:path";
import * as vscode from "vscode";
import {
  ClaudeMemWorkerClient,
  createNodeHttpTransport,
  formatObservationMarkdown,
} from "./client";
import { CLAUDE_MEM_PROVIDER_ID, ClaudeMemMcpProvider } from "./mcpProvider";
import { resolveProjectScope } from "./sanitize";
import { ClaudeMemConfig, DEFAULT_CONFIG } from "./types";

const HEALTH_POLL_INTERVAL_MS = 30_000;

export function readClaudeMemConfig(): ClaudeMemConfig {
  const cfg = vscode.workspace.getConfiguration("claude-mem");
  return {
    workerUrl: cfg.get<string>("workerUrl", DEFAULT_CONFIG.workerUrl),
    localApiToken: cfg.get<string>(
      "localApiToken",
      DEFAULT_CONFIG.localApiToken,
    ),
    projectName: cfg.get<string>("projectName", DEFAULT_CONFIG.projectName),
    enableLocalStdioMcp: cfg.get<boolean>(
      "enableLocalStdioMcp",
      DEFAULT_CONFIG.enableLocalStdioMcp,
    ),
    enableHostedHttpMcp: cfg.get<boolean>(
      "enableHostedHttpMcp",
      DEFAULT_CONFIG.enableHostedHttpMcp,
    ),
    searchLimit: cfg.get<number>("searchLimit", DEFAULT_CONFIG.searchLimit),
  };
}

export function getActiveWorkspaceScope(config: ClaudeMemConfig): string {
  const primaryFolder = vscode.workspace.workspaceFolders?.[0];
  return resolveProjectScope(
    config.projectName,
    vscode.workspace.name,
    primaryFolder?.name,
  );
}

export function activate(context: vscode.ExtensionContext): {
  client: ClaudeMemWorkerClient;
  mcpProvider: ClaudeMemMcpProvider;
  refreshHealth: () => Promise<void>;
} {
  const mcpProvider = new ClaudeMemMcpProvider(
    readClaudeMemConfig,
    () => vscode.workspace.workspaceFolders?.[0]?.uri,
  );
  context.subscriptions.push(mcpProvider);

  if (
    typeof vscode.lm?.registerMcpServerDefinitionProvider === "function"
  ) {
    context.subscriptions.push(
      vscode.lm.registerMcpServerDefinitionProvider(
        CLAUDE_MEM_PROVIDER_ID,
        mcpProvider,
      ),
    );
  }

  const client = new ClaudeMemWorkerClient(
    createNodeHttpTransport(),
    readClaudeMemConfig,
    () => getActiveWorkspaceScope(readClaudeMemConfig()),
  );

  const statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );
  statusBarItem.command = "claude-mem.checkHealth";
  statusBarItem.text = "$(database) Claude-Mem: ...";
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  const refreshHealth = async (): Promise<void> => {
    const status = await client.checkHealth();
    const project = client.getProjectScope() || "no workspace";
    if (status.ok) {
      statusBarItem.text = "$(database) Claude-Mem: Online";
      statusBarItem.tooltip = `Claude-Mem worker online (project: ${project})`;
    } else {
      statusBarItem.text = "$(database) Claude-Mem: Offline";
      statusBarItem.tooltip = `Claude-Mem worker offline (${status.error ?? "unreachable"})`;
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("claude-mem.checkHealth", async () => {
      const status = await client.checkHealth();
      await refreshHealth();
      if (status.ok) {
        void vscode.window.showInformationMessage(
          `Claude-Mem worker online (project: ${client.getProjectScope() || "unscoped"}).`,
        );
      } else {
        void vscode.window.showWarningMessage(
          `Claude-Mem worker offline (${status.error ?? "unreachable"}).`,
        );
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claude-mem.searchMemory", async () => {
      await runSearchCommand(client);
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claude-mem.saveSelection", async () => {
      await runSaveSelectionCommand(client);
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("claude-mem")) {
        mcpProvider.notifyChanged();
        void refreshHealth();
      }
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      mcpProvider.notifyChanged();
      void refreshHealth();
    }),
  );

  const pollTimer = setInterval(() => {
    void refreshHealth();
  }, HEALTH_POLL_INTERVAL_MS);
  context.subscriptions.push({
    dispose: () => clearInterval(pollTimer),
  });

  void refreshHealth();

  return { client, mcpProvider, refreshHealth };
}

export function deactivate(): void {
  // Subscriptions are disposed automatically by VS Code.
}

async function runSearchCommand(client: ClaudeMemWorkerClient): Promise<void> {
  const project = client.getProjectScope();
  if (!project) {
    void vscode.window.showWarningMessage(
      "Open a workspace folder or set claude-mem.projectName before searching memory.",
    );
    return;
  }

  const query = await vscode.window.showInputBox({
    title: `Claude-Mem: Search Project Memory (${project})`,
    prompt: "Enter keywords to search persistent project observations",
    placeHolder: "e.g. authentication, database migration, retry policy",
  });
  if (query === undefined) {
    return;
  }

  const search = await client.searchIndex(query);
  if (!search.ok) {
    void vscode.window.showWarningMessage(
      search.offline
        ? "Claude-Mem worker is offline. Start the worker on 127.0.0.1:37777."
        : search.error ?? "Search failed.",
    );
    return;
  }

  if (search.observations.length === 0 && search.semanticContext) {
    const doc = await vscode.workspace.openTextDocument({
      language: "markdown",
      content: `# Claude-Mem Semantic Context (${project})\n\n${search.semanticContext}\n`,
    });
    await vscode.window.showTextDocument(doc, { preview: true });
    return;
  }

  if (search.observations.length === 0) {
    void vscode.window.showInformationMessage(
      `No Claude-Mem observations matched "${query}" in ${project}.`,
    );
    return;
  }

  const picked = await vscode.window.showQuickPick(
    search.observations.map((obs) => ({
      label: `#${obs.id} ${obs.title}`,
      description: [obs.type, obs.created_at].filter(Boolean).join(" · "),
      detail: obs.subtitle,
      observationId: obs.id,
    })),
    {
      title: `Claude-Mem Results (${project})`,
      placeHolder: "Select an observation to load full details",
    },
  );
  if (!picked) {
    return;
  }

  const [timeline, batch] = await Promise.all([
    client.getTimeline(picked.observationId, 2, 2),
    client.getObservationsBatch([picked.observationId]),
  ]);

  if (!batch.ok || batch.observations.length === 0) {
    void vscode.window.showWarningMessage(
      batch.offline
        ? "Claude-Mem worker went offline while fetching details."
        : batch.error ?? "Observation not found in workspace scope.",
    );
    return;
  }

  const fullMarkdown = formatObservationMarkdown(batch.observations[0]);
  const timelineBlock =
    timeline.ok && timeline.entries.length > 0
      ? [
          "",
          "## Timeline Context",
          ...timeline.entries.map(
            (entry) =>
              `- ${entry.isAnchor ? "**[Anchor]** " : ""}#${entry.id} ${entry.title}`,
          ),
          "",
        ].join("\n")
      : "";

  const doc = await vscode.workspace.openTextDocument({
    language: "markdown",
    content: `${fullMarkdown}${timelineBlock}`,
  });
  await vscode.window.showTextDocument(doc, { preview: true });
}

async function runSaveSelectionCommand(
  client: ClaudeMemWorkerClient,
): Promise<void> {
  const project = client.getProjectScope();
  if (!project) {
    void vscode.window.showWarningMessage(
      "Open a workspace folder or set claude-mem.projectName before saving memory.",
    );
    return;
  }

  const editor = vscode.window.activeTextEditor;
  let text = editor ? editor.document.getText(editor.selection).trim() : "";
  if (!text) {
    const prompted = await vscode.window.showInputBox({
      title: `Claude-Mem: Save Memory (${project})`,
      prompt: "No editor selection found. Enter a note to save to Claude-Mem.",
    });
    if (!prompted || !prompted.trim()) {
      return;
    }
    text = prompted.trim();
  }

  const filePath = editor ? editor.document.uri.fsPath : undefined;
  const defaultTitle = filePath
    ? `VS Code note from ${path.basename(filePath)}`
    : `VS Code note (${project})`;
  const title = await vscode.window.showInputBox({
    title: "Claude-Mem: Memory Title (Optional)",
    value: defaultTitle,
  });
  if (title === undefined) {
    return;
  }

  const primaryCwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const result = await client.saveMemory({
    text,
    title,
    filePath,
    cwd: primaryCwd,
  });

  if (result.ok) {
    void vscode.window.showInformationMessage(
      `Saved memory to Claude-Mem (${project}).`,
    );
  } else if (result.offline) {
    void vscode.window.showWarningMessage(
      "Claude-Mem worker is offline. Selection was not saved.",
    );
  } else {
    void vscode.window.showWarningMessage(
      result.error ?? "Failed to save selection to Claude-Mem.",
    );
  }
}
