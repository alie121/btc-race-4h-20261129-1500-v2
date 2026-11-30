#!/bin/sh
# Grade this bot on the dev window the way the server's dev grading does.
# Process driver: no Docker on this VM (see the workspace AGENTS.md note).
set -e
KIT="$HOME/workspace/makefun/btc-race-4h-20261129-1500-kit/btc-race-4h-20261129-1500-kit"
export PATH="$HOME/workspace/node22/bin:$PATH"
node "$KIT/cli/makefun.mjs" grade-local --kit "$KIT" --bot "$(dirname "$0")" --driver process "$@"
