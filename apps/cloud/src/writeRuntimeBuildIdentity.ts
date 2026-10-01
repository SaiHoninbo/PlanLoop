import { writeFile } from "node:fs/promises";
import { runtimeBuildIdentityFromBuildEnvironment } from "./runtimeBuildIdentity.js";

const identity = runtimeBuildIdentityFromBuildEnvironment(process.env);
const destination = new URL("./runtime-build-identity.json", import.meta.url);
await writeFile(destination, `${JSON.stringify(identity)}\n`, { encoding: "utf8" });
