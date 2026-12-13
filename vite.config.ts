import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const storageMode = process.env.VITE_STORAGE_MODE ?? loadEnv(mode, process.cwd(), "VITE_").VITE_STORAGE_MODE;
  if (mode === "server" && storageMode !== "server") {
    throw new Error("O build de servidor exige VITE_STORAGE_MODE=server.");
  }
  return {
  plugins: [
    react(),
    {
      name: "acsale-storage-mode",
      transformIndexHtml(html) {
        if (mode !== "server") return html;
        return html.replace("</head>", '<meta name="acsale-storage-mode" content="server" />\n  </head>');
      }
    }
  ],
  test: {
    environment: "node"
  }
  };
});
