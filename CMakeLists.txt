# phalanx: installs the harness (bin/phalanx, bin/phalanx-ctl, lib/phalanx/) and bootstraps its dependency qjs-lws.
#
#   cmake -S . -B build && cmake --install build       # bin/phalanx, lib/phalanx/ (prefix /usr/local)
#
# qjs-lws (lws.so, the JS wrappers lws/*.js, fetch, serve, ...) is found, else cloned and built:
#   1. QJS_LWS_ROOT (cache, or the environment), then ../quickjs/qjs-lws, ../qjs-lws, third_party/qjs-lws
#   2. BUILD_QJS_LWS=AUTO (default): none found -> ExternalProject clones it into third_party/qjs-lws and
#      builds + installs it into <build>/qjs-lws-install, which `cmake --install` copies along with this project.
#      ON: always build it. OFF: never, an installed qjs-lws is required.
# The nested qjs-lws finds or builds quickjs itself (its cmake/FindQuickJS.cmake + BuildQuickJS.cmake, the
# quickjs-native-bindings layer); BUILD_QUICKJS, QUICKJS_ENGINE and QUICKJS_GIT_URL are passed through.
#
# lib/ imports qjs-lws by its installed module name ('lws/context.js', 'logger.js'; qjsm module dir). The prefix
# stripping below only rewrites old-style source-tree paths and is a no-op for current sources.
# The installed scripts import './lib/x.js' as '../lib/phalanx/x.js' (relative to bin/).
# Rewritten at configure time: re-run cmake after an edit under lib/, repl.js or ctl.js.
cmake_minimum_required(VERSION 3.16)
project(phalanx NONE)

include(ExternalProject)
include(${CMAKE_CURRENT_SOURCE_DIR}/cmake/Functions.cmake) # toolchain_cache_args: -D options for a nested cross build

if(NOT CMAKE_INSTALL_BINDIR)
  set(CMAKE_INSTALL_BINDIR "bin")
endif()

# ---- qjs-lws -----------------------------------------------------------------------------------------------

set(QJS_LWS_ROOT "" CACHE PATH "qjs-lws source tree to use; empty: search the usual places")
set(BUILD_QJS_LWS AUTO CACHE STRING "clone and build qjs-lws: ON always, AUTO when no source tree is found, OFF never")
set_property(CACHE BUILD_QJS_LWS PROPERTY STRINGS ON OFF AUTO)
set(QJS_LWS_GIT_URL "git@github.com:rsenn/qjs-lws.git" CACHE STRING "qjs-lws repository cloned by BUILD_QJS_LWS")
set(QJS_LWS_GIT_URL_FALLBACK "https://github.com/rsenn/qjs-lws.git" CACHE STRING "used when QJS_LWS_GIT_URL cannot be reached")
set(QJS_LWS_GIT_TAG "main" CACHE STRING "branch, tag or commit of qjs-lws to clone (pin a commit for reproducible builds)")

set(_qjs_lws_candidates "${QJS_LWS_ROOT}" "$ENV{QJS_LWS_ROOT}" "${CMAKE_CURRENT_SOURCE_DIR}/../quickjs/qjs-lws"
                        "${CMAKE_CURRENT_SOURCE_DIR}/../qjs-lws" "${CMAKE_CURRENT_SOURCE_DIR}/third_party/qjs-lws")
set(_qjs_lws_found "")

foreach(_dir ${_qjs_lws_candidates})
  if(_dir AND EXISTS "${_dir}/lib/lws/context.js")
    get_filename_component(_qjs_lws_found "${_dir}" REALPATH)
    break()
  endif()
endforeach()

string(TOUPPER "${BUILD_QJS_LWS}" _qjs_lws_mode)

if(_qjs_lws_found AND NOT _qjs_lws_mode STREQUAL "ON")
  message(STATUS "qjs-lws: ${_qjs_lws_found}")
elseif(_qjs_lws_mode STREQUAL "OFF")
  message(STATUS "qjs-lws: not found, not building it (BUILD_QJS_LWS=OFF): an installed qjs-lws is required")
