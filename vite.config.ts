import { createHash } from "node:crypto";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [
    react(),
    {
      // Keep the public design package intact. Emit inline PNG literals as
      // content-addressed local assets, loaded only when the icon is used.
      name: "local-png-assets",
      apply: "build",
      renderChunk(code) {
        const emitted = new Set<string>();
        const result = code.replace(
          /(["'\x60])data:image\/png;base64,([0-9A-Za-z+/=]{4096,})\1/g,
          (_, quote: string, body: string) => {
            const data = Buffer.from(body, "base64");
            if (data.readUInt32BE(0) !== 0x89504e47)
              throw new Error("Invalid inline PNG");
            const fileName =
              "assets/image-" +
              createHash("sha256").update(data).digest("hex").slice(0, 24) +
              ".png";
            if (!emitted.has(fileName)) {
              this.emitFile({ type: "asset", fileName, source: data });
              emitted.add(fileName);
            }
            return quote + "/" + fileName + quote;
          },
        );
        return result === code ? null : { code: result, map: null };
      },
    },
    {
      name: "desktop-development-csp",
      transformIndexHtml(html, context) {
        if (!context.server) return html;
        return html.replace(
          /<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/,
          "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https://media.medialibrary.local data: blob:; media-src https://media.medialibrary.local blob:; connect-src 'self' ws://127.0.0.1:5178 https://media.medialibrary.local; font-src 'self' data:; base-uri 'none'; object-src 'none'\" />",
        );
      },
    },
  ],
  base: "./",
  build: { outDir: "dist", emptyOutDir: true },
  server: { host: "127.0.0.1", port: 5178, strictPort: true },
});
