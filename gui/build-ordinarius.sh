#!/bin/bash
# Ordinarius Build Script for Continue.dev GUI
# This builds the GUI with ORDINARIUS_MODE=true as a SINGLE FILE

set -e

echo "🔧 Building Continue.dev GUI for Ordinarius (Single-File Bundle)..."

# Set Ordinarius mode
export ORDINARIUS_MODE=true

# Build
npm run build

# Copy single-file bundle to bridge-extension
TARGET="/home/ata/Desktop/Y/ordinarius-v1/bridge-extension/gui/index-bundled.html"
cp dist/index.html "$TARGET"

echo ""
echo "✅ Build complete!"
echo ""
echo "📁 Single-file bundle: $TARGET"
echo "📊 Size: $(du -h "$TARGET" | cut -f1)"
