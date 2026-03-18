/**
 * Ordinarius Integration for VS Code
 *
 * RFC-2119 Compliance:
 * - MUST use UDS for backend communication
 * - MUST use harmonized opcodes from @mpra/shared-memory
 * - MUST NOT use JSON for data > 1KB
 */

import * as vscode from "vscode";
import { getUdsClient, UdsClient } from "./UdsClient";
import { MessageType } from "@mpra/shared-mmap";

/**
 * Ordinarius Chat Panel Provider
 */
export class OrdinariusIntegration implements vscode.Disposable {
  private static instance: OrdinariusIntegration | null = null;
  private udsClient: UdsClient;
  private outputChannel: vscode.OutputChannel;
  private statusBarItem: vscode.StatusBarItem;
  private disposables: vscode.Disposable[] = [];

  private constructor() {
    this.udsClient = getUdsClient();
    this.outputChannel = vscode.window.createOutputChannel("Ordinarius");
    this.statusBarItem = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      100,
    );

    this.disposables.push(this.outputChannel, this.statusBarItem);
    this.updateStatusBar();
  }

  /**
   * Get singleton instance
   */
  static getInstance(): OrdinariusIntegration {
    if (!OrdinariusIntegration.instance) {
      OrdinariusIntegration.instance = new OrdinariusIntegration();
    }
    return OrdinariusIntegration.instance;
  }

  /**
   * Register commands with VS Code
   */
  registerCommands(context: vscode.ExtensionContext): void {
    const commands = [
      vscode.commands.registerCommand("ordinarius.ping", () =>
        this.pingBackend(),
      ),
      vscode.commands.registerCommand("ordinarius.chat", () =>
        this.openChatInput(),
      ),
      vscode.commands.registerCommand("ordinarius.getModels", () =>
        this.getModels(),
      ),
      vscode.commands.registerCommand("ordinarius.showStatus", () =>
        this.showStatus(),
      ),
    ];

    commands.forEach((cmd) => {
      context.subscriptions.push(cmd);
      this.disposables.push(cmd);
    });

    this.log("Commands registered: ping, chat, getModels, showStatus");
  }

  /**
   * Update status bar
   */
  private updateStatusBar(): void {
    if (this.udsClient.isAvailable()) {
      this.statusBarItem.text = "$(rocket) Ordinarius";
      this.statusBarItem.tooltip = "Ordinarius Backend: Connected";
      this.statusBarItem.backgroundColor = undefined;
    } else {
      this.statusBarItem.text = "$(warning) Ordinarius";
      this.statusBarItem.tooltip = "Ordinarius Backend: Not Running";
      this.statusBarItem.backgroundColor = new vscode.ThemeColor(
        "statusBarItem.warningBackground",
      );
    }
    this.statusBarItem.command = "ordinarius.showStatus";
    this.statusBarItem.show();
  }

  /**
   * Log to output channel
   */
  private log(message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] ${message}`);
  }

  /**
   * Ping backend via UDS
   */
  async pingBackend(): Promise<void> {
    this.log("Pinging backend...");

    const isOnline = await this.udsClient.ping();

    if (isOnline) {
      this.log("✅ Backend is ONLINE");
      vscode.window.showInformationMessage("Ordinarius Backend: ONLINE ✅");
    } else {
      this.log("❌ Backend is OFFLINE");
      vscode.window.showWarningMessage(
        "Ordinarius Backend: OFFLINE. Start with: ./target/release/ordinarius-core",
      );
    }

    this.updateStatusBar();
  }

  /**
   * Open chat input
   */
  async openChatInput(): Promise<void> {
    if (!this.udsClient.isAvailable()) {
      vscode.window.showWarningMessage(
        "Ordinarius Backend not running. Start it first.",
      );
      return;
    }

    const input = await vscode.window.showInputBox({
      prompt: "Enter your message for Ordinarius",
      placeHolder: "Ask me anything...",
      ignoreFocusOut: true,
    });

    if (!input) {
      return;
    }

    this.log(`Chat request: "${input}"`);
    this.outputChannel.show(true);

    try {
      this.outputChannel.appendLine("\n--- Ordinarius Response ---");

      let fullResponse = "";
      let chunkCount = 0;

      for await (const chunk of this.udsClient.chat(input)) {
        fullResponse += chunk;
        chunkCount++;
        this.outputChannel.append(chunk);
      }

      this.outputChannel.appendLine("\n--- End Response ---");
      this.log(`Received ${chunkCount} chunks, ${fullResponse.length} chars`);
    } catch (error) {
      this.log(`Chat error: ${error}`);
      vscode.window.showErrorMessage(`Ordinarius error: ${error}`);
    }
  }

  /**
   * Get available models from Ollama via backend
   */
  async getModels(): Promise<void> {
    this.log("Fetching models...");

    try {
      const models = await this.udsClient.getModels();

      if (models.length === 0) {
        vscode.window.showInformationMessage("No models found");
        return;
      }

      const selected = await vscode.window.showQuickPick(models, {
        placeHolder: "Select a model",
        title: "Ollama Models",
      });

      if (selected) {
        this.log(`Selected model: ${selected}`);
        vscode.window.showInformationMessage(`Selected: ${selected}`);
      }
    } catch (error) {
      this.log(`Error fetching models: ${error}`);
      vscode.window.showErrorMessage(`Failed to fetch models: ${error}`);
    }
  }

  /**
   * Show detailed status
   */
  async showStatus(): Promise<void> {
    const isAvailable = this.udsClient.isAvailable();
    const isOnline = isAvailable ? await this.udsClient.ping() : false;

    const status = [
      "# Ordinarius Status",
      "",
      `**Socket Available**: ${isAvailable ? "✅ Yes" : "❌ No"}`,
      `**Backend Online**: ${isOnline ? "✅ Yes" : "❌ No"}`,
      "",
      "## Socket Path",
      "`/home/ata/Desktop/Y/ordinarius-v1/engines/ordinarius-core/run/ordinarius.sock`",
      "",
      "## Commands",
      "- `Ordinarius: Ping` - Test backend connection",
      "- `Ordinarius: Chat` - Send a message",
      "- `Ordinarius: Get Models` - List Ollama models",
      "",
      "## Start Backend",
      "```bash",
      "cd /home/ata/Desktop/Y/ordinarius-v1/engines/ordinarius-core",
      "./target/release/ordinarius-core",
      "```",
    ].join("\n");

    const doc = await vscode.workspace.openTextDocument({
      content: status,
      language: "markdown",
    });

    await vscode.window.showTextDocument(doc, {
      preview: true,
      viewColumn: vscode.ViewColumn.Beside,
    });
  }

  /**
   * Dispose resources
   */
  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    OrdinariusIntegration.instance = null;
  }
}

/**
 * Initialize Ordinarius Integration
 */
export function initializeOrdinarius(
  context: vscode.ExtensionContext,
): OrdinariusIntegration {
  const integration = OrdinariusIntegration.getInstance();
  integration.registerCommands(context);
  return integration;
}
