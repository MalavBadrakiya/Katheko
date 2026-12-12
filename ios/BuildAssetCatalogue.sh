#!/bin/sh
set -eu

catalogue="$SCRIPT_OUTPUT_FILE_0"
icon_set="$catalogue/AppIcon.appiconset"
mkdir -p "$icon_set"

# iCloud for Windows can rename AppIcon.appiconset as an application folder.
# Copy ordinary assets and generate the app icon entirely in DerivedData.
/usr/bin/rsync -r --delete \
    --exclude='/AppIcon.appiconset' --exclude='/AppIconiconset*.app' \
    "$SCRIPT_INPUT_FILE_1/" "$catalogue/"
cp "$SCRIPT_INPUT_FILE_2" "$icon_set/1024.png"
cat > "$icon_set/Contents.json" <<'JSON'
{
  "images": [{"filename":"1024.png","idiom":"universal","platform":"ios","size":"1024x1024"}],
  "info": {"author":"xcode","version":1}
}
JSON
