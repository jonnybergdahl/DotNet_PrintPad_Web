#!/bin/bash
set -e

# ------------------------------
# Publish .NET Web App for Windows
# ------------------------------

# Configuration
PROJECT_FILE="src/Bergdahl.PrintPad.WebApp/Bergdahl.PrintPad.WebApp.csproj"
OUTPUT_DIR="./publish"             # Output folder
RUNTIME="win-x64"                  # Windows 64-bit; use win-arm64 for ARM devices (e.g. Surface)
CONFIGURATION="Release"

# PrintPad needs the .NET 10 SDK. Use $DOTNET if set, else dotnet on the PATH,
# else ~/.dotnet/dotnet (where a user install of the SDK goes).
DOTNET="${DOTNET:-dotnet}"
if ! "$DOTNET" --list-sdks 2>/dev/null | grep -q '^10\.'; then
    if [ -x "$HOME/.dotnet/dotnet" ] && "$HOME/.dotnet/dotnet" --list-sdks | grep -q '^10\.'; then
        DOTNET="$HOME/.dotnet/dotnet"
    else
        echo "❌ The .NET 10 SDK was not found. Install it, or set DOTNET to its dotnet executable."
        exit 1
    fi
fi

cd "$(dirname "$0")"

echo "🚀 Publishing $PROJECT_FILE for Windows ($RUNTIME)..."

# Clean previous build
"$DOTNET" clean "$PROJECT_FILE" -c "$CONFIGURATION"

# Publish
"$DOTNET" publish "$PROJECT_FILE" \
    -c "$CONFIGURATION" \
    -r "$RUNTIME" \
    --self-contained false \
    -o "$OUTPUT_DIR"

echo ""
echo "✅ Publish complete!"
echo "📂 Output folder: $OUTPUT_DIR"
echo "▶️ Copy it to the IIS site's folder, or run it on Windows with:"
echo "   $(basename "${PROJECT_FILE%.*}").exe"
