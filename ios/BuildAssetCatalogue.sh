#!/bin/sh
set -eu

catalogue="$SCRIPT_OUTPUT_FILE_0"
icon_set="$catalogue/AppIcon.appiconset"
wordmark_set="$catalogue/KathekoWordmark.imageset"
mkdir -p "$icon_set" "$wordmark_set"

# iCloud for Windows can rename AppIcon.appiconset as an application folder.
# Keep the Xcode script's reads and writes limited to its declared paths.
cp "$SCRIPT_INPUT_FILE_3" "$catalogue/Contents.json"
cp "$SCRIPT_INPUT_FILE_4" "$wordmark_set/Contents.json"
cp "$SCRIPT_INPUT_FILE_5" "$wordmark_set/katheko-wordmark.svg"
cp "$SCRIPT_INPUT_FILE_2" "$icon_set/1024.png"
cat > "$icon_set/Contents.json" <<'JSON'
{
  "images": [{"filename":"1024.png","idiom":"universal","platform":"ios","size":"1024x1024"}],
  "info": {"author":"xcode","version":1}
}
JSON
