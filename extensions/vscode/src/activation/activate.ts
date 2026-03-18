import { getContinueRcPath, getTsConfigPath } from "core/util/paths";
import { Telemetry } from "core/util/posthog";
import * as vscode from "vscode";

import { VsCodeExtension } from "../extension/VsCodeExtension";
import { getExtensionVersion, isUnsupportedPlatform } from "../util/util";

import { GlobalContext } from "core/util/GlobalContext";
import { VsCodeContinueApi } from "./api";
import setupInlineTips from "./InlineTipManager";

// Ordinarius UDS Integration
import { initializeOrdinarius } from "../fabric";
import { OpenWebUIWebviewViewProvider } from "../OpenWebUIWebviewViewProvider";
import { WebUIViewProvider } from "../WebUIViewProvider";
import { OpenClawViewProvider } from "../OpenClawViewProvider";
import { AuthTokenServer } from "../util/AuthTokenServer";

/**
 * Setup global error filter to suppress benign warnings
 * RFC-2119: MUST suppress expected errors gracefully
 */
function setupErrorSuppression(): void {
  const originalConsoleError = console.error;
  const originalConsoleWarn = console.warn;

  // Suppress specific benign errors
  const suppressPatterns = [
    /which cn/i, // Missing 'cn' CLI tool (not critical)
    /which: no cn in/i, // Missing 'cn' CLI tool (not critical)
  ];

  console.error = (...args: any[]) => {
    const message = args.join(" ");

    // Check if message matches any suppression pattern
    if (suppressPatterns.some((pattern) => pattern.test(message))) {
      return; // Silently ignore
    }

    originalConsoleError.apply(console, args);
  };

  console.warn = (...args: any[]) => {
    const message = args.join(" ");

    // Check if message matches any suppression pattern
    if (suppressPatterns.some((pattern) => pattern.test(message))) {
      return; // Silently ignore
    }

    originalConsoleWarn.apply(console, args);
  };
}

export async function activateExtension(context: vscode.ExtensionContext) {
  // Setup error suppression first
  setupErrorSuppression();
  const platformCheck = isUnsupportedPlatform();
  const globalContext = new GlobalContext();
  const hasShownUnsupportedPlatformWarning = globalContext.get(
    "hasShownUnsupportedPlatformWarning",
  );

  if (platformCheck.isUnsupported && !hasShownUnsupportedPlatformWarning) {
    const platformTarget = "windows-arm64";

    globalContext.update("hasShownUnsupportedPlatformWarning", true);
    void vscode.window.showInformationMessage(
      `Continue detected that you are using ${platformTarget}. Due to native dependencies, Continue may not be able to start`,
    );

    void Telemetry.capture(
      "unsupported_platform_activation_attempt",
      {
        platform: platformTarget,
        extensionVersion: getExtensionVersion(),
        reason: platformCheck.reason,
      },
      true,
    );
  }

  // Add necessary files
  getTsConfigPath();
  getContinueRcPath();

  // Register commands and providers
  setupInlineTips(context);

  // Initialize Ordinarius UDS Integration (MPRA v5.0)
  const ordinariusIntegration = initializeOrdinarius(context);
  context.subscriptions.push(ordinariusIntegration);

  // Register Open WebUI WebView Provider (Simplified - matching ade9d04 snapshot)
  const openWebUIProvider = new OpenWebUIWebviewViewProvider(
    context.extensionUri,
  );
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      OpenWebUIWebviewViewProvider.viewType,
      openWebUIProvider,
      {
        webviewOptions: { retainContextWhenHidden: true },
      },
    ),
  );
  console.log("[MPRA] Open WebUI WebView registered");

  // Register OpenClaw WebView Provider (matching snapshot)
  const openClawProvider = new OpenClawViewProvider(context.extensionUri);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      OpenClawViewProvider.viewType,
      openClawProvider,
      {
        webviewOptions: { retainContextWhenHidden: true },
      },
    ),
  );
  console.log("[MPRA] OpenClaw WebView registered");

  // Start AuthTokenServer (HTTP proxy for Open WebUI)
  // GOLDEN PATH: Connect to Open WebUI backend on port 8080
  const authTokenServer = new AuthTokenServer("http://127.0.0.1:8080");
  authTokenServer
    .start()
    .then(() => {
      console.log(
        "[MPRA] AuthTokenServer started on ports 3001 (Proxy) & 3002 (WS) @ 127.0.0.1",
      );
    })
    .catch((err) => {
      console.error("[MPRA] AuthTokenServer failed to start:", err);
    });
  context.subscriptions.push({
    dispose: () => {
      authTokenServer.stop();
      WebUIViewProvider.stopProxy();
    },
  });

  const vscodeExtension = new VsCodeExtension(context);

  // Load Continue configuration
  if (!context.globalState.get("hasBeenInstalled")) {
    void context.globalState.update("hasBeenInstalled", true);
    void Telemetry.capture(
      "install",
      {
        extensionVersion: getExtensionVersion(),
      },
      true,
    );
  }

  // Register config.yaml schema by removing old entries and adding new one (uri.fsPath changes with each version)
  const yamlMatcher = ".continue/**/*.yaml";
  const yamlConfig = vscode.workspace.getConfiguration("yaml");
  const yamlSchemas = yamlConfig.get<object>("schemas", {});

  const newPath = vscode.Uri.joinPath(
    context.extension.extensionUri,
    "config-yaml-schema.json",
  ).toString();

  try {
    await yamlConfig.update(
      "schemas",
      {
        ...yamlSchemas,
        [newPath]: [yamlMatcher],
      },
      vscode.ConfigurationTarget.Global,
    );
  } catch (error) {
    console.error(
      "Failed to register Continue config.yaml schema, most likely, YAML extension is not installed",
      error,
    );
  }

  const api = new VsCodeContinueApi(vscodeExtension);
  const continuePublicApi = {
    registerCustomContextProvider: api.registerCustomContextProvider.bind(api),
  };

  // 'export' public api-surface
  // or entire extension for testing
  return process.env.NODE_ENV === "test"
    ? {
        ...continuePublicApi,
        extension: vscodeExtension,
      }
    : continuePublicApi;
}
