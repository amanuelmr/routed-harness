# Second level of routing: a sub-task with a written spec, tested 11 Dec 2026

Pi 1.8.0 in Docker, policy 1.2.0, the 3-bug cart fixture. The prompt asked the agent to hand the
exploration to a helper first.

- The agent called `delegate` (kind `explore`). The plugin built a written spec (goal, known facts,
  files, constraints, done-when; 780 characters), routed it as `level: subtask` with rule
  `subtask-default-tier` to the cheap model at low effort, and ran it in a fresh Pi process that saw
  only the spec. Its usage is a separate `usage` record with `level: subtask` (3,818 in / 752 out).
- The main agent then fixed all three bugs.
- pytest could not be installed in this container, so every test command failed. The router read
  that as trouble: effort up, then step up to Mistral Large 4; two Mistral calls dropped the
  connection and the retry rule fell back to Nemotron. 5 switches in total, under the cap of 6.
- `node scripts/replay.ts evidence/subtask-delegate/decisions.jsonl` reproduces 0 changed decisions
  out of 13, with either engine.
