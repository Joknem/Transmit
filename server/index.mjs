import { createRelay } from "./relay.mjs";
process.umask(0o077);
const app = await createRelay({ root: "data", site: "site", origin: process.env.TRANSMIT_ORIGIN });
await app.listen({ host: "127.0.0.1", port: 17891 });
process.on("SIGTERM", () => { void app.close(); });
