import * as vscode from "vscode";
import type { ClaudeMemConfig } from "./types";

export const CLAUDE_MEM_MCP_PACKAGE = "claude-mem@17.18.1";
export const CLAUDE_MEM_HOSTED_MCP_URL = "https://cmem.ai/api/mcp";
export const CLAUDE_MEM_PROVIDER_ID = "claude-mem.mcp";

export class ClaudeMemMcpProvider
  implements vscode.McpServerDefinitionProvider<vscode.McpServerDefinition>
{
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeMcpServerDefinitions = this.changeEmitter.event;

  constructor(
    private readonly getConfig: () => ClaudeMemConfig,
    private readonly getPrimaryWorkspaceUri: () => vscode.Uri | undefined,
  ) {}

  notifyChanged(): void {
    this.changeEmitter.fire();
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }

  provideMcpServerDefinitions(
    token: vscode.CancellationToken,
  ): vscode.ProviderResult<vscode.McpServerDefinition[]> {
    if (token.isCancellationRequested) {
      return [];
    }

    const config = this.getConfig();
    const servers: vscode.McpServerDefinition[] = [];

    if (config.enableLocalStdioMcp) {
      const stdioServer = new vscode.McpStdioServerDefinition(
        "Claude-Mem (Local SQLite/FTS5)",
        "npx",
        ["-y", CLAUDE_MEM_MCP_PACKAGE, "mcp"],
        {},
        "17.18.1",
      );
      const workspaceUri = this.getPrimaryWorkspaceUri();
      if (workspaceUri) {
        stdioServer.cwd = workspaceUri;
      }
      servers.push(stdioServer);
    }

    if (config.enableHostedHttpMcp) {
      const httpServer = new vscode.McpHttpServerDefinition(
        "Claude-Mem Cloud (cmem.ai)",
        vscode.Uri.parse(CLAUDE_MEM_HOSTED_MCP_URL),
        {},
        "1.0.0",
      );
      servers.push(httpServer);
    }

    return servers;
  }

  resolveMcpServerDefinition(
    server: vscode.McpServerDefinition,
    token: vscode.CancellationToken,
  ): vscode.ProviderResult<vscode.McpServerDefinition> {
    if (token.isCancellationRequested) {
      return undefined;
    }
    if (server instanceof vscode.McpStdioServerDefinition) {
      const workspaceUri = this.getPrimaryWorkspaceUri();
      if (workspaceUri) {
        server.cwd = workspaceUri;
      }
    }
    return server;
  }
}
