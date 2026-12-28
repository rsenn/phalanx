# runit/

Service files of `phalanxd` (the web console) and `chat-bridge` (the shared bridge, installed disabled). `cmake --install` puts them into the service directory
(see [CMakeLists.txt](../CMakeLists.txt)).

| File | What |
|---|---|
| [phalanxd/run.in](phalanxd/run.in) | template of the `run` script: starts `web/server.js`; cmake fills it in |
| [phalanxd/log/run](phalanxd/log/run) | log service: `svlogd` into `./main` |
| [chat-bridge/run.in](chat-bridge/run.in) | template of the `run` script: `chat-bridge serve` on a fixed port |
| [chat-bridge/log/run](chat-bridge/log/run) | its log service |
