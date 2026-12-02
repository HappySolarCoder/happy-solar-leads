#!/usr/bin/env bash
# Runs Firestore-rules tests against the local emulator only (demo-happy-solar).
# Usage: bash tests/territory-qa/run-rules.sh tests/territory-qa/territory-rules.test.ts [more files]
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH=/workspace/tools/jre/jdk-21.0.13+9-jre/bin:$PATH
FILES="${*:-tests/territory-qa/territory-rules.test.ts}"
npx firebase emulators:exec --only firestore --project demo-happy-solar "npx tsx --test --test-reporter=spec $FILES"
