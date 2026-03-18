# Ordinarius Extension (Continue.dev Fork)

**Continue.dev fork for MPRA IDE**

This is a fork of [continuedev/continue](https://github.com/continuedev/continue) customized for the Ordinarius system.

## Key Modifications

### Zero-Copy Integration
- **SharedArrayBuffer bridge**: Direct memory sharing with Rust backend
- **Binary protocol client**: UDS message handling
- **WebSocket bridge**: Cross-origin communication (port 3002)

### MPRA-Specific Features
- Expert selection UI (CODE, ITSEC, RESEARCH)
- Ordinarius mode (multi-expert collaboration)
- ActionProxy integration for security validation
- Memory Bank UI for cross-session persistence

## Branch Structure

- `ordinarius/main` - Ordinarius stable branch
- `upstream/main` - Tracks continuedev/continue

## Building

```bash
# Install dependencies
pnpm install

# Build extension
cd extensions/vscode
pnpm run package  # Creates .vsix

# Build GUI
cd gui
pnpm run build
```

## Upstream Sync

```bash
# Add upstream if not exists
git remote add upstream https://github.com/continuedev/continue.git

# Sync with upstream
git fetch upstream
git merge upstream/main
```

## Related Repositories

- **Main Monorepo**: [ATA-SAHIN/ordinarius](https://github.com/ATA-SAHIN/ordinarius)
- **IDE (Code-OSS)**: [ATA-SAHIN/mpra-ide](https://github.com/ATA-SAHIN/mpra-ide)
- **Lab (Open WebUI)**: [ATA-SAHIN/ordinarius-lab](https://github.com/ATA-SAHIN/ordinarius-lab)

## License

Apache 2.0 (same as Continue.dev)
