import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Cloudflare's Vite plugin builds the Worker for `cf dev`, `cf build` and
// `cf deploy`. It reads cloudflare.config.ts, so it needs no options here.
export default defineConfig({
	plugins: [cloudflare()],
});
