# Shortcuts for the npm scripts in package.json, which hold the real commands.
# No make? Run the npm script directly, e.g. `npm run app:package`.

.PHONY: help dev debug release package

help:
	@echo "make dev      run the app with live reload"
	@echo "make debug    unoptimised app, no installer: src-tauri/target/debug/"
	@echo "make release  optimised app, no installer:   src-tauri/target/release/"
	@echo "make package  Windows installer:             src-tauri/target/release/bundle/nsis/"

dev:
	npm run tauri:dev

debug:
	npm run app:debug

release:
	npm run app:release

package:
	npm run app:package
