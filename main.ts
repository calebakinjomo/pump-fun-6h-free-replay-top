// Survivor ladder: a pump.fun bonding-curve replay bot (agent-fun/replay/v2).
// It buys only coins still alive and growing 40+ slots after creation (real SOL >= 25,
// 15+ distinct buyers), probes tiny (0.02 SOL), then adds size only as the price clears
// big multiples of the entry price (2x, 3x, 4x), with a stop loss, a trailing stop and a
// time limit. The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and
// the SDK shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte as
// vendor/agentfun-bot.ts.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
