---
name: agent-cdp
description: Inspect a running React Native app's JavaScript runtime through Metro's Chrome DevTools Protocol (port 8081) with the `agent-cdp` CLI. Use for console output and JS errors, network requests made by the JS layer, evaluating expressions in the live app, heap snapshots and memory leaks, CPU profiles and traces, even when the user does not name agent-cdp. It reads the JS layer; T3 Code's device tools (`device_open`) drive the device UI.
---

`agent-cdp` (a CLI from Callstack) attaches to the app's JS runtime through Metro. The upstream docs ship with the package, so read them instead of working from memory:

1. Start Metro and open the app in debug mode on the simulator or device. For a physical Android device, run `adb reverse tcp:8081 tcp:8081` first.
2. Run `agent-cdp skills get core` and follow it: daemon, target selection (`target list --url http://localhost:8081`, then `target select`), console, heap and CPU capture.
3. For one area, also read `agent-cdp skills get <name>`: `network`, `runtime` (evaluate expressions, inspect objects), `trace`, or `rozenite` (in-app tools).

If `agent-cdp skills get` fails with ENOENT, the mise install keeps the docs where the CLI does not look. Print the file from the package instead:

```bash
cat "$(mise where npm:agent-cdp)/node_modules/agent-cdp/skills/core.md"
```

Swap `core` for another name as needed.
