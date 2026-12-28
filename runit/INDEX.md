# runit/

Service files of `phalanxd`, the web console. `cmake --install` puts them into the service directory
(see [CMakeLists.txt](../CMakeLists.txt)).

| File | What |
|---|---|
| [phalanxd/run.in](phalanxd/run.in) | template of the `run` script: starts `web/server.js`; cmake fills it in |
| [phalanxd/log/run](phalanxd/log/run) | log service: `svlogd` into `./main` |
