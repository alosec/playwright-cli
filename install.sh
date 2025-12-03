#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="${HOME}/.local/bin"

echo "Installing playwright-cli..."

# Check Node.js version
if ! command -v node &> /dev/null; then
    echo "Error: Node.js is required but not installed." >&2
    exit 1
fi

NODE_VERSION=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt 20 ]; then
    echo "Error: Node.js >= 20 required (found v${NODE_VERSION})" >&2
    exit 1
fi

# Install dependencies and build
echo "Installing dependencies..."
npm install --prefix "$SCRIPT_DIR"

echo "Building..."
npm run build --prefix "$SCRIPT_DIR"

# Create install directory if needed
mkdir -p "$INSTALL_DIR"

# Remove existing symlink if present
if [ -L "$INSTALL_DIR/pw" ]; then
    rm "$INSTALL_DIR/pw"
fi

# Create symlink
ln -s "$SCRIPT_DIR/bin/pw" "$INSTALL_DIR/pw"
echo "Symlinked pw to $INSTALL_DIR/pw"

# Check if install dir is in PATH
if [[ ":$PATH:" != *":$INSTALL_DIR:"* ]]; then
    echo ""
    echo "Warning: $INSTALL_DIR is not in your PATH."
    echo "Add this to your shell config (.bashrc, .zshrc, etc.):"
    echo ""
    echo "  export PATH=\"\$HOME/.local/bin:\$PATH\""
    echo ""
fi

echo ""
echo "Installation complete. Run 'pw --help' for usage."
