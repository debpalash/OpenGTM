package config

// ReleaseVersion is the OpenGTM server release this tree builds. GET /health, GET /api and the MCP initialize
// response report it. Bump it in the commit that prepares a release, together with the CHANGELOG.md heading:
// scripts/release/rehearse-install.sh fails when the running API reports a version other than the newest
// CHANGELOG release.
const ReleaseVersion = "4.1.0"
