# Oracle check of the held-out tasks (12 Dec 2026, 05:2x UTC)

Harbor's `oracle` agent applies each task's reference fix; no model is called.

    harbor run -p datasets/swe-rebench-leaderboard -i <each id in HELDOUT.md> --agent oracle -n 1

| Task | Oracle reward |
|---|---|
| copier-org__copier-2646 | 1 |
| nesquena__hermes-webui-330_interface | 1 |
| olofk__fusesoc-776_interface | 1 |
| pyinfra-dev__pyinfra-1679_interface | 1 |
| sigma67__ytmusicapi-909_interface | **0** |

**ytmusicapi-909 cannot be passed today, even with the reference fix.** Three of its fail-to-pass tests
(`test_get_playlist_audiobook` x2, `test_get_playlist_author`) call the live YouTube Music API without a
login (`logged_in: 0` in the response). The response has no `contents` key, so ytmusicapi's parser raises
`KeyError: 'contents'` (`report.json`: `fail_to_pass_ok: false`, `pass_to_pass_ok: true`). Other tests error
in setup with `KeyError: 'auth'` (no credentials in the container). The reward therefore depends on an
outside service, not on the agent's change: A, B and Best all score 0 on it no matter what they write.

We still report the task in RESULTS.md, as HELDOUT.md requires; read its row as "not passable here".
Files: `<task>/result.json`, `reward.txt`, `report.json`.