else()
  set(_qjs_lws_src "${CMAKE_CURRENT_SOURCE_DIR}/third_party/qjs-lws")
  set(_qjs_lws_prefix "${CMAKE_CURRENT_BINARY_DIR}/qjs-lws-install")
  set(_qjs_lws_url "${QJS_LWS_GIT_URL}")

  # an unreachable ssh url (no key) falls back to https, as BuildQuickJS.cmake does for quickjs
  if(NOT EXISTS "${_qjs_lws_src}/lib/lws/context.js")
    find_program(GIT_EXECUTABLE git REQUIRED)
    execute_process(COMMAND ${GIT_EXECUTABLE} ls-remote --heads "${_qjs_lws_url}" RESULT_VARIABLE _rc OUTPUT_QUIET ERROR_QUIET TIMEOUT 20)
    if(NOT _rc EQUAL 0 AND QJS_LWS_GIT_URL_FALLBACK)
      set(_qjs_lws_url "${QJS_LWS_GIT_URL_FALLBACK}")
    endif()
  endif()

  toolchain_cache_args(_qjs_lws_toolchain)

  # settings of the quickjs layer that the nested qjs-lws reads (BUILD_QUICKJS=AUTO builds quickjs when no installation is found)
  set(_qjs_lws_pass)
  foreach(_var BUILD_QUICKJS QUICKJS_ENGINE QUICKJS_GIT_URL QUICKJS_GIT_URL_FALLBACK QUICKJS_ROOT QUICKJS_SOURCES_ROOT CMAKE_TOOLCHAIN_FILE CMAKE_BUILD_TYPE)
    if(DEFINED ${_var} AND NOT "${${_var}}" STREQUAL "")
      list(APPEND _qjs_lws_pass "-D${_var}=${${_var}}")
    endif()
  endforeach()

  # CMP0097 NEW so GIT_SUBMODULES means what it says: only libwebsockets (the one submodule), not a recursive clone
  cmake_policy(PUSH)
  cmake_policy(SET CMP0097 NEW)

  # one-time source prep: clone if missing, never updated behind a pinned GIT_TAG
  ExternalProject_Add(
    qjs_lws_source
    GIT_REPOSITORY "${_qjs_lws_url}"
    GIT_TAG "${QJS_LWS_GIT_TAG}"
    GIT_SUBMODULES libwebsockets
    GIT_SHALLOW OFF
    UPDATE_DISCONNECTED ON
    SOURCE_DIR "${_qjs_lws_src}"
    BINARY_DIR "${CMAKE_CURRENT_BINARY_DIR}/qjs-lws-source"
    CONFIGURE_COMMAND ""
    BUILD_COMMAND ""
    INSTALL_COMMAND "")

  # configure + build + install out of that source dir; own BINARY_DIR, nothing is downloaded here
  ExternalProject_Add(
    qjs_lws
    DOWNLOAD_COMMAND ""
    UPDATE_COMMAND ""
    DEPENDS qjs_lws_source
    SOURCE_DIR "${_qjs_lws_src}"
    BINARY_DIR "${CMAKE_CURRENT_BINARY_DIR}/qjs-lws"
    INSTALL_DIR "${_qjs_lws_prefix}"
    CMAKE_ARGS ${_qjs_lws_toolchain} ${_qjs_lws_pass} -DCMAKE_INSTALL_PREFIX=${_qjs_lws_prefix} -DCMAKE_POLICY_VERSION_MINIMUM=3.5
               -DBUILD_SHARED=ON)

  cmake_policy(POP)

  add_custom_target(deps ALL DEPENDS qjs_lws)
  # what the nested build installed goes along with this project
  install(DIRECTORY "${_qjs_lws_prefix}/" DESTINATION "." USE_SOURCE_PERMISSIONS OPTIONAL)
  message(STATUS "qjs-lws: not found, will be cloned from ${_qjs_lws_url} (${QJS_LWS_GIT_TAG}) into ${_qjs_lws_src} and built; run: cmake --build <build>")
