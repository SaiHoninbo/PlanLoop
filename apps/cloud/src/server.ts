import { buildCloudApp } from "./app.js";
import { InMemoryDeviceStore } from "./deviceService.js";
import { InMemoryProviderCandidateStore } from "./providerBinding.js";

const app = buildCloudApp({
  providerStore: new InMemoryProviderCandidateStore([]),
  deviceStore: new InMemoryDeviceStore(),
  resolveMembership: async () => ({ membershipActive: false, role: "" }),
});

const port = Number(process.env.PORT ?? 8787);
await app.listen({ host: "0.0.0.0", port });
