// Test: does pi.setModel() during an agent run take effect at the next LLM call?
// After the first turn ends, switch from Nemotron 3 Ultra to Nemotron 3.5 Lightning (both NVIDIA).
// The session log then shows which model answered each call.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as fs from "node:fs";
export default function (pi: ExtensionAPI) {
  let switched = false;
  pi.on("turn_end", async (event: any, ctx) => {
    if (switched) return;
    switched = true;
    const m = ctx.modelRegistry.find("nvidia", "nvidia/nemotron-3.5-lightning-30b-a3b");
    const ok = m ? await pi.setModel(m) : false;
    fs.appendFileSync("/out/switch-test.log", JSON.stringify({ at: "turn_end", turnIndex: event.turnIndex, setModel: ok, ts: Date.now() }) + "\n");
  });
  pi.on("message_end", async (event: any) => {
    const m = event.message;
    if (m?.role === "assistant") fs.appendFileSync("/out/switch-test.log", JSON.stringify({ at: "assistant", model: `${m.provider}/${m.model}`, ts: m.timestamp }) + "\n");
  });
}
