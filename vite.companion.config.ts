import { defineConfig } from "vite";
export default defineConfig({
  base: "/companion/",
  build: { outDir: "dist-companion", minify: "terser" },
  plugins: [{ name:"companion-entry", transformIndexHtml:{order:"pre",handler:html=>html.replace("/src/main.tsx","/src/companion-main.tsx")} }],
});
