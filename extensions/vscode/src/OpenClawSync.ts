import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/**
 * Model mapping: Continue model names → OpenClaw model format
 */
const MODEL_MAPPING: Record<string, string> = {
  "Qwen Coder": "ollama/qwen2.5-coder:7b",
  "qwen2.5-coder:7b": "ollama/qwen2.5-coder:7b",
  // Add more mappings as needed
};

/**
 * Convert Continue model name to OpenClaw format
 */
function convertContinueModelToOpenClaw(continueModel: string | null): string {
  if (!continueModel) {
    return "ollama/qwen2.5-coder:7b"; // default fallback
  }

  // Check exact match in mapping
  if (MODEL_MAPPING[continueModel]) {
    return MODEL_MAPPING[continueModel];
  }

  // If already in ollama/model format, use as-is
  if (continueModel.includes("/")) {
    return continueModel;
  }

  // Try to extract model name and prefix with ollama/
  const normalized = continueModel.toLowerCase().replace(/\s+/g, "-");
  return `ollama/${normalized}`;
}

/**
 * Sync selected model from Continue to OpenClaw config
 * Zero-copy: only updates config file, model is shared via Ollama
 */
export async function syncModelToOpenClaw(
  modelTitle: string | null,
): Promise<void> {
  try {
    const openclawConfigPath = path.join(
      os.homedir(),
      ".openclaw",
      "openclaw.json",
    );

    // Skip if OpenClaw not installed
    if (!fs.existsSync(openclawConfigPath)) {
      console.log("[OpenClaw Sync] OpenClaw not installed, skipping sync");
      return;
    }

    // Read current config
    const configContent = fs.readFileSync(openclawConfigPath, "utf-8");
    const config = JSON.parse(configContent);

    // Convert model format
    const openclawModel = convertContinueModelToOpenClaw(modelTitle);

    // Update config
    if (!config.agents) config.agents = {};
    if (!config.agents.defaults) config.agents.defaults = {};

    const previousModel = config.agents.defaults.model;
    config.agents.defaults.model = openclawModel;

    // Also update main agent if it exists
    if (config.agents.list) {
      const mainAgent = config.agents.list.find((a: any) => a.id === "main");
      if (mainAgent) {
        mainAgent.model = openclawModel;
      }
    }

    // Write back
    fs.writeFileSync(
      openclawConfigPath,
      JSON.stringify(config, null, 2) + "\n",
    );

    console.log(
      `[OpenClaw Sync] Model updated: ${previousModel} → ${openclawModel}`,
    );
  } catch (error) {
    console.error("[OpenClaw Sync] Failed to sync model:", error);
    // Don't throw - sync is optional, shouldn't break Continue
  }
}