endif()

# ---- the harness -------------------------------------------------------------------------------------------

# the library goes to <prefix>/lib/phalanx, the scripts in bin/ import it from there
set(PHALANX_LIBDIR "lib/phalanx" CACHE STRING "where the library (lib/) is installed, relative to the prefix")
file(RELATIVE_PATH BIN_TO_LIB "${CMAKE_INSTALL_PREFIX}/${CMAKE_INSTALL_BINDIR}" "${CMAKE_INSTALL_PREFIX}/${PHALANX_LIBDIR}")

set(LIB_BUILD_DIR "${CMAKE_CURRENT_BINARY_DIR}/lib")
set(BIN_BUILD_DIR "${CMAKE_CURRENT_BINARY_DIR}/bin")
# wiped each configure: a renamed or removed source file must not leave a stale copy behind
file(REMOVE_RECURSE "${LIB_BUILD_DIR}" "${BIN_BUILD_DIR}")
file(MAKE_DIRECTORY "${LIB_BUILD_DIR}" "${BIN_BUILD_DIR}")

foreach(SCRIPT repl.js:phalanx ctl.js:phalanx-ctl)
  string(REPLACE ":" ";" SCRIPT "${SCRIPT}")
  list(GET SCRIPT 0 SCRIPT_SRC)
  list(GET SCRIPT 1 SCRIPT_NAME)
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/${SCRIPT_SRC}")
  file(READ "${CMAKE_CURRENT_SOURCE_DIR}/${SCRIPT_SRC}" CONTENTS)
  string(REGEX REPLACE "(['\"])\\./lib/" "\\1${BIN_TO_LIB}/" CONTENTS "${CONTENTS}")
  file(WRITE "${BIN_BUILD_DIR}/${SCRIPT_NAME}" "${CONTENTS}")
  string(APPEND PHALANX_CODE "${CONTENTS}")
  install(PROGRAMS "${BIN_BUILD_DIR}/${SCRIPT_NAME}" DESTINATION "${CMAKE_INSTALL_BINDIR}")
endforeach()

set(LIB_DIR "${CMAKE_CURRENT_SOURCE_DIR}/lib")
file(GLOB_RECURSE LIB_FILES CONFIGURE_DEPENDS "${LIB_DIR}/*.js")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${LIB_FILES})

foreach(LIB_FILE ${LIB_FILES})
  file(RELATIVE_PATH LIB_FILE_REL "${LIB_DIR}" "${LIB_FILE}")
  file(READ "${LIB_FILE}" CONTENTS)
  string(REGEX REPLACE "(\\.\\./)+quickjs/qjs-lws/lib/lws/" "lws/" CONTENTS "${CONTENTS}")
  string(REGEX REPLACE "(\\.\\./)+quickjs/qjs-lws/lib/" "" CONTENTS "${CONTENTS}")
  file(WRITE "${LIB_BUILD_DIR}/${LIB_FILE_REL}" "${CONTENTS}")
  string(APPEND PHALANX_CODE "${LIB_FILE_REL}${CONTENTS}")
endforeach()

install(DIRECTORY "${LIB_BUILD_DIR}/" DESTINATION "${PHALANX_LIBDIR}" FILES_MATCHING PATTERN "*.js")
# CODE_ID: a hash of the installed code, after the code itself; running sessions compare it (lib/session/update.js)
string(MD5 PHALANX_CODE_ID "${PHALANX_CODE}")
file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/CODE_ID" "${PHALANX_CODE_ID}\n")
install(FILES "${CMAKE_CURRENT_BINARY_DIR}/CODE_ID" DESTINATION "share/phalanx")

# ---- phalanxd: the web console, a runit service ---------------------------------------------------------------

