#!/usr/bin/env pwsh
# Compatibility entrypoint. Node runner owns isolated ports and full process
# tree cleanup; avoid starting a second Expo lifecycle here.

& npm run test:e2e:ai-fallback
exit $LASTEXITCODE
