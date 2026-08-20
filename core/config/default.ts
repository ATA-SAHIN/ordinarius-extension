import { ConfigYaml } from "@continuedev/config-yaml";

export const defaultConfig: ConfigYaml = {
  name: "Local Config",
  version: "1.0.0",
  schema: "v1",
  models: [
    {
      provider: "ordinarius",
      name: "🎯 AUTO (Router)",
      // @ts-ignore
      title: "🎯 AUTO (Router)",
      model: "openclaw/router",
      apiBase: "http://localhost:18789",
      apiKey: "ollama",
      roles: ["chat"],
    },
    {
      provider: "ordinarius",
      name: "📚 RA (Research)",
      // @ts-ignore
      title: "📚 RA (Research)",
      model: "openclaw/ra",
      apiBase: "http://localhost:18789",
      apiKey: "ollama",
      roles: ["chat"],
    },
    {
      provider: "ordinarius",
      name: "⌨️ Coder",
      // @ts-ignore
      title: "⌨️ Coder",
      model: "openclaw/coder",
      apiBase: "http://localhost:18789",
      apiKey: "ollama",
      roles: ["chat", "edit", "apply"],
    },
    {
      provider: "ordinarius",
      name: "🛡️ ITSec-Blue",
      // @ts-ignore
      title: "🛡️ ITSec-Blue",
      model: "openclaw/itsec-blue",
      apiBase: "http://localhost:18789",
      apiKey: "ollama",
      roles: ["chat"],
    },
    {
      provider: "ordinarius",
      name: "⚔️ ITSec-Red",
      // @ts-ignore
      title: "⚔️ ITSec-Red",
      model: "openclaw/itsec-red",
      apiBase: "http://localhost:18789",
      apiKey: "ollama",
      roles: ["chat"],
    },
    {
      provider: "ollama",
      name: "💻 Qwen Direct",
      // @ts-ignore
      title: "💻 Qwen Direct",
      model: "qwen3.5:9b",
      roles: ["chat", "edit", "apply"],
    }
  ],
};
