#!/usr/bin/env bash
# Dash drops Cargo variables with hyphens, including CARGO_BIN_EXE_flow-validate.
# Cargo invokes this wrapper only for workspace crates. Keep third-party
# objects uninstrumented, including the profiler itself.
set -eu
case " $* " in
  *" --target wasm32-unknown-unknown "*)
    exec "$@" -Cinstrument-coverage -Zno-profiler-runtime -Zunstable-options \
      -Clink-arg=--no-gc-sections -Clink-arg=--export=capture_profile \
      --extern "force:flow_profiler=$FLOW_PROFILER.rlib" \
      --extern "force:flow_profiler=$FLOW_PROFILER.rmeta" \
      -L "dependency=$(dirname "$FLOW_PROFILER")" -L "dependency=$FLOW_MINICOV"
    ;;
  *" --crate-name "*" --crate-type "*|*" --crate-name "*" --test "*)
    exec "$@" -Cinstrument-coverage
    ;;
  *) exec "$@" ;;
esac