# PHALANXD_SERVICE_DIR is where the service directory goes (runsvdir picks it up there and starts it); "" installs
# the web files only, "auto" (default) picks it per platform.  The run script gets the full paths of this install:
# CMAKE_INSTALL_PREFIX is substituted.
# Termux has no /var and no other users: the service dir is $PREFIX/var/service and the service runs as the
# Termux user itself (HOME as it is, no chpst, sockets in ~/.cache).
set(PHALANXD_SERVICE_DIR "auto" CACHE STRING "directory runsvdir watches; the phalanxd service goes in it, empty: no service, auto: /var/service (Termux: $PREFIX/var/service)")
if(CMAKE_INSTALL_PREFIX MATCHES "/com\\.termux/" OR DEFINED ENV{TERMUX_VERSION})
  set(PHALANXD_TERMUX TRUE)
  if(PHALANXD_SERVICE_DIR STREQUAL "auto" OR PHALANXD_SERVICE_DIR STREQUAL "/var/service")
    set(PHALANXD_SERVICE_DIR "${CMAKE_INSTALL_PREFIX}/var/service")   # the old cached default is not a choice
  endif()
else()
  set(PHALANXD_TERMUX FALSE)
  if(PHALANXD_SERVICE_DIR STREQUAL "auto")
    set(PHALANXD_SERVICE_DIR "/var/service")
  endif()
endif()
set(PHALANXD_USER "roman" CACHE STRING "user phalanxd runs as (its sessions' control sockets are his)")
set(PHALANXD_HOST "127.0.0.1" CACHE STRING "address phalanxd listens on")
set(PHALANXD_PORT "8099" CACHE STRING "port phalanxd listens on")

