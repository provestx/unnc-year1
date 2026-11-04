import { WorkerEntrypoint } from "cloudflare:workers";
import {
  probeLargePrivateHealth,
  type LargeHealthEnv,
} from "./large-private-health";

// Named service binding only; exporting this class from the Worker main module
// is a separate integration step and does not create a public HTTP route.
export class LargeParserHealth extends WorkerEntrypoint<LargeHealthEnv> {
  override fetch(request: Request): Promise<Response> {
    return probeLargePrivateHealth(request, this.env);
  }
}
