#!/bin/bash
# Rebuild js/app.js from modules
cat js/modules/config.js \
    js/modules/state.js \
    js/modules/drive.js \
    js/modules/media.js \
    js/modules/dom.js \
    js/modules/sync.js \
    js/modules/init.js \
    > js/app.js
echo "Rebuilt js/app.js ($(wc -c < js/app.js) bytes)"
node --check js/app.js && echo "Syntax OK"
cp js/app.js public/js/app.js
echo "Copied to public/js/app.js"