# BUILD_ID: the git state of this source tree at install time; lib/build-id.js reads it, usage.jsonl rows carry it
install(CODE "execute_process(COMMAND git -C \"${CMAKE_CURRENT_SOURCE_DIR}\" describe --always --dirty OUTPUT_VARIABLE _id OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
file(WRITE \"\$ENV{DESTDIR}${CMAKE_INSTALL_PREFIX}/share/phalanx/BUILD_ID\" \"\${_id}\\n\")")
install(PROGRAMS tools/triage.js DESTINATION "share/phalanx")   # run by /triage
install(DIRECTORY web/ DESTINATION "share/phalanx/web" FILES_MATCHING PATTERN "*.html" PATTERN "*.js" PATTERN "*.css" PATTERN "*.webmanifest" PATTERN "*.svg" PATTERN "*.png")
install(FILES lib/tui/quips.js DESTINATION "share/phalanx/web")   # the web console's spinner quips (served next to the page)
foreach(_f form.js form/index.js form/brief.js form/handoff.js form/agent.js form/review.js form/monitor.js form/web.js commands/spec/fields.js commands/spec/brief.js commands/spec/handoff.js commands/spec/agent.js commands/spec/review.js commands/spec/monitor.js project/brief-spec.js planner/agent-options.js planner/review-options.js count-arg.js)   # the command forms, run in the page too
  get_filename_component(_d "lib/${_f}" DIRECTORY)
  install(FILES lib/${_f} DESTINATION "share/phalanx/web/${_d}")
endforeach()
# web/version.json {build, notes}: build goes up by one whenever the installed web files differ from the last install;
# the PWA polls it and updates itself. the notes shown with a build are made from the new web/ entries of ChangeLog.
install(CODE "execute_process(COMMAND \"${CMAKE_COMMAND}\" -DSRC=${CMAKE_CURRENT_SOURCE_DIR} -DDEST=\$ENV{DESTDIR}${CMAKE_INSTALL_PREFIX}/share/phalanx/web -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/web-version.cmake)")

if(PHALANXD_SERVICE_DIR)
  find_program(PHALANXD_QJSM qjsm HINTS "${CMAKE_INSTALL_PREFIX}/bin" REQUIRED)
  if(PHALANXD_TERMUX)
    set(PHALANXD_SETUP "HOME=\${HOME:-${CMAKE_INSTALL_PREFIX}/../home}\nPATH=${CMAKE_INSTALL_PREFIX}/bin:\$PATH\nexport HOME PATH")
    set(PHALANXD_EXEC "exec")
  else()
    set(PHALANXD_SETUP "USER=${PHALANXD_USER}\nHOME=/home/\$USER\nPATH=${CMAKE_INSTALL_PREFIX}/bin:/usr/bin:/bin\n# where the sessions put their control sockets (lib/agent/control-socket.js controlDir())\nXDG_RUNTIME_DIR=/run/user/\$(id -u \$USER)\nexport USER HOME PATH XDG_RUNTIME_DIR")
    set(PHALANXD_EXEC "exec chpst -e ${PHALANXD_SERVICE_DIR}/phalanxd/env -u \$USER")   # env/: one file per variable (secrets stay out of the repo)
  endif()
  configure_file(runit/phalanxd/run.in "${CMAKE_CURRENT_BINARY_DIR}/runit/phalanxd/run" @ONLY)
  install(PROGRAMS "${CMAKE_CURRENT_BINARY_DIR}/runit/phalanxd/run" DESTINATION "${PHALANXD_SERVICE_DIR}/phalanxd")
  install(PROGRAMS runit/phalanxd/log/run DESTINATION "${PHALANXD_SERVICE_DIR}/phalanxd/log")
  # env/ is read by chpst -e (FREELLMAPI_URL, FREELLMAPI_KEY, FREELLMAPI_DASHBOARD_TOKEN, ...): created, never overwritten
  if(NOT PHALANXD_TERMUX)
    install(CODE "file(MAKE_DIRECTORY \"\$ENV{DESTDIR}${PHALANXD_SERVICE_DIR}/phalanxd/env\")
execute_process(COMMAND chown ${PHALANXD_USER} \"\$ENV{DESTDIR}${PHALANXD_SERVICE_DIR}/phalanxd/env\")
execute_process(COMMAND chmod 700 \"\$ENV{DESTDIR}${PHALANXD_SERVICE_DIR}/phalanxd/env\")")
  endif()
  # svlogd does not create its directory: without it the log service exits and restarts every second
  install(CODE "file(MAKE_DIRECTORY \"\$ENV{DESTDIR}${PHALANXD_SERVICE_DIR}/phalanxd/log/main\")")
  # a running server takes the new files at once; last, so everything is in place
  install(CODE "if(\"\$ENV{DESTDIR}\" STREQUAL \"\")
  execute_process(COMMAND sh \"${CMAKE_CURRENT_SOURCE_DIR}/cmake/restart-phalanxd.sh\" \"${CMAKE_INSTALL_PREFIX}/share/phalanx/web/server.js\")
endif()")
endif()

# ---- chat-bridge: the shared bridge as a runit service, installed disabled -----------------------------------

# runsvdir watches /etc/service and nothing is linked there, so it does not run. to enable it:
#   sudo ln -s ${PHALANXD_SERVICE_DIR}/chat-bridge /etc/service/
set(CHAT_BRIDGE_PORT "8089" CACHE STRING "port the chat-bridge service listens on")
set(CHAT_BRIDGE_DISPLAY ":0" CACHE STRING "X display of the chat-bridge service's Chrome")
if(PHALANXD_SERVICE_DIR AND NOT PHALANXD_TERMUX)
  configure_file(runit/chat-bridge/run.in "${CMAKE_CURRENT_BINARY_DIR}/runit/chat-bridge/run" @ONLY)
  install(PROGRAMS "${CMAKE_CURRENT_BINARY_DIR}/runit/chat-bridge/run" DESTINATION "${PHALANXD_SERVICE_DIR}/chat-bridge")
  install(PROGRAMS runit/chat-bridge/log/run DESTINATION "${PHALANXD_SERVICE_DIR}/chat-bridge/log")
  install(CODE "file(MAKE_DIRECTORY \"\$ENV{DESTDIR}${PHALANXD_SERVICE_DIR}/chat-bridge/log/main\")")
endif()
