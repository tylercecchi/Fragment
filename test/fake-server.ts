// Runs the fake Claude API on a fixed port, for trying the UI without a key:
//   npx tsx test/fake-server.ts
//   ANTHROPIC_BASE_URL=http://127.0.0.1:8799 ANTHROPIC_API_KEY=x npm run dev
import { startFakeAnthropic } from "./fake-anthropic.js";

const fake = await startFakeAnthropic({ delayMs: 900, port: 8799 });
console.log(`Fake Claude API on ${fake.url}`);
