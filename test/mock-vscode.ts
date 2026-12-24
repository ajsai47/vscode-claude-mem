import Module from "node:module";
import { mock } from "bun:test";

export class MockUri {
  constructor(
    public readonly scheme: string,
    public readonly fsPath: string,
    private readonly raw: string,
  ) {}

  static parse(value: string): MockUri {
    const u = new URL(value);
    return new MockUri(u.protocol.replace(/:$/, ""), u.pathname, value);
  }

  static file(fsPath: string): MockUri {
    return new MockUri("file", fsPath, `file://${fsPath}`);
  }

  toString(): string {
    return this.raw;
  }
}

export class MockEventEmitter<T> {
  private listeners: Array<(e: T) => void> = [];
  readonly event = (listener: (e: T) => void) => {
    this.listeners.push(listener);
    return {
      dispose: () => {
        this.listeners = this.listeners.filter((l) => l !== listener);
      },
    };
  };
  fire(data: T): void {
    for (const listener of this.listeners) {
      listener(data);
    }
  }
  dispose(): void {
    this.listeners = [];
  }
}

export class MockMcpStdioServerDefinition {
  cwd?: MockUri;
  constructor(
    public readonly label: string,
    public command: string,
    public args: string[] = [],
    public env: Record<string, string | number | null> = {},
    public version?: string,
  ) {}
}

export class MockMcpHttpServerDefinition {
  constructor(
    public readonly label: string,
    public uri: MockUri,
    public headers: Record<string, string> = {},
    public version?: string,
  ) {}
}

export interface MockVscodeState {
  configValues: Record<string, unknown>;
  workspaceName: string | undefined;
  workspaceFolders: Array<{ name: string; uri: MockUri }>;
  registeredProviders: Array<{ id: string; provider: unknown }>;
  registeredCommands: Map<string, (...args: unknown[]) => unknown>;
  statusBarItems: Array<{ text: string; tooltip?: string; command?: string; disposed?: boolean }>;
  infoMessages: string[];
  warningMessages: string[];
  inputBoxQueue: Array<string | undefined>;
  quickPickSelector: ((items: Array<{ label: string; observationId: number }>) => unknown) | null;
  openedDocs: Array<{ language?: string; content?: string }>;
  activeTextEditor: {
    document: { uri: MockUri; getText: (sel: unknown) => string };
    selection: unknown;
  } | null;
}

export function createMockVscodeState(): MockVscodeState {
  return {
    configValues: {
      workerUrl: "http://127.0.0.1:37777",
      localApiToken: "",
      projectName: "",
      enableLocalStdioMcp: true,
      enableHostedHttpMcp: false,
      searchLimit: 10,
    },
    workspaceName: "SampleWorkspace",
    workspaceFolders: [
      {
        name: "sample-repo",
        uri: MockUri.file("/tmp/sample-repo"),
      },
    ],
    registeredProviders: [],
    registeredCommands: new Map(),
    statusBarItems: [],
    infoMessages: [],
    warningMessages: [],
    inputBoxQueue: [],
    quickPickSelector: null,
    openedDocs: [],
    activeTextEditor: null,
  };
}

export function installMockVscode(state: MockVscodeState): void {
  const onConfigChange = new MockEventEmitter<{ affectsConfiguration: (s: string) => boolean }>();
  const onFoldersChange = new MockEventEmitter<void>();

  const mockVscode = {
    Uri: MockUri,
    EventEmitter: MockEventEmitter,
    McpStdioServerDefinition: MockMcpStdioServerDefinition,
    McpHttpServerDefinition: MockMcpHttpServerDefinition,
    StatusBarAlignment: { Left: 1, Right: 2 },
    lm: {
      registerMcpServerDefinitionProvider(id: string, provider: unknown) {
        state.registeredProviders.push({ id, provider });
        return { dispose: () => {} };
      },
    },
    workspace: {
      get name() {
        return state.workspaceName;
      },
      get workspaceFolders() {
        return state.workspaceFolders;
      },
      getConfiguration(_section?: string) {
        return {
          get<T>(key: string, defaultValue?: T): T {
            if (Object.prototype.hasOwnProperty.call(state.configValues, key)) {
              return state.configValues[key] as T;
            }
            return defaultValue as T;
          },
        };
      },
      onDidChangeConfiguration: onConfigChange.event,
      onDidChangeWorkspaceFolders: onFoldersChange.event,
      async openTextDocument(options: { language?: string; content?: string }) {
        state.openedDocs.push(options);
        return options;
      },
    },
    window: {
      get activeTextEditor() {
        return state.activeTextEditor;
      },
      createStatusBarItem() {
        const item = {
          text: "",
          tooltip: "",
          command: "",
          disposed: false,
          show() {},
          dispose() {
            this.disposed = true;
          },
        };
        state.statusBarItems.push(item);
        return item;
      },
      async showInformationMessage(msg: string) {
        state.infoMessages.push(msg);
        return undefined;
      },
      async showWarningMessage(msg: string) {
        state.warningMessages.push(msg);
        return undefined;
      },
      async showInputBox() {
        return state.inputBoxQueue.shift();
      },
      async showQuickPick(items: Array<{ label: string; observationId: number }>) {
        if (state.quickPickSelector) {
          return state.quickPickSelector(items);
        }
        return items[0];
      },
      async showTextDocument(doc: unknown) {
        return doc;
      },
    },
    commands: {
      registerCommand(id: string, handler: (...args: unknown[]) => unknown) {
        state.registeredCommands.set(id, handler);
        return { dispose: () => state.registeredCommands.delete(id) };
      },
    },
  };

  void mock.module("vscode", () => mockVscode);

  const moduleAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
    __origLoad?: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  if (!moduleAny.__origLoad) {
    moduleAny.__origLoad = moduleAny._load;
  }
  const origLoad = moduleAny.__origLoad;
  moduleAny._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "vscode") {
      return mockVscode;
    }
    return origLoad.call(this, request, parent, isMain);
  };
}
