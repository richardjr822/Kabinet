import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

// Address restrictions belong to the generated Worker config, never the client bundle.
function emailBindings() {
  const owner = process.env.KABINET_EMAIL_DESTINATION?.trim();
  const sender = process.env.KABINET_EMAIL_FROM?.trim();
  if (!owner && !sender) return [];
  const address = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
  if (!owner || !sender || !address.test(owner) || !address.test(sender)) {
    throw new Error("Set both KABINET_EMAIL_DESTINATION and KABINET_EMAIL_FROM to single email addresses.");
  }
  return [{
    name: "EMAIL",
    destination_address: owner,
    allowed_sender_addresses: [sender],
    remote: false,
  }];
}

export default defineConfig(({ command, isPreview, mode }) => ({
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      // Keep browser acceptance fixtures separate from the developer's local D1 records.
      persistState: command === "serve" && process.env.KABINET_LOCAL_FIXTURES === "1"
        ? { path: ".wrangler/fixtures" } : undefined,
      config: {
        send_email: command === "build" ? emailBindings() : [],
        ...(command === "build" && {
          ai: { binding: "PIP_AI" },
          vectorize: [{ binding: "PIP_INDEX", index_name: "kabinet-pip" }],
        }),
      },
    }),
    reactRouter(),
  ],
  define: {
    __WORKSPACE_LOCAL_SERVER__: command === "serve" && !isPreview && mode === "development",
  },
  server: { host: "127.0.0.1" },
}));
