# Configuration Backups

This directory contains backups of all important configuration files for the working tool calling setup.

## Files

- `manual-testing-config.yaml` - Continue.dev config from manual-testing-sandbox
- `claude_desktop_config.json` - Claude Desktop config
- `vscode-config-schema.json` - VSCode extension config schema
- `root-package.json` - Root package.json
- `root-tsconfig.json` - Root TypeScript config
- `gui-package.json` - GUI package.json
- `gui-vite.config.ts` - GUI Vite config
- `core-package.json` - Core package.json
- `vscode-package.json` - VSCode extension package.json

## User Config

The actual user config is at: `~/.continue/config.yaml`
Backup is at: `.continue-config.yaml.backup` (root of repo)

## Restore

To restore all configs:
```bash
cp .config-backups/* <destination>/
cp .continue-config.yaml.backup ~/.continue/config.yaml
```
